// Spooler - Spoolman inventory for OrcaSlicer, a fork of Spoolio
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
// Source: plugin/spooler/plate_check.py (plate_spools, plate_rows, fmt_grams)
// and plugin/spooler/core.py (active_spools). English strings only; no cache,
// lock, network read or send_plate: callers supply the spool snapshot.
import type { PlateSlot, PlateSpool } from './plate-material-groups'

export type PlateStatus = 'ok' | 'mixed' | 'barely' | 'short' | 'unknown'

/** One checked group, as checkGroup returns it. */
export interface PlateCheckResult {
  slot: PlateSlot
  slots: readonly number[]
  need: number
  pool: number
  matches: number
  status: PlateStatus
  ids: readonly (string | number | null)[]
  have?: number
  worst?: number
  name?: string
  total?: number
  spool_colour?: string | null
}

export interface PlateRow {
  slots: string
  first: number
  name: string
  meta: string
  colour: string
  status: PlateStatus
  headline: string
  detail: string
  fill: number
  need_pct: number
  spool_colour: string
  ids: (string | number | null)[]
  /** Additions to the upstream row so material and amount stay attached. */
  material: string
  need_grams: number
}

/** A spool-list read as the source returns it: `{ ok, spools }`. */
export interface SpoolSnapshot {
  ok: boolean
  spools?: unknown
}

const STATUSES: readonly PlateStatus[] = [
  'ok',
  'mixed',
  'barely',
  'short',
  'unknown',
]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** core.active_spools: the dict entries that are not archived. */
export function activeSpools(spools: readonly unknown[]): PlateSpool[] {
  return spools.filter(
    (s): s is PlateSpool => isRecord(s) && !s.archived,
  ) as PlateSpool[]
}

/** plate_spools: the active spools of a supplied read, or null when it failed or is malformed. */
export function plateSpools(
  snapshot: SpoolSnapshot | null | undefined,
): PlateSpool[] | null {
  if (!isRecord(snapshot) || snapshot.ok !== true) return null
  if (!Array.isArray(snapshot.spools)) return null
  return activeSpools(snapshot.spools)
}

/** fmt_grams: the epsilon makes a half such as 296.15 round up, matching the slicer. */
export function fmtGrams(grams: number): string {
  const g = grams + 1e-9
  return g >= 1000 ? `${(g / 1000).toFixed(2)} kg` : `${g.toFixed(1)} g`
}

const round3 = (value: number) => Math.round(value * 1000) / 1000
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

function assertResult(
  r: unknown,
  index: number,
): asserts r is PlateCheckResult {
  const fail = (what: string): never => {
    throw new TypeError(`plate result ${index}: ${what}`)
  }
  if (!isRecord(r)) fail('not an object')
  const res = r as Record<string, unknown>
  const slot = res.slot
  if (!isRecord(slot)) fail('missing slot')
  const s = slot as Record<string, unknown>
  for (const key of ['preset', 'vendor', 'material', 'colour'])
    if (typeof s[key] !== 'string') fail(`slot.${key} is not a string`)
  const numbers = res.slots
  if (!Array.isArray(numbers) || numbers.length === 0) fail('no selected slots')
  if (!(numbers as unknown[]).every(finite)) fail('slot number is not a number')
  if (!STATUSES.includes(res.status as PlateStatus)) fail('unknown status')
  if (!finite(res.need) || res.need < 0) fail('need is not a number')
  if (!Number.isInteger(res.pool) || (res.pool as number) < 1)
    fail('pool is not a positive integer')
  if (!Number.isInteger(res.matches) || (res.matches as number) < 0)
    fail('matches is not a count')
  if (!Array.isArray(res.ids)) fail('ids missing')
  if (res.status !== 'unknown') {
    if (!finite(res.have)) fail('have is not a number')
    if (res.status === 'mixed' || res.status === 'ok')
      if (!finite(res.worst)) fail('worst is not a number')
  }
}

function headlineAndDetail(r: PlateCheckResult, many: boolean, count: number) {
  const need = fmtGrams(r.need)
  const have = r.have ?? 0
  if (r.status === 'unknown')
    return {
      headline: 'Not checked',
      detail: many
        ? 'no spool found for these slots'
        : 'no spool found for this slot',
    }
  const headline = {
    ok: 'Quantity OK',
    barely: 'Barely enough',
    short: 'Not enough',
    mixed: count > 1 ? 'Check the spools' : 'Check the spool',
  }[r.status]
  let detail: string
  if (r.status === 'mixed')
    detail = `${need} needed · matching spools hold ${fmtGrams(r.worst as number)} to ${fmtGrams(have)}`
  else if (count > 1)
    detail = `${need} needed · ${fmtGrams(have)} across ${count} spools`
  else if (r.status === 'ok' && r.matches === 1)
    detail = `${need} needed · leaves ${fmtGrams(have - r.need)}`
  else if (r.status === 'ok')
    detail = `${need} needed · every matching spool has at least ${fmtGrams(r.worst as number)}`
  else detail = `${need} needed · ${fmtGrams(have)} left`
  return { headline, detail }
}

/** plate_rows: the Spooler tab's rows for checked groups. Throws TypeError on a malformed result. */
export function plateRows(results: readonly unknown[]): PlateRow[] {
  if (!Array.isArray(results)) throw new TypeError('plate results missing')
  return results.map((raw, index) => {
    assertResult(raw, index)
    const r = raw
    const { slot, slots: numbers, status } = r
    const many = numbers.length > 1
    const preset = (slot.preset.split('@')[0] ?? '').trim()
    const name =
      r.name ||
      preset ||
      [slot.vendor, slot.material].filter((p) => p).join(' ')
    const have = r.have ?? 0
    const count = Math.min(r.pool, r.matches)
    const total = r.total || Math.max(have, r.need)
    if (!(total > 0))
      throw new TypeError(`plate result ${index}: nothing to scale against`)
    return {
      slots: `${many ? 'Slots' : 'Slot'} ${numbers.join(' + ')}`,
      first: Math.min(...numbers),
      name,
      meta: [slot.vendor, many ? `${numbers.length} slots, pooled` : '']
        .filter((p) => p)
        .join(' · '),
      colour: slot.colour,
      status,
      ...headlineAndDetail(r, many, count),
      fill: round3(Math.min(1, have / total)),
      need_pct: round3(Math.min(1, r.need / total)),
      spool_colour: r.spool_colour || slot.colour,
      ids: [...r.ids],
      material: slot.material,
      need_grams: r.need,
    }
  })
}
