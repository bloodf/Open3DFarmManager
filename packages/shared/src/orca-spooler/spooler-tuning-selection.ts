// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/filament_profiles.py
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors

export { useWith } from './filament-profile-targets'

export const TUNING_RANGES = {
  filament_flow_ratio: [0.01, 2],
  pressure_advance: [0, 2],
  filament_retraction_length: [0, 50],
  filament_retraction_speed: [1, 500],
  filament_max_volumetric_speed: [0.1, 200],
  fan_min_speed: [0, 100],
  fan_max_speed: [0, 100],
} as const

export type TuningKey = keyof typeof TUNING_RANGES
export type TuningRow = { parent?: string } & Partial<Record<TuningKey, number>>
export type TuningOptions = {
  tuning?: boolean
  materials?: Readonly<Record<string, TuningRow>>
}
export type TuningParent = { name: string; printers: readonly string[] }

const aliases: Readonly<Record<string, string>> = {
  'PLA+': 'PLA',
  PLAPLUS: 'PLA',
  PLAPRO: 'PLA',
  HSPLA: 'PLA',
  PLAHS: 'PLA',
  SILKPLA: 'PLA',
  PLASILK: 'PLA',
  MATTEPLA: 'PLA',
  PLAMATTE: 'PLA',
  'PETG+': 'PETG',
  HSPETG: 'PETG',
  PETGHS: 'PETG',
  PETGHF: 'PETG',
  'ABS+': 'ABS',
  NYLON: 'PA',
}

function tuneName(text: string): string {
  return text.replace(/[-_]/g, ' ').toUpperCase().trim().replace(/\s+/gu, ' ')
}

export function tuningFor(
  filament: { material?: string | null },
  opts: TuningOptions,
): TuningRow {
  if (!opts.tuning) return {}
  const material = filament.material || ''
  const alias = aliases[material.toUpperCase().replace(/[^A-Z0-9+]/g, '')] || ''
  for (const name of new Set([tuneName(material), tuneName(alias)])) {
    let best = ''
    let length = -1
    for (const key of Object.keys(opts.materials || {})) {
      const row = tuneName(key)
      if (
        row &&
        (name === row ||
          (name.startsWith(row) && ' +'.includes(name[row.length] || '\0'))) &&
        row.length > length
      ) {
        best = key
        length = row.length
      }
    }
    if (best) return opts.materials![best]!
  }
  return {}
}

function casefold(text: string): string {
  return text.toLowerCase().replace(/ß/g, 'ss').replace(/ς/g, 'σ')
}

export function tunedParent(
  base: string,
  target: string,
  parents: readonly TuningParent[],
): string {
  const want = casefold(base.trim().replace(/\s+/gu, ' '))
  let best: TuningParent | undefined
  for (const candidate of parents) {
    if (
      casefold(candidate.name.split('@')[0]!.trim()) !== want ||
      (candidate.printers.length > 0 && !candidate.printers.includes(target))
    )
      continue
    if (
      !best ||
      (candidate.printers.includes(target) &&
        !best.printers.includes(target)) ||
      (candidate.printers.includes(target) === best.printers.includes(target) &&
        candidate.name.length < best.name.length)
    )
      best = candidate
  }
  return best?.name || ''
}

/** Validate numbers in the source units before using a supplied tuning row. */
export function tuningNumber(key: TuningKey, value: unknown): number | null {
  const [low, high] = TUNING_RANGES[key]
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < low ||
    value > high
  )
    return null
  // Round the exact binary float, with ties to even as in Python.
  const bits = new DataView(new ArrayBuffer(8))
  bits.setFloat64(0, value)
  const raw = bits.getBigUint64(0)
  const exponent = Number((raw >> 52n) & 0x7ffn)
  const fraction = raw & ((1n << 52n) - 1n)
  const mantissa = exponent === 0 ? fraction : fraction | (1n << 52n)
  const shift = (exponent === 0 ? -1022 : exponent - 1023) - 52
  const scaled = mantissa * 10000n
  if (shift >= 0) return Number(scaled << BigInt(shift)) / 10000
  const divisor = 1n << BigInt(-shift)
  const whole = scaled / divisor
  const remainder = scaled % divisor
  const rounded =
    remainder * 2n > divisor ||
    (remainder * 2n === divisor && whole % 2n === 1n)
      ? whole + 1n
      : whole
  return Number(rounded) / 10000
}
