// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/stats.py (stats_data).
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors

// The Stats tab's numbers are computed by statsData (spooler-detail-stats.ts); history parsing and the
// origin filter live in history-origin.ts. This module ports the remaining parts of stats_data: the
// local calendar it reads through time.localtime/time.mktime, str(period), core.parse_low for the
// low-stock setting, and the strict key reads (e["name"], ...) a hand-edited history fails on.

import { histHere, historyEntries } from './history-origin.ts'
import {
  statsData,
  type HistoryEntry,
  type HistoryRow,
  type Spool,
} from './spooler-detail-stats.ts'

/** core.LOW_DEFAULT, in grams. */
export const LOW_STOCK_DEFAULT = 100

const DAY = 86400

export type StatsProjection = ReturnType<typeof statsData>

export interface StatsProjectionInput {
  /** The parsed contents of history.json (any JSON value). */
  history: unknown
  /** The spoolman_url setting. */
  spoolmanUrl: string | null | undefined
  /** The low_stock_grams setting, as stored. */
  lowStockGrams: unknown
  /** The Stats tab period selector value, as received. */
  period: unknown
  /** Unix seconds; replaces time.time(). */
  now: number
  /** IANA time zone; replaces the host's local time. */
  timeZone: string
  /** Currency code from stats_currency(). */
  code: string
  /** Spoolman spools (plate_spools), with label and colour already resolved. */
  spools: Spool[]
  /** Translated "Other". */
  otherLabel: string
}

/** Python's str() of the period value: unknown values fall back to 30 days in statsData. */
export function statsPeriod(period: unknown): string {
  if (period === null || period === undefined) return 'None'
  if (typeof period === 'boolean') return period ? 'True' : 'False'
  return String(period)
}

const PY_FLOAT =
  /^[+-]?(?:(?:\d(?:_?\d)*)(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?$/
const PY_SPECIAL = /^[+-]?(?:inf|infinity|nan)$/i

function pythonFloat(value: unknown): number | null {
  if (typeof value === 'number') return value
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (PY_SPECIAL.test(text))
    return text.toLowerCase().includes('nan') ? NaN : Infinity
  return PY_FLOAT.test(text) ? Number(text.replace(/_/g, '')) : null
}

/** core.parse_low: the low-stock threshold in grams, LOW_STOCK_DEFAULT when unusable. */
export function parseLowStock(value: unknown): number {
  const grams = pythonFloat(value)
  if (grams === null || !Number.isFinite(grams) || grams < 0)
    return LOW_STOCK_DEFAULT
  // int(-0.0) is 0.
  return grams + 0
}

interface WallClock {
  year: number
  month: number
  day: number
  weekday: number
  /** Wall-clock time read as if it were UTC, in seconds. */
  wall: number
}

function wallClock(seconds: number, timeZone: string): WallClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(seconds * 1000))
  const get = (type: string): number =>
    Number(parts.find((p) => p.type === type)?.value)
  const [year, month, day] = [get('year'), get('month'), get('day')]
  const date = Date.UTC(year, month - 1, day)
  return {
    year,
    month,
    day,
    // tm_wday: Monday is 0.
    weekday: (new Date(date).getUTCDay() + 6) % 7,
    wall: date / 1000 + get('hour') * 3600 + get('minute') * 60 + get('second'),
  }
}

const offsetAt = (seconds: number, timeZone: string): number =>
  wallClock(Math.floor(seconds), timeZone).wall - Math.floor(seconds)

/**
 * time.mktime((year, month, day, 0, 0, 0, 0, 0, -1)) in timeZone: the Unix seconds of local midnight.
 * Out-of-range days roll over as in mktime. A repeated midnight takes the later offset and a skipped
 * one the earlier offset, as glibc does (America/Santiago 2026-09-06 gives 01:00 -03).
 */
export function localMidnight(
  year: number,
  month: number,
  day: number,
  timeZone: string,
): number {
  const wall = Date.UTC(year, month - 1, day) / 1000
  const before = offsetAt(wall - DAY, timeZone)
  const after = offsetAt(wall + DAY, timeZone)
  for (const offset of [after, before])
    if (offsetAt(wall - offset, timeZone) === offset) return wall - offset
  return wall - before
}

export interface StatsCalendar {
  yearStart: number
  /** Nine Monday midnights: the starts of the last eight weeks, then the end of this week. */
  weekStarts: [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ]
}

/** The local year start and week boundaries stats_data reads from time.localtime(now). */
export function statsCalendar(now: number, timeZone: string): StatsCalendar {
  const lt = wallClock(now, timeZone)
  const monday = lt.day - lt.weekday
  const weekStarts = Array.from({ length: 9 }, (_, k) =>
    localMidnight(lt.year, lt.month, monday - 7 * (7 - k), timeZone),
  ) as StatsCalendar['weekStarts']
  return { yearStart: localMidnight(lt.year, 1, 1, timeZone), weekStarts }
}

// Python's isinstance(x, (int, float)) accepts bool; arithmetic treats it as 0 or 1.
const pyNumber = (value: unknown): unknown =>
  typeof value === 'boolean' ? Number(value) : value

function requireKey(entry: Record<string, unknown>, key: string): void {
  if (!Object.hasOwn(entry, key))
    throw new TypeError(`Spooler history entry is missing "${key}"`)
}

function typedEntry(entry: Record<string, unknown>): HistoryEntry {
  const time = entry.time
  if (time !== undefined && time !== null && typeof time !== 'number')
    throw new TypeError('Spooler history time must be a number')
  const rows = (entry.rows as Record<string, unknown>[]).map((row) => {
    const typed: Record<string, unknown> = {
      ...row,
      grams: pyNumber(row.grams),
    }
    for (const key of ['ws', 'wp', 'cost'])
      if (Object.hasOwn(row, key)) typed[key] = pyNumber(row[key])
    return typed as unknown as HistoryRow
  })
  return { ...entry, time: time ?? null, rows } as unknown as HistoryEntry
}

/** stats_data(period) over injected settings, history, spools, clock and time zone. */
export function statsProjection(input: StatsProjectionInput): StatsProjection {
  const period = statsPeriod(input.period)
  const origin = (input.spoolmanUrl ?? '').trim().replace(/\/+$/, '')
  const raw = histHere(historyEntries(input.history), input.spoolmanUrl)
  const calendar = statsCalendar(input.now, input.timeZone)
  const history = raw.map(typedEntry)
  const first = raw[0]
  if (first) requireKey(first, 'time')
  const start =
    period === 'all'
      ? 0
      : period === 'year'
        ? calendar.yearStart
        : input.now - (period === '90' ? 90 : 30) * DAY
  raw.forEach((entry, i) => {
    if ((history[i]?.time || 0) >= start)
      for (const key of ['time', 'name', 'printer', 'result'])
        requireKey(entry, key)
  })
  return statsData({
    history,
    origin,
    now: input.now,
    code: input.code,
    spools: input.spools,
    lowStockGrams: parseLowStock(input.lowStockGrams),
    otherLabel: input.otherLabel,
    calendar,
    period,
  })
}
