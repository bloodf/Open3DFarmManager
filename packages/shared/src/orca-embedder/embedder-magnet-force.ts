// SPDX-License-Identifier: GPL-3.0
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

import type { FridgeInsert } from './embedder-fridge-targets.ts'

const densities: Readonly<Record<string, number>> = {
  PLA: 1.24,
  PETG: 1.27,
  ABS: 1.04,
  ASA: 1.07,
  PC: 1.2,
  TPU: 1.21,
  PA: 1.14,
  NYLON: 1.14,
  PET: 1.38,
  HIPS: 1.04,
  PVA: 1.23,
}
const grades: Readonly<Record<string, number>> = {
  N35: 1,
  N42: 1.18,
  N52: 1.42,
  ferrite: 0.16,
}
const surfaces: Readonly<Record<string, number>> = {
  steel: 1,
  stainless: 0.45,
  board: 0.3,
}

type Setting =
  string | number | null | undefined | readonly (string | number | null)[]

/** Density in g/cm³. Project density takes precedence over the filament type. */
export function filamentDensity(
  rawDensity?: Setting,
  filamentType?: Setting,
  defaultDensity = 1.24,
): number {
  const raw = Array.isArray(rawDensity) ? rawDensity[0] : rawDensity
  const type = Array.isArray(filamentType) ? filamentType[0] : filamentType
  if (raw != null && String(raw).trim() !== '') {
    const text = String(raw).trim()
    const parsed = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)
      ? Number(text)
      : NaN
    if (parsed >= 0.2 && parsed <= 10) return parsed
  }
  const name = String(type || '')
    .trim()
    .toUpperCase()
  for (const [key, value] of Object.entries(densities)) {
    if (
      name === key ||
      name.startsWith(`${key}-`) ||
      name.startsWith(`${key} `)
    )
      return value
  }
  return defaultDensity
}

/** Estimated normal pull in N. Dimensions and cover are in mm. */
export function magnetPullN(
  insert: FridgeInsert,
  coverMm: number,
  grade = 'N35',
  surface = 'steel',
): number {
  if (
    ![insert.l, insert.w, insert.t, coverMm].every(Number.isFinite) ||
    Math.min(insert.l, insert.w, insert.t) <= 0
  )
    throw new RangeError(
      'Expected finite values and positive insert dimensions',
    )
  const area =
    insert.shape === 'disc'
      ? Math.PI * (insert.l * 0.5) ** 2
      : insert.l * insert.w
  const radius = Math.sqrt(area / Math.PI)
  const gap = Math.max(0, coverMm) + 0.15
  const relative =
    (gap + insert.t) / Math.hypot(gap + insert.t, radius) -
    gap / Math.hypot(gap, radius)
  return (
    0.58 *
    area *
    (relative * relative) *
    (Object.hasOwn(grades, grade) ? grades[grade]! : 1) *
    (Object.hasOwn(surfaces, surface) ? surfaces[surface]! : 1)
  )
}

/** Estimated vertical shear hold per magnet in N, not a holding guarantee. */
export function magnetShearHoldN(
  insert: FridgeInsert,
  coverMm: number,
  grade = 'N35',
  surface = 'steel',
): number {
  return 0.22 * magnetPullN(insert, coverMm, grade, surface)
}

/** Estimated required shear hold in N; volume is mm³ and density is g/cm³. */
export function requiredHoldN(
  volumeMm3: number,
  zComMm: number,
  spanMm: number,
  infillPct = 15,
  densityGcm3 = 1.24,
): number {
  if (
    ![volumeMm3, zComMm, spanMm, infillPct, densityGcm3].every(Number.isFinite)
  )
    throw new RangeError('Expected finite numbers')
  const fill = Math.min(1, Math.max(0.15, infillPct / 100 + 0.2))
  const massKg =
    ((Math.max(0, volumeMm3) / 1000) * Math.max(0.2, densityGcm3) * fill) / 1000
  const peel = 1 + (0.5 * Math.max(0, zComMm)) / Math.max(10, spanMm)
  return 2.5 * (massKg * 9.81) * peel
}
