// Spooler - Spoolman inventory for OrcaSlicer, a fork of Spoolio
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// SPDX-License-Identifier: GPL-3.0-only
//
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/rfid.py
// (JOB_KEYS, job_ident, same_job, _ended, usage_orphan, ORPHAN_TEXT, usage_event).
//
// Modifications, 2026-12-04:
// - Ported from Python to TypeScript; source function names are kept for traceable parity.
// - Plugin globals and I/O are removed. usage_orphan takes the saved active run as explicit input
//   and usage_event takes no state; both return ordered effect intents instead of writing the usage
//   store, pushing notices, calling usage_finish or spawning threads. Callers apply the intents.
// - The store "drop" closure of usage_orphan is exposed as apply_usage_store_intent, a pure function.
// - The orphan notice is returned as the untranslated source template plus its values.
// - Python KeyError paths throw UsageKeyError; a KeyError raised after earlier side effects in the
//   source is returned as a trailing "error" intent so the earlier intents are kept, in order.
// - JSON-like lists and dictionaries use Python-style representations for job identifiers.

/** Job report keys that identify a print, in source order. */
export const JOB_KEYS = ['task_id', 'subtask_id', 'gcode_start_time'] as const

export type JobKey = (typeof JOB_KEYS)[number]

/** Result of job_ident. Key order matches the source dict: task_id, subtask_id, gcode_start_time, name, file. */
export type JobIdent = { [K in JobKey]: string } & {
  name: string
  file: string
}

/** A job record as stored or reported; persisted records may carry other keys or miss some. */
export type JobRecord = Readonly<Record<string, unknown>>

/** Saved active run as stored in the usage file. Only the fields used here are named. */
export type UsageRun = Readonly<Record<string, unknown>> & {
  readonly id?: unknown
  readonly pct?: unknown
  readonly file?: unknown
  readonly plan?: unknown
}

export type EndedRun = Record<string, unknown> & {
  printer: string
  printer_id: string
  result: string
  pct: unknown
}

export interface UsageStore {
  active: Record<string, unknown>
  last: Record<string, unknown>
  [key: string]: unknown
}

export class UsageKeyError extends Error {
  readonly key: string
  constructor(key: string) {
    super(`KeyError: ${JSON.stringify(key)}`)
    this.name = 'UsageKeyError'
    this.key = key
  }
}

export type UsageStoreIntent =
  | {
      kind: 'store'
      op: 'set'
      bucket: 'active' | 'last'
      devId: string
      value: unknown
    }
  | { kind: 'store'; op: 'drop_active_if_id'; devId: string; runId: unknown }

export type UsageIntent =
  | UsageStoreIntent
  | {
      kind: 'notice'
      level: 'warning'
      template: typeof ORPHAN_TEXT
      values: { name: string }
    }
  /** usage_finish(run, devId); devId '' means the job file must not be fetched. */
  | { kind: 'finish'; run: EndedRun; devId: string }
  | { kind: 'spawn'; task: 'job_fetch'; devId: string; runId: unknown }
  | { kind: 'spawn'; task: 'end'; devId: string; run: unknown }
  | { kind: 'spawn'; task: 'missed'; devId: string; info: unknown }
  /** A source KeyError raised after the preceding intents took effect. */
  | { kind: 'error'; error: UsageKeyError }

export const ORPHAN_TEXT =
  '{name} was removed during a print; its filament use could not be booked.'

function has(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

/** dict.get(key): a missing key reads as None. */
function get(obj: JobRecord, key: string): unknown {
  return has(obj, key) ? obj[key] : null
}

/** dict[key]: a missing key raises KeyError. */
function item(obj: JobRecord, key: string): unknown {
  if (!has(obj, key)) throw new UsageKeyError(key)
  return obj[key]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Python truthiness for JSON-like values. */
export function py_truthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false
  if (typeof value === 'number') return value !== 0 // NaN is truthy in Python
  if (typeof value === 'bigint') return value !== 0n
  if (typeof value === 'string') return value.length > 0
  if (Array.isArray(value)) return value.length > 0
  if (value instanceof Map || value instanceof Set) return value.size > 0
  if (typeof value === 'object') return Object.keys(value).length > 0
  return true
}

function pyFloatStr(n: number): string {
  if (Number.isNaN(n)) return 'nan'
  if (n === Infinity) return 'inf'
  if (n === -Infinity) return '-inf'
  if (Number.isInteger(n)) return BigInt(n).toString()
  const abs = Math.abs(n)
  if (abs < 1e-4 || abs >= 1e16) {
    const [mant, exp] = n.toExponential().split('e')
    const sign = exp!.startsWith('-') ? '-' : '+'
    const digits = exp!.replace(/^[+-]/, '').padStart(2, '0')
    return `${mant}e${sign}${digits}`
  }
  return String(n)
}

/** Python repr for JSON-like values nested in a list or dict. */
function pyRepr(value: unknown): string {
  if (value === null || value === undefined) return 'None'
  if (value === true) return 'True'
  if (value === false) return 'False'
  if (typeof value === 'number') return pyFloatStr(value)
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'string') {
    const quote = value.includes("'") && !value.includes('"') ? '"' : "'"
    const escaped = value
      .replace(/\\/g, '\\\\')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t')
    return quote + escaped.replaceAll(quote, `\\${quote}`) + quote
  }
  if (Array.isArray(value)) return `[${value.map(pyRepr).join(', ')}]`
  if (isPlainObject(value)) {
    return `{${Object.entries(value)
      .map(([k, v]) => `${pyRepr(k)}: ${pyRepr(v)}`)
      .join(', ')}}`
  }
  throw new TypeError('unsupported Python representation')
}

/** str(value or "") for JSON-like report values. JSON numbers are taken as ints when integral. */
function pyStrOrEmpty(value: unknown, key: string): string {
  if (!py_truthy(value)) return ''
  if (typeof value === 'string') return value
  if (value === true) return 'True'
  if (typeof value === 'number') return pyFloatStr(value)
  if (typeof value === 'bigint') return value.toString()
  if (Array.isArray(value) || isPlainObject(value)) return pyRepr(value)
  throw new TypeError(`job_ident: unsupported value for ${key}`)
}

export function job_ident(job: JobRecord): JobIdent {
  if (!isPlainObject(job)) throw new TypeError('job_ident: job must be a dict')
  const out = {} as JobIdent
  for (const k of JOB_KEYS) out[k] = pyStrOrEmpty(get(job, k), k)
  out.name = pyStrOrEmpty(get(job, 'subtask_name'), 'subtask_name')
  out.file = pyStrOrEmpty(get(job, 'gcode_file'), 'gcode_file')
  return out
}

/** Python == for JSON-like values (bool compares as int; dicts and lists compare deeply). */
function pyEq(a: unknown, b: unknown): boolean {
  const num = (v: unknown) => (typeof v === 'boolean' ? Number(v) : v)
  const x = num(a === undefined ? null : a)
  const y = num(b === undefined ? null : b)
  if (typeof x === 'number' && typeof y === 'number') return x === y
  if (typeof x === 'bigint' || typeof y === 'bigint') {
    if (
      (typeof x === 'bigint' || typeof x === 'number') &&
      (typeof y === 'bigint' || typeof y === 'number')
    ) {
      return x == y
    }
    return false
  }
  if (Array.isArray(x) || Array.isArray(y)) {
    if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length)
      return false
    return x.every((v, i) => pyEq(v, y[i]))
  }
  if (isPlainObject(x) || isPlainObject(y)) {
    if (!isPlainObject(x) || !isPlainObject(y)) return false
    const kx = Object.keys(x)
    if (kx.length !== Object.keys(y).length) return false
    return kx.every((k) => has(y, k) && pyEq(x[k], y[k]))
  }
  return x === y
}

/** Same print, judged by name and file plus whichever ids both sides know. */
export function same_job(
  a: JobRecord | null | undefined,
  b: JobRecord | null | undefined,
): boolean {
  if (!py_truthy(a) || !py_truthy(b)) return false
  if (!isPlainObject(a) || !isPlainObject(b))
    throw new TypeError('same_job: jobs must be dicts')
  const left = a as JobRecord
  const right = b as JobRecord
  if (
    !pyEq(get(left, 'name'), get(right, 'name')) ||
    !pyEq(get(left, 'file'), get(right, 'file'))
  )
    return false
  const unknown = (v: unknown) => pyEq(v, '') || pyEq(v, '0')
  const known = JOB_KEYS.filter(
    (k) => !unknown(get(left, k)) && !unknown(get(right, k)),
  )
  return known.every((k) => pyEq(item(left, k), item(right, k)))
}

/** Source _ended: a run closed with a result; a finished run always reads 100%. */
export function _ended(
  run: UsageRun,
  printer: string,
  result: string,
  pct: unknown,
  pid = '',
): EndedRun {
  return {
    ...run,
    printer,
    printer_id: pid,
    result,
    pct: result === 'finished' ? 100 : pct,
  }
}

export interface UsageOrphanInput {
  devId: string
  /** Printer name used in the notice and the finished run. */
  name: string
  /** True when the printer's prints are only noted in history, never booked. */
  record: boolean
  /** usage_load()["active"].get(devId), read by the caller under its usage lock. */
  activeRun: UsageRun | null | undefined
}

/**
 * Finish the saved run of a printer removed mid-print as "unknown": it is never booked by itself, it
 * waits in Recent bookings as Not booked for the user to book or dismiss. Emits a warning notice when
 * its filament use is unknown. Returns intents in source order; an empty list means there was no run.
 */
export function usage_orphan(input: UsageOrphanInput): UsageIntent[] {
  const run = input.activeRun
  if (!py_truthy(run)) return []
  if (!isPlainObject(run))
    throw new TypeError('usage_orphan: run must be a dict')
  const saved = run as UsageRun
  const intents: UsageIntent[] = []
  if (
    !input.record &&
    !(py_truthy(get(saved, 'file')) || py_truthy(get(saved, 'plan')))
  ) {
    intents.push({
      kind: 'notice',
      level: 'warning',
      template: ORPHAN_TEXT,
      values: { name: input.name },
    })
  }
  if (!has(saved, 'pct')) {
    intents.push({ kind: 'error', error: new UsageKeyError('pct') })
    return intents
  }
  const pct = saved.pct
  // No devId: the printer is gone, so its job file is not fetched.
  intents.push({
    kind: 'finish',
    run: {
      ..._ended(saved, input.name, 'unknown', pct, input.devId),
      record: input.record,
    },
    devId: '',
  })
  if (!has(saved, 'id')) {
    intents.push({ kind: 'error', error: new UsageKeyError('id') })
    return intents
  }
  intents.push({
    kind: 'store',
    op: 'drop_active_if_id',
    devId: input.devId,
    runId: saved.id,
  })
  return intents
}

export type UsageEventKind =
  'start' | 'save' | 'fetch' | 'last' | 'end' | 'missed'

/** Source usage_event: route a usage_track event. Unknown kinds produce no intents. */
export function usage_event(
  kind: string,
  devId: string,
  data: unknown,
): UsageIntent[] {
  const intents: UsageIntent[] = []
  if (kind === 'start' || kind === 'save') {
    intents.push({
      kind: 'store',
      op: 'set',
      bucket: 'active',
      devId,
      value: data,
    })
  }
  if (kind === 'start' || kind === 'fetch') {
    if (!isPlainObject(data) || !has(data, 'id')) {
      intents.push({ kind: 'error', error: new UsageKeyError('id') })
      return intents
    }
    intents.push({ kind: 'spawn', task: 'job_fetch', devId, runId: data.id })
  } else if (kind === 'last') {
    intents.push({
      kind: 'store',
      op: 'set',
      bucket: 'last',
      devId,
      value: data,
    })
  } else if (kind === 'end') {
    intents.push({ kind: 'spawn', task: 'end', devId, run: data })
  } else if (kind === 'missed') {
    intents.push({ kind: 'spawn', task: 'missed', devId, info: data })
  }
  return intents
}

/** Apply one store intent to a loaded usage store, returning a new store; the input is not mutated. */
export function apply_usage_store_intent(
  store: UsageStore,
  intent: UsageStoreIntent,
): UsageStore {
  if (intent.op === 'set') {
    return {
      ...store,
      [intent.bucket]: {
        ...store[intent.bucket],
        [intent.devId]: intent.value,
      },
    }
  }
  const current = has(store.active, intent.devId)
    ? store.active[intent.devId]
    : null
  const entry = (py_truthy(current) ? current : {}) as JobRecord
  if (!pyEq(get(entry, 'id'), intent.runId)) return store
  if (!has(store.active, intent.devId)) throw new UsageKeyError(intent.devId)
  const active = { ...store.active }
  delete active[intent.devId]
  return { ...store, active }
}
