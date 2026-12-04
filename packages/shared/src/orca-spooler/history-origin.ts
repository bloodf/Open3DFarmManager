// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

type JsonRecord = Record<string, unknown>

export interface HistoryRow extends JsonRecord {
  spool: unknown
  grams: number | boolean
}

export interface HistoryEntry extends JsonRecord {
  rows: HistoryRow[]
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Python's isinstance(value, (int, float)) includes booleans.
function isPythonNumber(value: unknown): value is number | boolean {
  return typeof value === 'number' || typeof value === 'boolean'
}

function cleanUrl(url: string | null | undefined): string {
  return (url ?? '').trim().replace(/\/+$/, '')
}

/** Parse the already-loaded history as the Stats tab does. */
export function historyEntries(data: unknown): HistoryEntry[] {
  if (!Array.isArray(data)) return []
  const entries: HistoryEntry[] = []
  for (const entry of data) {
    if (!isRecord(entry) || !Array.isArray(entry.rows)) continue
    const rows: HistoryRow[] = []
    for (const row of entry.rows) {
      if (!isRecord(row) || !('spool' in row) || !isPythonNumber(row.grams))
        continue
      const cleanRow: HistoryRow = {
        label: '',
        colour: '',
        ...row,
        spool: row.spool,
        grams: row.grams,
      }
      if (!isPythonNumber(cleanRow.ws) || !isPythonNumber(cleanRow.wp)) {
        delete cleanRow.ws
        delete cleanRow.wp
      }
      rows.push(cleanRow)
    }
    entries.push({ ...entry, rows })
  }
  return entries
}

/** Filter history for the configured Spoolman, retaining entries from before origins were recorded. */
export function histHere(
  history: readonly HistoryEntry[],
  spoolmanUrl: string | null | undefined,
): HistoryEntry[] {
  const here = cleanUrl(spoolmanUrl)
  return history.filter((entry) => {
    const origin = entry.origin
    if (
      origin === undefined ||
      origin === null ||
      origin === '' ||
      origin === false ||
      origin === 0 ||
      (Array.isArray(origin) && origin.length === 0) ||
      (isRecord(origin) && Object.keys(origin).length === 0)
    )
      return true
    if (typeof origin !== 'string')
      throw new TypeError('History origin must be a string')
    return cleanUrl(origin) === here
  })
}
