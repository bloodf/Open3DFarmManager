// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
// Port of _hist_entry from Spooler plugin/spooler/stats.py at 084e3da36b57d3cbe24fe173d6a4cb448cba7030.
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors

type HistoryObject = Record<string, unknown>

function isObject(value: unknown): value is HistoryObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Python's bool is a subclass of int, so the upstream isinstance check accepts it.
function isPythonNumber(value: unknown): value is number | boolean {
  return typeof value === 'number' || typeof value === 'boolean'
}

/** Normalize one persisted history entry in the same way as Spooler's Stats tab. */
export function historyEntry(value: unknown): HistoryObject | null {
  if (!isObject(value) || !Array.isArray(value.rows)) return null

  const rows = value.rows.flatMap((row: unknown) => {
    if (
      !isObject(row) ||
      !Object.hasOwn(row, 'spool') ||
      !isPythonNumber(row.grams)
    )
      return []
    const normalized: HistoryObject = { label: '', colour: '', ...row }
    if (!isPythonNumber(normalized.ws) || !isPythonNumber(normalized.wp)) {
      delete normalized.ws
      delete normalized.wp
    }
    return [normalized]
  })
  return { ...value, rows }
}

function pythonTruthy(value: unknown): boolean {
  if (
    value === null ||
    value === undefined ||
    value === false ||
    value === 0 ||
    value === ''
  )
    return false
  if (Array.isArray(value)) return value.length > 0
  if (isObject(value)) return Object.keys(value).length > 0
  return true
}

function cleanUrl(value: unknown): string {
  if (!pythonTruthy(value)) return ''
  if (typeof value !== 'string')
    throw new TypeError('Spoolman URL must be a string')
  return value.trim().replace(/\/+$/, '')
}

/** Select history belonging to the configured Spoolman, keeping legacy entries. */
export function historyHere(
  history: HistoryObject[],
  spoolmanUrl: unknown,
): HistoryObject[] {
  const here = cleanUrl(spoolmanUrl)
  return history.filter(
    (entry) => !pythonTruthy(entry.origin) || cleanUrl(entry.origin) === here,
  )
}
