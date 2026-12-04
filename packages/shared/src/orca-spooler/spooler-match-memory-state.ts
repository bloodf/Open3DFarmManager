// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/filmatch.py
// (load_matches, recall, remember). Persistence and clock reads stay with the caller.

export type MatchEntry = {
  default?: string
  printers?: Record<string, string>
  updated?: number
}
export type MatchStore = { version: 1; entries: Record<string, MatchEntry> }
export type MemoryResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: 'malformed' | 'stale' | 'limit' }

const MAX_ITEMS = 4096
const MAX_TEXT = 1024
const MAX_LOOKUPS = 65536
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_TEXT
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const empty = (): MatchStore => ({ version: 1, entries: {} })

/** Parse a supplied snapshot. null represents an absent file. */
export function loadMatches(snapshot: unknown): MemoryResult<MatchStore> {
  if (snapshot === null) return { ok: true, value: empty() }
  if (!object(snapshot) || !object(snapshot.entries))
    return { ok: false, reason: 'malformed' }
  if (snapshot.version !== 1) return { ok: false, reason: 'stale' }
  if (
    Object.keys(snapshot).some((key) => key !== 'version' && key !== 'entries')
  )
    return { ok: false, reason: 'malformed' }
  const entries = Object.entries(snapshot.entries)
  if (entries.length > MAX_ITEMS) return { ok: false, reason: 'limit' }
  const result: MatchStore = empty()
  for (const [key, raw] of entries) {
    if (!text(key) || !object(raw)) return { ok: false, reason: 'malformed' }
    if (
      Object.keys(raw).some(
        (k) => !['default', 'printers', 'updated'].includes(k),
      )
    )
      return { ok: false, reason: 'malformed' }
    if (raw.default !== undefined && !text(raw.default))
      return { ok: false, reason: 'malformed' }
    if (raw.updated !== undefined && !Number.isSafeInteger(raw.updated))
      return { ok: false, reason: 'malformed' }
    const entry: MatchEntry = {}
    if (typeof raw.default === 'string') entry.default = raw.default
    if (typeof raw.updated === 'number') entry.updated = raw.updated
    if (raw.printers !== undefined) {
      if (!object(raw.printers)) return { ok: false, reason: 'malformed' }
      const printers = Object.entries(raw.printers)
      if (printers.length > MAX_ITEMS) return { ok: false, reason: 'limit' }
      const valid: [string, string][] = []
      for (const [key, value] of printers) {
        if (!text(key) || !text(value))
          return { ok: false, reason: 'malformed' }
        valid.push([key, value])
      }
      entry.printers = Object.fromEntries(valid)
    }
    Object.defineProperty(result.entries, key, {
      value: entry,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return { ok: true, value: result }
}

/** Keys and stores are ordered by the caller; names are deduplicated in first-seen order. */
export function recall(
  stores: readonly MatchStore[],
  keys: readonly string[],
  printer = '',
): MemoryResult<string[]> {
  if (
    stores.length > MAX_ITEMS ||
    keys.length > MAX_ITEMS ||
    stores.length * keys.length > MAX_LOOKUPS
  )
    return { ok: false, reason: 'limit' }
  if (!text(printer) || keys.some((key) => !text(key)))
    return { ok: false, reason: 'malformed' }
  const checked: MatchStore[] = []
  for (const store of stores) {
    const parsed = loadMatches(store)
    if (!parsed.ok) return parsed
    checked.push(parsed.value)
  }
  const names: string[] = []
  for (const key of keys)
    for (const store of checked) {
      const entry = Object.hasOwn(store.entries, key)
        ? store.entries[key]
        : undefined
      for (const name of [
        printer && entry?.printers && Object.hasOwn(entry.printers, printer)
          ? entry.printers[printer]
          : undefined,
        entry?.default,
      ]) {
        if (name && !names.includes(name)) {
          if (names.length === MAX_ITEMS) return { ok: false, reason: 'limit' }
          names.push(name)
        }
      }
    }
  return { ok: true, value: names }
}

/** Return the updated snapshot; the caller owns persistence and supplies the timestamp. */
export function remember(
  store: MatchStore,
  choices: Record<string, string>,
  printer: string,
  now: number,
): MemoryResult<MatchStore> {
  if (!text(printer) || !Number.isSafeInteger(now))
    return { ok: false, reason: 'malformed' }
  const pairs = Object.entries(choices)
  if (pairs.length > MAX_ITEMS) return { ok: false, reason: 'limit' }
  if (pairs.some(([key, name]) => !text(key) || !text(name)))
    return { ok: false, reason: 'malformed' }
  const result = loadMatches(store)
  if (!result.ok) return result
  for (const [key, name] of pairs) {
    const old = Object.hasOwn(result.value.entries, key)
      ? result.value.entries[key]
      : undefined
    // Source: a printer choice replaces that printer's name and drops empty
    // printer names; a default choice leaves the printer map untouched.
    const before = Object.entries(old?.printers ?? {})
    const printers = printer
      ? Object.fromEntries(
          (before.some(([k]) => k === printer)
            ? before.map(([k, v]): [string, string] => [
                k,
                k === printer ? name : v,
              ])
            : [...before, [printer, name] as [string, string]]
          ).filter(([, value]) => value),
        )
      : Object.fromEntries(before)
    if (Object.keys(printers).length > MAX_ITEMS)
      return { ok: false, reason: 'limit' }
    const fallback = printer ? old?.default : name
    const entry: MatchEntry = {
      ...(fallback ? { default: fallback } : {}),
      printers,
      updated: now,
    }
    if (Object.keys(printers).length || entry.default)
      Object.defineProperty(result.value.entries, key, {
        value: entry,
        enumerable: true,
        writable: true,
        configurable: true,
      })
    else delete result.value.entries[key]
  }
  if (Object.keys(result.value.entries).length > MAX_ITEMS)
    return { ok: false, reason: 'limit' }
  return result
}

/** Select the first recalled name the caller has verified exists and fits this observation. */
export function recallAvailable(
  stores: readonly MatchStore[],
  keys: readonly string[],
  printer: string,
  available: readonly string[],
): MemoryResult<string | null> {
  if (available.length > MAX_ITEMS) return { ok: false, reason: 'limit' }
  if (available.some((name) => !text(name)))
    return { ok: false, reason: 'malformed' }
  const recalled = recall(stores, keys, printer)
  if (!recalled.ok) return recalled
  const usable = new Set(available)
  return {
    ok: true,
    value: recalled.value.find((name) => usable.has(name)) ?? null,
  }
}
