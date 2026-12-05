// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030,
// plugin/spooler/plate_check.py (plate_spools, plate_rows) and core.py (active_spools).
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors

export interface PlateSlot {
  preset: string
  vendor: string
  material: string
  colour: string
}
export type PlateStatus = 'unknown' | 'ok' | 'barely' | 'short' | 'mixed'
export interface PlateResult {
  slot: PlateSlot
  slots: number[]
  status: PlateStatus
  need: number
  have?: number
  worst?: number
  total?: number
  pool: number
  matches: number
  name?: string
  spool_colour?: string
  ids: (string | number | null)[]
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
  material: string
  need: number
}

/** A successful source snapshot is filtered like core.active_spools; unavailable stays unknown. */
export function plateSpools<T extends { archived?: unknown }>(
  snapshot: { ok: boolean; spools: readonly T[] } | null,
): T[] | null {
  if (!snapshot || !snapshot.ok) return null
  if (!Array.isArray(snapshot.spools))
    throw new TypeError('Invalid spool snapshot')
  return snapshot.spools.filter(
    (spool) =>
      spool !== null &&
      typeof spool === 'object' &&
      !Array.isArray(spool) &&
      !spool.archived,
  )
}

/** The caller supplies upstream-localized gram formatting and translations. */
export function plateRows(
  results: readonly PlateResult[],
  fmtGrams: (grams: number) => string,
  tr: (text: string, values?: Record<string, string | number>) => string,
): PlateRow[] {
  if (!Array.isArray(results as unknown))
    throw new TypeError('Invalid plate selection')
  return results.map((r) => {
    if (
      !r ||
      !r.slot ||
      !Array.isArray(r.slots) ||
      !r.slots.length ||
      !r.slots.every((n) => Number.isSafeInteger(n) && n > 0) ||
      !Array.isArray(r.ids) ||
      !['unknown', 'ok', 'barely', 'short', 'mixed'].includes(r.status) ||
      !Number.isFinite(r.need) ||
      r.need < 0 ||
      !Number.isSafeInteger(r.pool) ||
      r.pool < 0 ||
      !Number.isSafeInteger(r.matches) ||
      r.matches < 0 ||
      !['preset', 'vendor', 'material', 'colour'].every(
        (key) => typeof r.slot[key as keyof PlateSlot] === 'string',
      )
    )
      throw new TypeError('Invalid plate result')
    const have = r.have ?? 0
    const total = r.total || Math.max(have, r.need)
    if (
      !Number.isFinite(have) ||
      have < 0 ||
      !Number.isFinite(total) ||
      total <= 0 ||
      (r.status === 'mixed' &&
        (r.worst === undefined || !Number.isFinite(r.worst) || r.worst < 0)) ||
      (r.status === 'ok' &&
        r.matches !== 1 &&
        r.pool <= 1 &&
        (r.worst === undefined || !Number.isFinite(r.worst) || r.worst < 0))
    )
      throw new TypeError('Invalid plate quantities')
    const many = r.slots.length > 1
    const count = Math.min(r.pool, r.matches)
    const need = fmtGrams(r.need)
    let headline: string
    let detail: string
    if (r.status === 'unknown') {
      headline = tr('Not checked')
      detail = tr(
        many
          ? 'no spool found for these slots'
          : 'no spool found for this slot',
      )
    } else {
      headline = tr(
        {
          ok: 'Quantity OK',
          barely: 'Barely enough',
          short: 'Not enough',
          mixed: count > 1 ? 'Check the spools' : 'Check the spool',
        }[r.status],
      )
      if (r.status === 'mixed')
        detail = tr('{need} needed · matching spools hold {low} to {high}', {
          need,
          low: fmtGrams(r.worst!),
          high: fmtGrams(have),
        })
      else if (count > 1)
        detail = tr('{need} needed · {have} across {count} spools', {
          need,
          have: fmtGrams(have),
          count,
        })
      else if (r.status === 'ok' && r.matches === 1)
        detail = tr('{need} needed · leaves {left}', {
          need,
          left: fmtGrams(have - r.need),
        })
      else if (r.status === 'ok')
        detail = tr('{need} needed · every matching spool has at least {low}', {
          need,
          low: fmtGrams(r.worst!),
        })
      else
        detail = tr('{need} needed · {have} left', {
          need,
          have: fmtGrams(have),
        })
    }
    const preset = r.slot.preset.split('@')[0]!.trim()
    return {
      slots: tr(many ? 'Slots {n}' : 'Slot {n}', { n: r.slots.join(' + ') }),
      first: Math.min(...r.slots),
      name:
        r.name ||
        preset ||
        [r.slot.vendor, r.slot.material].filter(Boolean).join(' '),
      meta: [
        r.slot.vendor,
        many ? tr('{count} slots, pooled', { count: r.slots.length }) : '',
      ]
        .filter(Boolean)
        .join(' · '),
      colour: r.slot.colour,
      status: r.status,
      headline,
      detail,
      fill: Math.round(Math.min(1, have / total) * 1000) / 1000,
      need_pct: Math.round(Math.min(1, r.need / total) * 1000) / 1000,
      spool_colour: r.spool_colour || r.slot.colour,
      ids: [...r.ids],
      material: r.slot.material,
      need: r.need,
    }
  })
}
