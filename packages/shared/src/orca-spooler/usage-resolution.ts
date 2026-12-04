// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors

interface UsageRow {
  readonly slot: number
  readonly state: 'open' | 'sending' | 'unknown' | 'booked' | 'undone'
  readonly op?: 'book' | 'undo'
  readonly error?: string
  readonly spool?: number
  readonly grams?: number
  readonly label?: string
  readonly material?: string
  readonly colour?: string
  readonly ws?: number
  readonly wp?: number
}

export interface UsagePrint {
  readonly id: string
  readonly state: 'pending' | 'unknown' | 'booked' | 'undone'
  readonly rows: readonly UsageRow[]
  readonly time?: number
  readonly name?: string
  readonly printer?: string
  readonly result?: string
  readonly pct?: number | null
  readonly origin?: string
  readonly printer_id?: string
}

interface UsageHistoryRow {
  readonly spool: number
  readonly grams: number
  readonly label?: string
  readonly material?: string
  readonly colour?: string
  readonly cost?: number | null
  readonly ws?: number
  readonly wp?: number
}

export interface UsageHistoryEntry {
  readonly id: string
  readonly time: number
  readonly name: string
  readonly printer: string
  readonly result: string
  readonly pct?: number | null
  readonly origin?: string
  readonly printer_id?: string
  readonly rows: readonly UsageHistoryRow[]
}

interface UsageResolutionInput {
  readonly prints: readonly UsagePrint[]
  readonly history: readonly UsageHistoryEntry[]
  readonly observation: {
    readonly run: string
    readonly slot: unknown
    readonly outcome: unknown
  }
  readonly now: number
}

type UsageResolution =
  | { readonly kind: 'unchanged' }
  | {
      readonly kind: 'resolved'
      readonly prints: readonly UsagePrint[]
      readonly history: readonly UsageHistoryEntry[]
    }

function parseSlot(value: unknown): number {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : -1
  if (typeof value !== 'string') return -1
  const text = value.trim()
  if (!/^[+-]?\p{Decimal_Number}(?:_?\p{Decimal_Number})*$/u.test(text))
    return -1
  const decimal = text.replace(/[\p{Decimal_Number}]/gu, (digit) => {
    const code = digit.codePointAt(0) ?? 48
    let zero = code
    while (/\p{Decimal_Number}/u.test(String.fromCodePoint(zero - 1))) zero--
    return String((code - zero) % 10)
  })
  const slot = Number(decimal.replaceAll('_', ''))
  return Number.isSafeInteger(slot) ? slot : -1
}

function printState(
  rows: readonly UsageRow[],
  undo: boolean,
): UsagePrint['state'] {
  if (rows.some(({ state }) => state === 'unknown' || state === 'sending'))
    return 'unknown'
  if (undo)
    return rows.some(({ state }) => state === 'booked') ? 'booked' : 'undone'
  return rows.every(({ state }) => state === 'booked') ? 'booked' : 'pending'
}

function historyColour(value: string | undefined): string {
  const hex = value?.replace(/^#+/, '') ?? ''
  return /^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(hex)
    ? hex.slice(0, 6).toUpperCase()
    : ''
}

function projectHistory(
  entry: UsagePrint,
  history: readonly UsageHistoryEntry[],
  now: number,
): readonly UsageHistoryEntry[] {
  const old = history.find(({ id }) => id === entry.id)
  const previous = new Map(old?.rows.map((row) => [row.spool, row]))
  const rows: UsageHistoryRow[] = []
  for (const row of entry.rows) {
    if (row.state !== 'booked' || !row.grams || row.spool === undefined)
      continue
    const prior = previous.get(row.spool)
    rows.push({
      spool: row.spool,
      grams: row.grams,
      label: prior?.label || row.label || '',
      material: prior?.material || row.material || '',
      colour: prior?.colour || historyColour(row.colour),
      cost: prior?.cost ?? null,
      ...(typeof row.ws === 'number' ? { ws: row.ws } : {}),
      ...(typeof row.wp === 'number' ? { wp: row.wp } : {}),
    })
  }
  if (!rows.length && !old) return history

  const next = history.filter(({ id }) => id !== entry.id)
  if (!rows.length) return next
  next.push({
    id: entry.id,
    time: entry.time || now,
    name: entry.name || '',
    printer: entry.printer || '',
    result: entry.result || '',
    pct: entry.pct ?? null,
    rows,
    ...(entry.origin ? { origin: entry.origin } : {}),
    ...(entry.printer_id ? { printer_id: entry.printer_id } : {}),
  })
  return next.sort((left, right) => (left.time || 0) - (right.time || 0))
}

/** Project the result a user observed in Spoolman into the usage list and history. */
export function resolveUsageObservation({
  prints,
  history,
  observation,
  now,
}: UsageResolutionInput): UsageResolution {
  const { run, slot, outcome } = observation
  if (outcome !== 'applied' && outcome !== 'not_applied')
    return { kind: 'unchanged' }

  const entryIndex = prints.findIndex(({ id }) => id === run)
  const entry = prints[entryIndex]
  if (!entry) return { kind: 'unchanged' }
  const slotNumber = parseSlot(slot)
  const rowIndex = entry.rows.findIndex((row) => row.slot === slotNumber)
  const target = entry.rows[rowIndex]
  if (target?.state !== 'unknown') return { kind: 'unchanged' }

  const undo = target.op === 'undo'
  const applied = outcome === 'applied'
  const state = undo
    ? applied
      ? 'undone'
      : 'booked'
    : applied
      ? 'booked'
      : 'open'
  const rows = entry.rows.map<UsageRow>((row, index) =>
    index === rowIndex ? { ...target, state, error: '' } : row,
  )
  const updated = { ...entry, state: printState(rows, undo), rows }
  return {
    kind: 'resolved',
    prints: prints.map((print, index) =>
      index === entryIndex ? updated : print,
    ),
    history: projectHistory(updated, history, now),
  }
}
