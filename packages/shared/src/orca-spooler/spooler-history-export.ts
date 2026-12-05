// SPDX-License-Identifier: GPL-3.0-only
// Spooler - Spoolman inventory for OrcaSlicer, a fork of Spoolio
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
//
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/stats.py
// (csv_cell, export_history, is_calibration, with the private period_start,
// hist_here, _hist_entry and, from sources.py, clean_url they depend on).
// Licence and notices: third_party/orca-ports/spooler-history-export/. This
// file stays GPL-3.0-only inside the AGPL-3.0-or-later project, combined under
// section 13 of both licences.
//
// Modified 2026-12-04:
// - TypeScript. history.json (already parsed), the Spoolman URL, the current
//   time and the local clock are explicit inputs.
// - export_history returns an intent holding the file name and CSV text. It
//   writes nothing, creates and opens no folder, and has no user-facing text;
//   reporting a failed write belongs to whoever performs it.
// - Parsed JSON does not keep 12 apart from 12.0. Cost and the two waste
//   columns, which the source computes as floats, are written as Python floats
//   ("5.0"). Other numbers are written as JavaScript writes them ("12").
// - A list or object in a text field is written as JSON, not as a Python repr.

/** Local wall-clock fields; `month` is 1 to 12. */
export interface LocalTime {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

export interface LocalClock {
  /** Local fields of a time in epoch seconds. */
  localtime(epochSeconds: number): LocalTime
  /** Epoch seconds of local 1 January 00:00:00 of `year`. */
  year_start(year: number): number
}

export interface HistoryExportState {
  /** Parsed history.json. Anything but a list, including a missing file, is empty. */
  history: unknown
  /** The Spoolman URL in Settings. */
  spoolman_url: string | null | undefined
  /** Epoch seconds. */
  now: number
  clock: LocalClock
}

export interface HistoryExportIntent {
  kind: 'write_history_export'
  /** Folder under the caller's data directory. */
  folder: 'exports'
  filename: string
  /** Starts with a byte order mark; to be encoded as UTF-8. */
  content: string
}

type Dict = Record<string, unknown>
type Entry = Dict & { rows: Dict[] }

const FORMULA_STARTS = new Set(['=', '+', '-', '@', '\t', '\r'])

/** Text that starts like a spreadsheet formula gets an apostrophe in front. */
export function csv_cell(value: unknown): unknown {
  return typeof value === 'string' && FORMULA_STARTS.has(value.charAt(0))
    ? `'${value}`
    : value
}

// Python's Unicode \s, \b and case-insensitive "i" differ from JavaScript's.
const SPACE = String.raw`\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000`
const SEP = `[${SPACE}_-]*`
const WORD = String.raw`[\p{L}\p{N}_]`
const START = `(?<!${WORD})`
const END = `(?!${WORD})`
const I = String.raw`[iİı]`

// OrcaSlicer's Calibration menu names its test prints after the test; so do the common hand-made towers.
const CALIBRATION_NAME = new RegExp(
  [
    `cal${I}b`,
    `flow${SEP}rate`,
    `pressure${SEP}advance`,
    `${START}pa${SEP}(l${I}ne|pattern|tower|test)${END}`,
    `temp(erature)?${SEP}tower`,
    `retract${I}on${SEP}(test|tower)`,
    `max${SEP}volumetr${I}c`,
    `${START}mvs${END}`,
    `${START}vfa${END}`,
    `${I}nput${SEP}shap`,
    `junct${I}on${SEP}dev${I}at${I}on`,
    `corner${I}ng${SEP}test`,
  ].join('|'),
  'iu',
)

/**
 * A calibration test print (flow, pressure advance, temperature, retraction,
 * max volumetric speed, VFA, input shaping), told from its print name. Its
 * prime tower and flushes are part of the test, not waste.
 */
export function is_calibration(name: unknown): boolean {
  return typeof name === 'string' && CALIBRATION_NAME.test(name)
}

function isDict(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Python isinstance(value, (int, float)), which includes booleans. */
function isNumber(value: unknown): value is number | boolean {
  return typeof value === 'number' || typeof value === 'boolean'
}

/** Python truthiness of a parsed JSON value. */
function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0
  if (isDict(value)) return Object.keys(value).length > 0
  if (typeof value === 'number') return value !== 0
  return Boolean(value)
}

/** Python `value or ""`. */
function orBlank(value: unknown): unknown {
  return truthy(value) ? value : ''
}

function hist_entry(e: unknown): Entry | undefined {
  if (!isDict(e) || !Array.isArray(e.rows)) return undefined
  const rows = e.rows
    .filter(
      (r): r is Dict =>
        isDict(r) && Object.hasOwn(r, 'spool') && isNumber(r.grams),
    )
    // The waste split is a pair of numbers or nothing.
    .map((r) => {
      if (isNumber(r.ws) && isNumber(r.wp)) return r
      const { ws: _ws, wp: _wp, ...rest } = r
      return rest
    })
  return { ...e, rows }
}

const EDGE_SPACE = new RegExp(`^[${SPACE}]+|[${SPACE}]+$`, 'g')

function clean_url(url: unknown): string {
  if (!truthy(url)) return ''
  if (typeof url !== 'string') throw new TypeError('URL must be text')
  return url.replace(EDGE_SPACE, '').replace(/(?<!\/)\/+$/, '')
}

/**
 * The history of the Spoolman in Settings: spool ids are only unique inside one
 * server. Entries without an "origin" can't be told apart and stay in.
 */
function hist_here(hist: Entry[], spoolmanUrl: unknown): Entry[] {
  const here = clean_url(spoolmanUrl)
  return hist.filter((e) => !truthy(e.origin) || clean_url(e.origin) === here)
}

const PERIODS = new Map([
  ['30', 30],
  ['90', 90],
  ['year', 0],
  ['all', -1],
])

export function period_start(
  period: unknown,
  now: number,
  clock: LocalClock,
): number {
  const key =
    typeof period === 'string' || typeof period === 'number'
      ? String(period)
      : ''
  const days = PERIODS.get(key) ?? 30
  if (days > 0) return now - days * 86400
  if (days === 0) return clock.year_start(clock.localtime(now).year)
  return 0
}

/** The entry's time in epoch seconds, 0 when it has none. */
function entry_time(e: Entry): number {
  if (!truthy(e.time)) return 0
  if (!isNumber(e.time)) throw new TypeError('History time must be a number')
  return Number(e.time)
}

/** Python str() of a float. */
function float_text(value: number): string {
  if (Number.isNaN(value)) return 'nan'
  if (!Number.isFinite(value)) return value > 0 ? 'inf' : '-inf'
  if (Object.is(value, -0)) return '-0.0'
  return Number.isInteger(value) ? `${value}.0` : String(value)
}

/** Python round(value, 2): exact binary value, ties to even. */
function round2(value: number): number {
  if (!Number.isFinite(value)) return value
  // Only odd multiples of 1/8 sit exactly between two hundredths.
  if (Math.abs((value * 8) % 2) !== 1) return Number(value.toFixed(2))
  const low = Math.floor(value * 100)
  return (low % 2 === 0 ? low : low + 1) / 100
}

function waste_grams(grams: unknown, fraction: unknown): string {
  return isNumber(fraction)
    ? float_text(round2(Number(grams) * Number(fraction)))
    : ''
}

/** One field as Python's csv.writer (excel dialect) writes it. */
function csv_field(value: unknown): string {
  let text: string
  if (value === null || value === undefined) text = ''
  else if (typeof value === 'boolean') text = value ? 'True' : 'False'
  // JSON keeps a list or object from starting like a formula.
  else if (typeof value === 'object') text = JSON.stringify(value)
  else text = String(value)
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

const HEADER = [
  'Date',
  'Print',
  'Printer',
  'Result',
  'Progress %',
  'Spool ID',
  'Spool',
  'Material',
  'Colour',
  'Grams',
  'Cost',
  'Waste Support g',
  'Waste Purge g',
  'Calibration',
]

const two = (n: number): string => String(n).padStart(2, '0')

/**
 * The CSV of the period's print history, one line per booked spool row.
 * `period` is "30", "90", "year" or "all"; anything else means 30 days.
 */
export function export_history(
  period: unknown,
  state: HistoryExportState,
): HistoryExportIntent {
  const { now, clock } = state
  const start = period_start(period, now, clock)
  const loaded = Array.isArray(state.history)
    ? state.history.map(hist_entry).filter((e) => e !== undefined)
    : []
  const hist = hist_here(loaded, state.spoolman_url).filter(
    (e) => entry_time(e) >= start,
  )
  const lines: unknown[][] = [HEADER]
  for (const e of hist) {
    const t = clock.localtime(entry_time(e))
    const when = `${t.year}-${two(t.month)}-${two(t.day)}T${two(t.hour)}:${two(t.minute)}:${two(t.second)}`
    const cal = is_calibration(e.name) ? 'yes' : ''
    for (const r of e.rows) {
      // Floats formatted here skip csv_cell: the source passes them as numbers,
      // so a negative one gets no apostrophe.
      const cost =
        typeof r.cost === 'number' ? float_text(r.cost) : csv_cell(r.cost)
      lines.push([
        ...[
          when,
          orBlank(e.name),
          orBlank(e.printer),
          orBlank(e.result),
          e.pct,
          r.spool,
          orBlank(r.label),
          orBlank(r.material),
          orBlank(r.colour),
          r.grams,
        ].map(csv_cell),
        cost,
        cal ? '' : waste_grams(r.grams, r.ws),
        cal ? '' : waste_grams(r.grams, r.wp),
        cal,
      ])
    }
  }
  const stamp = clock.localtime(now)
  return {
    kind: 'write_history_export',
    folder: 'exports',
    filename: `history-${stamp.year}${two(stamp.month)}${two(stamp.day)}-${two(stamp.hour)}${two(stamp.minute)}.csv`,
    content:
      '\ufeff' +
      lines.map((line) => `${line.map(csv_field).join(',')}\r\n`).join(''),
  }
}
