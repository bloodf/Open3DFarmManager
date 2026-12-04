// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

export interface HistoryRow {
  spool: number
  grams: number
  label?: string
  material?: string
  colour?: string
  cost?: number | null
  ws?: number
  wp?: number
}

export interface HistoryEntry {
  id: string
  time?: number
  name?: string
  printer?: string
  result?: string
  pct?: number | null
  origin?: string
  printer_id?: string
  rows: HistoryRow[]
}

export interface BookingRow extends HistoryRow {
  state: string
}

export interface BookingEntry extends Omit<HistoryEntry, 'rows'> {
  rows: BookingRow[]
}

export interface HistorySpool {
  id?: number
  price?: number | null
  initial_weight?: number | null
  filament?: {
    material?: string | null
    color_hex?: string | null
    multi_color_hexes?: string | null
    price?: number | null
    weight?: number | null
  } | null
}

function hex6(value: string | null | undefined): string {
  const text = (value || '').replace(/^#+/, '')
  return /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(text)
    ? text.slice(0, 6).toUpperCase()
    : ''
}

function colour(spool: HistorySpool): string {
  const filament = spool.filament
  const colours = (filament?.multi_color_hexes || '')
    .split(',')
    .map(hex6)
    .filter(Boolean)
  return (colours.length > 1 ? colours[0] : hex6(filament?.color_hex)) || ''
}

function cost(spool: HistorySpool, grams: number): number | null {
  const price =
    typeof spool.price === 'number' ? spool.price : spool.filament?.price
  const weight = spool.initial_weight || spool.filament?.weight
  if (typeof price !== 'number' || typeof weight !== 'number' || weight <= 0)
    return null
  return Number(((price / weight) * grams).toFixed(4))
}

/** Project hist_note’s write from already-normalized history, without storage or command authority. */
export function reconcileHistory(input: {
  history: readonly HistoryEntry[]
  entry: BookingEntry
  spools: ReadonlyMap<number, HistorySpool>
  now: number
  spoolLabel: (spool: HistorySpool) => string
}): { history: HistoryEntry[]; changed: boolean } {
  const { history, entry, spools } = input
  const old = history.find((item) => item.id === entry.id)
  const previous = new Map(old?.rows.map((row) => [row.spool, row]))
  const rows: HistoryRow[] = []
  for (const row of entry.rows) {
    if (row.state !== 'booked' || !row.grams) continue
    const spool = spools.get(row.spool)
    const prior = previous.get(row.spool)
    const details =
      spool && Object.keys(spool).length
        ? {
            label: row.label || input.spoolLabel(spool),
            material: spool.filament?.material || row.material || '',
            colour: colour(spool) || hex6(row.colour),
            cost: cost(spool, row.grams),
          }
        : prior
    rows.push({
      spool: row.spool,
      grams: row.grams,
      label: details?.label || row.label || '',
      material: details?.material || row.material || '',
      colour: details?.colour || hex6(row.colour),
      cost: details?.cost ?? null,
      ...(typeof row.ws === 'number' ? { ws: row.ws } : {}),
      ...(typeof row.wp === 'number' ? { wp: row.wp } : {}),
    })
  }
  if (!rows.length && !old) return { history: [...history], changed: false }
  const next = history.filter((item) => item.id !== entry.id)
  if (rows.length) {
    next.push({
      id: entry.id,
      time: entry.time || input.now,
      name: entry.name || '',
      printer: entry.printer || '',
      result: entry.result || '',
      pct: entry.pct ?? null,
      rows,
      ...(entry.origin ? { origin: entry.origin } : {}),
      ...(entry.printer_id ? { printer_id: entry.printer_id } : {}),
    })
    next.sort((a, b) => (a.time || 0) - (b.time || 0))
  }
  return { history: next, changed: true }
}
