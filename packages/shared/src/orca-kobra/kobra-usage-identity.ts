// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { printerIdent as normalizePrinterIdent } from './kobra-usage-ack'
import { normalizeJobPath } from '../orca-u1/u1-usage-ack'

export function jobKey(filename: unknown): string {
  return normalizeJobPath(truthy(filename) ? pyString(filename) : '')
}
export function printerIdent(host: unknown): string {
  return normalizePrinterIdent(truthy(host) ? pyString(host) : '')
}

export type UsageJob = {
  id: string
  host: string
  path: string
  per_slot: Record<string, number>
  bindings: Record<string, number> | null
  printer_name: string
  others: string[]
  spoolman_url: string
  report: boolean
  created: number
  armed: boolean
  saw_other: boolean
  retry_at: number | null
  sending: Record<string, number>
  booking: boolean
  restored: boolean
}

type RecordValue = Record<string, unknown>
const truthy = (v: unknown): boolean =>
  !(
    v == null ||
    v === false ||
    v === 0 ||
    v === '' ||
    (Array.isArray(v) && v.length === 0) ||
    (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0)
  )
function pyString(v: unknown): string {
  if (v === null) return 'None'
  if (v === true) return 'True'
  if (v === false) return 'False'
  if (Array.isArray(v)) return `[${v.map(pyRepr).join(', ')}]`
  if (typeof v === 'object' && v !== null)
    return `{${Object.entries(v)
      .map(([k, value]) => `${pyRepr(k)}: ${pyRepr(value)}`)
      .join(', ')}}`
  return String(v)
}
function pyRepr(v: unknown): string {
  if (typeof v !== 'string') return pyString(v)
  const quote = v.includes("'") && !v.includes('"') ? '"' : "'"
  return (
    quote +
    v
      .replaceAll('\\', '\\\\')
      .replaceAll(quote, `\\${quote}`)
      .replaceAll('\n', '\\n')
      .replaceAll('\r', '\\r')
      .replaceAll('\t', '\\t') +
    quote
  )
}
function integer(v: unknown): number {
  if (typeof v === 'boolean') return Number(v)
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v)
  if (typeof v === 'string' && /^[+-]?\d(?:_?\d)*$/.test(v.trim()))
    return Number(v.trim().replaceAll('_', ''))
  throw new TypeError('invalid integer')
}
function float(v: unknown): number {
  if (typeof v === 'boolean') return Number(v)
  if (typeof v === 'number') return v
  if (
    typeof v === 'string' &&
    v.trim() &&
    /^[+-]?(?:(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:e[+-]?\d(?:_?\d)*)?|inf(?:inity)?|nan)$/i.test(
      v.trim(),
    )
  ) {
    const s = v.trim().replaceAll('_', '').toLowerCase()
    if (s.includes('nan')) return NaN
    if (s.includes('inf')) return s.startsWith('-') ? -Infinity : Infinity
    return Number(s)
  }
  throw new TypeError('invalid float')
}
function mapping(v: unknown): RecordValue {
  if (typeof v !== 'object' || v === null || Array.isArray(v))
    throw new TypeError('expected mapping')
  return v as RecordValue
}
function slots(v: unknown): Record<string, number> {
  const result: Record<string, number> = {}
  for (const [k, value] of Object.entries(truthy(v) ? mapping(v) : {})) {
    const n = integer(k)
    if (n >= 0 && n < 32) result[n] = float(value)
  }
  return result
}
function required(d: RecordValue, key: string): unknown {
  if (!Object.hasOwn(d, key)) throw new TypeError(`missing ${key}`)
  return d[key]
}
/** Restore a source ledger job without performing any I/O. */
export function fromDict(input: unknown, newId?: () => string): UsageJob {
  const d = mapping(input)
  const rawBindings = d.bindings
  let bindings: Record<string, number> | null = null
  if (
    rawBindings !== null &&
    typeof rawBindings === 'object' &&
    !Array.isArray(rawBindings)
  ) {
    bindings = {}
    for (const [k, v] of Object.entries(rawBindings))
      bindings[integer(k)] = integer(v)
    if (!Object.keys(bindings).length) bindings = null
  }
  const others = truthy(d.others) ? d.others : []
  if (
    !Array.isArray(others) &&
    typeof others !== 'string' &&
    (typeof others !== 'object' || others === null)
  )
    throw new TypeError('invalid others')
  const otherValues =
    Array.isArray(others) || typeof others === 'string'
      ? others
      : Object.keys(others as RecordValue)
  const id = pyString(required(d, 'id'))
  if (!id && !newId) throw new TypeError('empty id requires an id factory')
  return {
    id: id || newId!(),
    host: pyString(required(d, 'host')),
    path: jobKey(pyString(required(d, 'path'))),
    per_slot: slots(required(d, 'per_slot')),
    bindings,
    printer_name: truthy(d.printer_name) ? pyString(d.printer_name) : '',
    others: Array.from(otherValues, pyString),
    spoolman_url: truthy(d.spoolman_url) ? pyString(d.spoolman_url) : '',
    report: Object.hasOwn(d, 'report') ? truthy(d.report) : true,
    created: float(required(d, 'created')),
    armed: truthy(d.armed),
    saw_other: truthy(d.saw_other),
    retry_at: d.retry_at == null ? null : float(d.retry_at),
    sending: slots(d.sending),
    booking: truthy(d.booking),
    restored: true,
  }
}
/** The upstream key uses the stored host, not a normalized host. */
export function key(job: UsageJob): readonly [string, string] {
  return [job.host, job.path]
}
export function toDict(job: UsageJob): Omit<UsageJob, 'restored'> {
  const { restored: _restored, ...data } = job
  return {
    ...data,
    per_slot: { ...data.per_slot },
    bindings: data.bindings === null ? null : { ...data.bindings },
    others: [...data.others],
    sending: { ...data.sending },
  }
}
