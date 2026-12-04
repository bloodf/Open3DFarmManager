// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

/** Limits apply at the persisted-data boundary before converting values. */
const MAX_TEXT = 4096
const MAX_FIELDS = 128
const MAX_OTHERS = 128

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type ObjectValue = { [key: string]: Json }
export type U1UsageResult<T> =
  { kind: 'ok'; value: T } | { kind: 'refused'; reason: 'invalid' | 'limit' }

export interface U1UsageJob {
  id: string
  host: string
  path: string
  perHead: Record<string, number>
  bindings: Record<string, number> | null
  printerName: string
  spoolmanUrl: string
  report: boolean
  others: string[]
  created: number
  armed: boolean
  sawOther: boolean
  retryAt: number | null
  sending: Record<string, number>
  booking: boolean
  restored: true
  unknown: ObjectValue
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function boundedJson(
  value: unknown,
  budget = { left: 4096 },
  depth = 0,
): value is Json {
  if (--budget.left < 0 || depth > 8) return false
  if (value === null || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') return value.length <= MAX_TEXT
  if (Array.isArray(value))
    return (
      value.length <= MAX_FIELDS &&
      value.every((item) => boundedJson(item, budget, depth + 1))
    )
  if (!object(value)) return false
  let count = 0
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue
    if (
      ++count > MAX_FIELDS ||
      key.length > MAX_TEXT ||
      !boundedJson(value[key], budget, depth + 1)
    )
      return false
  }
  return true
}

/** Source path normalization, retaining directory components. */
export function u1JobKey(filename: string): U1UsageResult<string> {
  if (filename.length > MAX_TEXT) return { kind: 'refused', reason: 'limit' }
  const path = filename
    .replaceAll('\\', '/')
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase()
  return {
    kind: 'ok',
    value: path.startsWith('gcodes/') ? path.slice(7) : path,
  }
}

/** Normalize like Moonraker's normalize_host, falling back to the trimmed input on invalid addresses. */
export function u1PrinterIdent(host: string): U1UsageResult<string> {
  if (host.length > MAX_TEXT) return { kind: 'refused', reason: 'limit' }
  const fallback = host.trim()
  let text = fallback.replace(/^"+|"+$/g, '')
  if (!text.replace(/\/+$/, '')) return { kind: 'ok', value: fallback }
  if (!text.includes('://')) text = `http://${text}`
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/i.exec(text)
  if (!match) return { kind: 'ok', value: fallback }
  const scheme = match[1]?.toLowerCase()
  const authority = match[2]?.split('@').at(-1) ?? ''
  const path = match[3] ?? ''
  if (scheme !== 'http' && scheme !== 'https')
    return { kind: 'ok', value: fallback }
  try {
    const parsed = new URL(`${scheme}://${authority}`)
    if (!parsed.hostname || /\s/.test(authority))
      throw new Error('invalid host')
  } catch {
    return { kind: 'ok', value: fallback }
  }
  return {
    kind: 'ok',
    value: `${scheme}://${authority}${path.replace(/\/+$/, '')}`,
  }
}

function number(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  if (
    typeof value === 'string' &&
    !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())
  )
    return null
  const result = Number(value)
  return Number.isFinite(result) ? result : null
}

function heads(value: unknown, filter: boolean): Record<string, number> | null {
  if (value === null || value === undefined) return {}
  if (!object(value) || Object.keys(value).length > MAX_FIELDS) return null
  const result: Record<string, number> = {}
  for (const [key, item] of Object.entries(value)) {
    if (!/^\s*[+-]?\d+\s*$/.test(key)) return null
    const head = Number(key)
    if (!Number.isSafeInteger(head)) return null
    if (filter && (head < 0 || head >= 4)) continue
    const parsed = number(item)
    if (parsed === null || (!filter && !Number.isSafeInteger(parsed)))
      return null
    result[String(head)] = parsed
  }
  return result
}

function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0
  if (object(value)) return Object.keys(value).length > 0
  return Boolean(value)
}

const known = new Set([
  'id',
  'host',
  'path',
  'per_head',
  'bindings',
  'printer_name',
  'spoolman_url',
  'report',
  'others',
  'created',
  'armed',
  'saw_other',
  'retry_at',
  'sending',
  'booking',
])

/** Decode a persisted job without treating in-flight usage as permission to retry. */
export function u1UsageJobFromDict(input: unknown): U1UsageResult<U1UsageJob> {
  if (!object(input)) return { kind: 'refused', reason: 'invalid' }
  if ('api_key' in input) return { kind: 'refused', reason: 'invalid' }
  if (!boundedJson(input)) return { kind: 'refused', reason: 'limit' }
  if (
    typeof input.id !== 'string' ||
    !input.id ||
    typeof input.host !== 'string' ||
    typeof input.path !== 'string'
  )
    return { kind: 'refused', reason: 'invalid' }
  const path = u1JobKey(input.path)
  const perHead = heads(input.per_head, true)
  const bindings = object(input.bindings) ? heads(input.bindings, false) : null
  const sending = heads(input.sending, true)
  const created = number(input.created)
  const retryAt = input.retry_at == null ? null : number(input.retry_at)
  if (
    path.kind === 'refused' ||
    !perHead ||
    !sending ||
    created === null ||
    (input.retry_at != null && retryAt === null) ||
    (object(input.bindings) && !bindings) ||
    !('per_head' in input)
  )
    return { kind: 'refused', reason: 'invalid' }
  if (Array.isArray(input.others) && input.others.length > MAX_OTHERS)
    return { kind: 'refused', reason: 'limit' }
  const unknown: ObjectValue = Object.fromEntries(
    Object.entries(input).filter(
      (entry): entry is [string, Json] =>
        !known.has(entry[0]) && boundedJson(entry[1]),
    ),
  )
  return {
    kind: 'ok',
    value: {
      id: input.id,
      host: input.host,
      path: path.value,
      perHead,
      bindings,
      printerName:
        typeof input.printer_name === 'string' ? input.printer_name : '',
      spoolmanUrl:
        typeof input.spoolman_url === 'string' ? input.spoolman_url : '',
      report: input.report === undefined ? true : truthy(input.report),
      others: Array.isArray(input.others)
        ? input.others.filter(
            (item): item is string => typeof item === 'string',
          )
        : [],
      created,
      armed: truthy(input.armed),
      sawOther: truthy(input.saw_other),
      retryAt,
      sending,
      booking: truthy(input.booking),
      restored: true,
      unknown,
    },
  }
}

export function u1UsageJobKey(
  job: U1UsageJob,
): U1UsageResult<readonly [string, string]> {
  if (job.host.length > MAX_TEXT || job.path.length > MAX_TEXT)
    return { kind: 'refused', reason: 'limit' }
  return { kind: 'ok', value: [job.host, job.path] }
}

/** Encode only data; restored and unknown credentials never acquire command authority. */
export function u1UsageJobToDict(job: U1UsageJob): U1UsageResult<ObjectValue> {
  if (!boundedJson(job)) return { kind: 'refused', reason: 'limit' }
  if (Object.hasOwn(job.unknown, 'api_key'))
    return { kind: 'refused', reason: 'invalid' }
  return {
    kind: 'ok',
    value: {
      ...job.unknown,
      id: job.id,
      host: job.host,
      path: job.path,
      per_head: { ...job.perHead },
      bindings:
        job.bindings === null || Object.keys(job.bindings).length === 0
          ? null
          : { ...job.bindings },
      printer_name: job.printerName,
      spoolman_url: job.spoolmanUrl,
      report: job.report,
      others: [...job.others],
      created: job.created,
      armed: job.armed,
      saw_other: job.sawOther,
      retry_at: job.retryAt,
      sending: { ...job.sending },
      booking: job.booking,
    },
  }
}
