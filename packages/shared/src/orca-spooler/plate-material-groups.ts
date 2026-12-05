// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
// Sources: plugin/spooler/plate_check.py and plugin/spooler/filmatch.py
import { colourDistance } from '../orca-kobra/kobra-material-auto-match'

export interface PlateSlot {
  n: number
  grams: number
  preset: string
  vendor: string
  material: string
  colour: string
  ams?: boolean
  sub_type?: string | null
}
export interface PlateSpool {
  id?: string | number | null
  archived?: boolean
  remaining_weight?: number | boolean | null
  initial_weight?: number | null
  filament?: {
    name?: string | null
    material?: string | null
    color_hex?: string | null
    weight?: number | null
    vendor?: { name?: string | null } | null
  } | null
}
export interface PlateGroup {
  slot: PlateSlot
  pool: number
  used: PlateSlot[]
}
const norm = (text: string | null | undefined) =>
  (text ?? '').toLowerCase().replace(/[^a-z0-9+]/g, '')
const subKey = (text: string | null | undefined) =>
  (text ?? '')
    .replace(/[\s_;="']+/g, ' ')
    .trim()
    .toLowerCase()

function distance(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  const clean = (s: string | null | undefined) =>
    (s ?? '').trim().replace(/^#+/, '').slice(0, 6)
  const first = clean(a),
    second = clean(b)
  if (!/^[0-9a-fA-F]{6}$/.test(first) || !/^[0-9a-fA-F]{6}$/.test(second))
    return Number.NaN
  return colourDistance(first, second) * Math.sqrt(3 * 255 ** 2)
}

export function matchSpools<T extends PlateSpool>(
  slot: PlateSlot,
  spools: readonly T[],
): T[] {
  const vendor = norm(slot.vendor),
    material = norm(slot.material)
  const found = spools.flatMap((spool) => {
    const filament = spool.filament
    if (
      spool.archived ||
      !['number', 'boolean'].includes(typeof spool.remaining_weight)
    )
      return []
    if (
      (filament?.name ?? '').toLowerCase().includes('support') !==
      slot.preset.toLowerCase().includes('support')
    )
      return []
    const theirs = norm(filament?.vendor?.name),
      other = norm(filament?.material)
    if (
      vendor &&
      vendor !== 'generic' &&
      (!theirs || (!vendor.includes(theirs) && !theirs.includes(vendor)))
    )
      return []
    if (
      !material ||
      !other ||
      (!material.startsWith(other) && !other.startsWith(material))
    )
      return []
    const d = distance(slot.colour, filament?.color_hex)
    return d <= 40 ? [{ spool, distance: d, exact: material === other }] : []
  })
  const exactColour = found.filter((item) => item.distance <= 1)
  const pool = exactColour.length ? exactColour : found
  const exactMaterial = pool.filter((item) => item.exact)
  const matches = (exactMaterial.length ? exactMaterial : pool).map(
    (item) => item.spool,
  )
  const key = subKey(slot.sub_type)
  if (matches.length < 2 || !key) return matches
  const same = matches.filter(
    (spool) =>
      subKey(
        (spool.filament?.name ?? '')
          .trim()
          .replace(/[\s;="']+/g, '_')
          .slice(0, 32),
      ) === key,
  )
  return same.length ? same : matches
}

export function groupSlots(slots: readonly PlateSlot[]): PlateGroup[] {
  const groups = new Map<string, PlateGroup>()
  for (const slot of slots) {
    const key = JSON.stringify([
      norm(slot.preset),
      norm(slot.vendor),
      norm(slot.material),
      slot.colour.replace(/^#+/, '').toUpperCase().slice(0, 6),
    ])
    let group = groups.get(key)
    if (!group) {
      group = { slot, pool: 0, used: [] }
      groups.set(key, group)
    }
    group.pool++
    if (slot.grams > 0) group.used.push(slot)
  }
  return [...groups.values()].filter((group) => group.used.length > 0)
}

export function checkGroup(
  group: PlateGroup,
  spools: readonly PlateSpool[],
  margin: number,
) {
  const matches = matchSpools(group.slot, spools)
  const need = group.used.reduce((sum, slot) => sum + slot.grams, 0)
  const base = {
    slot: group.slot,
    slots: group.used.map((slot) => slot.n),
    need,
    margin,
    pool: group.pool,
    matches: matches.length,
    ams: Boolean(group.slot.ams),
    ids: matches.map((spool) => spool.id ?? null),
  }
  if (!matches.length) return { ...base, status: 'unknown' as const }
  const weights = matches
    .map((spool) => Number(spool.remaining_weight))
    .sort((a, b) => b - a)
  const best = weights.slice(0, group.pool).reduce((a, b) => a + b, 0)
  const worst = weights.slice(-group.pool).reduce((a, b) => a + b, 0)
  const padded = need * (1 + margin / 100)
  const status =
    worst >= padded
      ? 'ok'
      : best >= padded
        ? 'mixed'
        : best >= need
          ? 'barely'
          : 'short'
  const ranked = [...matches].sort(
    (a, b) => Number(b.remaining_weight) - Number(a.remaining_weight),
  )
  const fullest = ranked[0]
  return {
    ...base,
    status,
    have: best,
    worst,
    padded,
    name: fullest?.filament?.name || '',
    total: ranked
      .slice(0, group.pool)
      .reduce(
        (sum, spool) =>
          sum + (spool.initial_weight || spool.filament?.weight || 0),
        0,
      ),
    spool_colour: fullest?.filament?.color_hex ?? null,
  }
}
