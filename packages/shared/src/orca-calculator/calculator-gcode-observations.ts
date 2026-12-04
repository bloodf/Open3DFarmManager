// SPDX-License-Identifier: MIT
// Copyright (c) 2026 bloodf
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc
// src/orca_print_calculator/core.py: parse_duration, _first, _floats,
// _split_strings, _config, _slots, _times, consumption_state, parse_gcode.
//
// Deviation from source: the source reads the head/tail from a file path
// (read_gcode_parts). This port never opens files; the caller supplies the
// already-bounded head and tail text. Text over the source caps is refused.

/** Source HEAD_CAP: the largest head the source ever reads (bytes ≥ chars). */
export const CALCULATOR_GCODE_HEAD_MAX_CHARS = 512 * 1024
/** Source TAIL_BYTES: the tail window the source reads (bytes ≥ chars). */
export const CALCULATOR_GCODE_TAIL_MAX_CHARS = 192 * 1024

/** `known`: a slot reported positive use. `zero`: stated and all 0. `missing`: never free. */
export type CalculatorConsumption = 'known' | 'zero' | 'missing'
export type CalculatorFlavour = 'bbl' | 'orca'

export interface CalculatorSlot {
  /** 1-based slot number, in file order. */
  readonly n: number
  /** Positive grams, or null when unread, negative or 0 beside other use. */
  readonly grams: number | null
  readonly mm: number | null
  readonly cm3: number | null
}

export interface CalculatorGcodeObservations {
  readonly seconds: number | null
  readonly modelSeconds: number | null
  readonly slots: readonly CalculatorSlot[]
  readonly consumption: CalculatorConsumption
  readonly totalGrams: number | null
  readonly printerModel: string | null
  readonly filamentPresets: readonly string[] | null
  readonly filamentCost: readonly (number | null)[] | null
  readonly filamentDensity: readonly (number | null)[] | null
  readonly filamentNotes: readonly string[] | null
  readonly filamentColour: readonly string[] | null
  readonly filamentType: readonly string[] | null
  readonly flavour: CalculatorFlavour
}

/** Caller-supplied bounded snapshot; null/undefined read as empty, like the source. */
export interface CalculatorGcodeSnapshot {
  readonly head?: string | null
  readonly tail?: string | null
}

export type CalculatorGcodeRefusalCode =
  'invalid-input' | 'head-too-large' | 'tail-too-large'

export type CalculatorGcodeResult =
  | { readonly ok: true; readonly observations: CalculatorGcodeObservations }
  | {
      readonly ok: false
      readonly code: CalculatorGcodeRefusalCode
      readonly message: string
    }

const REFUSAL_MESSAGES: Readonly<Record<CalculatorGcodeRefusalCode, string>> = {
  'invalid-input':
    'Não foi possível ler o G-code: o início e o fim do arquivo precisam ser texto.',
  'head-too-large':
    'O início do G-code enviado é maior que o limite de 512 KiB. Envie apenas o trecho inicial.',
  'tail-too-large':
    'O fim do G-code enviado é maior que o limite de 192 KiB. Envie apenas o trecho final.',
}

function refuse(code: CalculatorGcodeRefusalCode): CalculatorGcodeResult {
  return { ok: false, code, message: REFUSAL_MESSAGES[code] }
}

const DURATION_SCALE = { d: 86400, h: 3600, m: 60, s: 1 } as const
const DURATION_FULL = /^\s*(?:\d+\s*[dhms]\s*)+$/
const DURATION_PART = /(\d+)\s*([dhms])/g

/**
 * `1d 2h 3m 4s`, `2h 3m`, `45s` -> seconds, or null. ASCII digits only; a
 * total beyond Number.MAX_SAFE_INTEGER is null (source uses unbounded ints).
 */
export function parseDuration(text: unknown): number | null {
  if (typeof text !== 'string' || !DURATION_FULL.test(text)) return null
  let total = 0
  for (const [, n, unit] of text.matchAll(DURATION_PART)) {
    total += Number(n) * DURATION_SCALE[unit as keyof typeof DURATION_SCALE]
  }
  return Number.isSafeInteger(total) ? total : null
}

/**
 * Python `re.M` `^`/`$` lines: split on `\n` only; `\r` stays in the line.
 * Per-line patterns use the `s` flag so `.` matches `\r`, like Python's `.`.
 */
function lines(text: string): string[] {
  return text.split('\n')
}

/** Source `_first`: first line match, searching each text in the given order. */
function first(pattern: RegExp, ...texts: string[]): RegExpExecArray | null {
  for (const text of texts) {
    for (const line of lines(text)) {
      const found = pattern.exec(line)
      if (found) return found
    }
  }
  return null
}

// Python float(): optional sign, digits with single `_` between digits, exponent.
const PY_FLOAT =
  /^[+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?$/

function pyFloat(item: string): number | null {
  const trimmed = item.trim()
  if (!PY_FLOAT.test(trimmed)) return null
  const value = Number(trimmed.replaceAll('_', ''))
  return Number.isFinite(value) ? value : null
}

/** Source `_floats`: comma list -> numbers; blank, bad or non-finite -> null. */
function floats(raw: string | undefined): (number | null)[] | null {
  if (raw === undefined) return null
  return raw.split(',').map(pyFloat)
}

/** Source `_split_strings`: `;` list; quoted entries keep `;` and C-style escapes. */
function splitStrings(raw: string | undefined): string[] | null {
  if (raw === undefined) return null
  const out: string[] = []
  let cur = ''
  let quoted = false
  let esc = false
  for (const ch of raw) {
    if (esc) {
      cur += ch === 'n' ? '\n' : ch
      esc = false
    } else if (quoted && ch === '\\') {
      esc = true
    } else if (ch === '"') {
      quoted = !quoted
    } else if (ch === ';' && !quoted) {
      out.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur)
  return out
}

const CONFIG_KEYS = new Set([
  'printer_model',
  'filament_settings_id',
  'filament_cost',
  'filament_density',
  'filament_notes',
  'filament_colour',
  'filament_type',
])
const CONFIG_LINE = /^; (\w+) = (.*)$/s

/** Source `_config`: `; key = value` lines; later lines and later texts win. */
function config(...texts: string[]): ReadonlyMap<string, string> {
  const found = new Map<string, string>()
  for (const text of texts) {
    for (const line of lines(text)) {
      const match = CONFIG_LINE.exec(line)
      if (match && CONFIG_KEYS.has(match[1]!)) {
        found.set(match[1]!, match[2]!.replace(/\r+$/, ''))
      }
    }
  }
  return found
}

type Unit = 'mm' | 'cm3' | 'g'
const UNIT_LINES: Readonly<Record<Unit, RegExp>> = {
  mm: /^; filament used \[mm\] = (.*)$/s,
  cm3: /^; filament used \[cm3\] = (.*)$/s,
  g: /^; filament used \[g\] = (.*)$/s,
}

const truthyPositive = (v: number | null): boolean => v !== null && v > 0

/** Source `_slots`: tail before head; a slot is kept when any reading is positive. */
function slotsOf(
  tail: string,
  head: string,
): { slots: CalculatorSlot[]; grams: (number | null)[] | null } {
  const series = {} as Record<Unit, (number | null)[] | null>
  for (const unit of ['mm', 'cm3', 'g'] as const) {
    const found = first(UNIT_LINES[unit], tail, head)
    series[unit] = found ? floats(found[1]) : null
  }
  const count = Math.max(
    0,
    ...Object.values(series).map((v) => (v && v.length > 0 ? v.length : 0)),
  )
  const at = (unit: Unit, i: number): number | null => series[unit]?.[i] ?? null
  const slots: CalculatorSlot[] = []
  for (let i = 0; i < count; i++) {
    const mm = at('mm', i)
    const cm3 = at('cm3', i)
    const g = at('g', i)
    if ([mm, cm3, g].some(truthyPositive)) {
      // Negative is unreadable; 0 g beside positive length/volume is unknown, never free.
      slots.push({ n: i + 1, grams: g !== null && g > 0 ? g : null, mm, cm3 })
    }
  }
  return { slots, grams: series.g }
}

const BBL_TIMES =
  /^; model printing time: ([^;\n]*); total estimated time: ([^;\n]*)/
const ORCA_TIME = /^; estimated printing time \(normal mode\) = (.*)$/s

/** Source `_times`: Bambu total estimate (head first) or Orca normal mode (tail first). */
function times(
  head: string,
  tail: string,
): [number | null, number | null, CalculatorFlavour] {
  const bbl = first(BBL_TIMES, head, tail)
  if (bbl) return [parseDuration(bbl[2]), parseDuration(bbl[1]), 'bbl']
  const orca = first(ORCA_TIME, tail, head)
  return [orca ? parseDuration(orca[1]) : null, null, 'orca']
}

/**
 * `known`: at least one slot reported positive use. `zero`: the file states a
 * weight and every reading is 0. `missing`: nothing usable; never read as free.
 */
export function consumptionState(
  slots: readonly CalculatorSlot[],
  totalGrams: number | null,
  grams: readonly (number | null)[] | null,
): CalculatorConsumption {
  if (slots.length > 0) return 'known'
  const readings = grams ?? []
  const stated = readings.length > 0 || totalGrams !== null
  if (
    stated &&
    (totalGrams === null || totalGrams === 0) &&
    readings.every((v) => v === 0)
  )
    return 'zero'
  return 'missing'
}

/** CPython ≥3.12 `sum()` of floats: Neumaier compensated summation. */
function pySum(values: readonly number[]): number {
  let sum = 0
  let c = 0
  for (const x of values) {
    const t = sum + x
    c += Math.abs(sum) >= Math.abs(x) ? sum - t + x : x - t + sum
    sum = t
  }
  return c !== 0 && Number.isFinite(c) ? sum + c : sum
}

/** Python `round(x, 2)`: nearest on the exact binary value, exact ties to even. */
function pyRound2(x: number): number {
  if (!Number.isFinite(x)) return x
  const magnitude = Math.abs(x)
  let rounded = Number(magnitude.toFixed(2))
  // Exact 2-decimal ties are odd multiples of 1/8; toFixed picks the larger.
  const eighths = magnitude * 8
  if (Number.isInteger(eighths) && eighths % 2 === 1) {
    const cents = Math.round(rounded * 100)
    if (cents % 2 === 1) rounded = (cents - 1) / 100
  }
  return x < 0 ? -rounded : rounded
}

function observe(head: string, tail: string): CalculatorGcodeObservations {
  const [seconds, modelSeconds, flavour] = times(head, tail)
  const { slots, grams } = slotsOf(tail, head)
  const total = first(/^; total filament used \[g\] = (.*)$/s, tail, head)
  const totalGrams = total
    ? (floats(total[1])?.[0] ?? null)
    : grams
      ? pyRound2(pySum(grams.filter((v): v is number => v !== null && v !== 0)))
      : null
  const cfg = config(head, tail)
  const model = (cfg.get('printer_model') ?? '').trim()
  return {
    seconds,
    modelSeconds,
    slots,
    consumption: consumptionState(slots, totalGrams, grams),
    totalGrams,
    printerModel: model || null,
    filamentPresets: splitStrings(cfg.get('filament_settings_id')),
    filamentCost: floats(cfg.get('filament_cost')),
    filamentDensity: floats(cfg.get('filament_density')),
    filamentNotes: splitStrings(cfg.get('filament_notes')),
    filamentColour: splitStrings(cfg.get('filament_colour')),
    filamentType: splitStrings(cfg.get('filament_type')),
    flavour,
  }
}

function text(value: unknown): string | undefined {
  if (value === null || value === undefined) return ''
  return typeof value === 'string' ? value : undefined
}

/**
 * Source `parse_gcode` over a supplied head/tail snapshot. Missing fields are
 * null, never guessed. Refuses non-text input and text over the source caps.
 */
export function parseCalculatorGcode(
  snapshot: CalculatorGcodeSnapshot,
): CalculatorGcodeResult {
  if (typeof snapshot !== 'object' || snapshot === null)
    return refuse('invalid-input')
  const head = text(snapshot.head)
  const tail = text(snapshot.tail)
  if (head === undefined || tail === undefined) return refuse('invalid-input')
  if (head.length > CALCULATOR_GCODE_HEAD_MAX_CHARS)
    return refuse('head-too-large')
  if (tail.length > CALCULATOR_GCODE_TAIL_MAX_CHARS)
    return refuse('tail-too-large')
  return { ok: true, observations: observe(head, tail) }
}
