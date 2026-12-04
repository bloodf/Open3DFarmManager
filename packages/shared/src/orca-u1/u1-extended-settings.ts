// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

/** Read-only projection of the U1 extended firmware's JSON API. */
export type ExtendedInput = {
  name: string
  label: string
  placeholder: string
  regex: string
}
export type ExtendedOption = {
  value: string
  label: string
  confirm: string
  hidden: boolean
  inputs: ExtendedInput[]
}
export type ExtendedSetting = {
  id: string
  label: string
  description: string
  help_url: string
  current: string
  hidden: boolean
  print_safe: boolean
  options: ExtendedOption[]
}
export type ExtendedGroup = {
  id: string
  label: string
  items: ExtendedSetting[]
}
export type ExtendedResult<T> =
  { kind: 'ok'; value: T } | { kind: 'refused'; reason: string }
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

const printSafe = new Set([
  'web-frontend',
  'firmware-config',
  'remote-screen',
  'ssh',
  'camera-usb',
  'camera-usb-resolution',
  'camera-rtsp',
  'vpn',
  'cloud',
  'object_processing',
  'spoolman_tag_store',
  'klipper-metrics',
])
const settingId = /^[a-z0-9_-]{1,64}$/
const optionValue = /^[A-Za-z0-9_.:-]{1,64}$/
const inputName = /^[A-Z][A-Z0-9_]{0,63}$/
const maxBody = 1_000_000
const maxNodes = 20_000
const maxDepth = 32

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
function pythonString(
  value: unknown,
  orders?: WeakMap<object, string[]>,
): string {
  if (value === true) return 'True'
  if (value === false) return 'False'
  if (value === null) return 'None'
  if (typeof value === 'string' || typeof value === 'number')
    return String(value)
  if (Array.isArray(value))
    return `[${value.map((item) => pythonRepr(item, orders)).join(', ')}]`
  if (record(value))
    return `{${entries(value, orders)
      .map(([k, v]) => `${pythonRepr(k, orders)}: ${pythonRepr(v, orders)}`)
      .join(', ')}}`
  throw new Error('current')
}

function pythonRepr(
  value: unknown,
  orders?: WeakMap<object, string[]>,
): string {
  if (typeof value !== 'string') return pythonString(value, orders)
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'"
  return (
    quote +
    value
      .replaceAll('\\', '\\\\')
      .replaceAll(quote, `\\${quote}`)
      .replaceAll('\n', '\\n')
      .replaceAll('\r', '\\r')
      .replaceAll('\t', '\\t') +
    quote
  )
}
function pythonTruthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0
  if (record(value)) return Object.keys(value).length > 0
  return Boolean(value)
}

/** Limit traversal and text before producing a normalized copy. JSON inputs only. */
function bounded(value: unknown): boolean {
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }]
  let nodes = 0
  let chars = 0
  const seen = new Set<object>()
  while (pending.length) {
    const item = pending.pop()
    if (!item || ++nodes > maxNodes || item.depth > maxDepth) return false
    const v = item.value
    if (typeof v === 'string') chars += v.length
    else if (v === null || typeof v === 'boolean') continue
    else if (typeof v === 'number') {
      if (!Number.isFinite(v)) return false
    } else if (typeof v === 'object') {
      if (Array.isArray(v) && v.length > maxNodes - nodes) return false
      if (seen.has(v)) return false
      seen.add(v)
      for (const key in v) {
        if (!Object.hasOwn(v, key)) continue
        if (pending.length + nodes >= maxNodes) return false
        chars += key.length
        if (chars > maxBody) return false
        pending.push({ value: Reflect.get(v, key), depth: item.depth + 1 })
      }
    } else return false
    if (chars > maxBody) return false
  }
  return true
}

function entries(
  value: Record<string, unknown>,
  orders?: WeakMap<object, string[]>,
): [string, unknown][] {
  const keys = orders?.get(value)
  return keys ? keys.map((key) => [key, value[key]]) : Object.entries(value)
}

export function normalizeU1ExtendedSettings(
  data: unknown,
): ExtendedResult<ExtendedGroup[]> {
  return normalize(data)
}

function normalize(
  data: unknown,
  orders?: WeakMap<object, string[]>,
): ExtendedResult<ExtendedGroup[]> {
  if (!bounded(data))
    return { kind: 'refused', reason: 'input exceeds limits or is not JSON' }
  try {
    if (!record(data)) throw new Error('top level')
    const groups = entries(data, orders).map(([id, group]): ExtendedGroup => {
      if (!record(group) || !Array.isArray(group.items))
        throw new Error(`group '${id}'`)
      return {
        id,
        label: text(group.label) || id,
        items: group.items.map((raw): ExtendedSetting => {
          if (
            !record(raw) ||
            !settingId.test(text(raw.id)) ||
            !record(raw.options)
          )
            throw new Error('setting')
          const id = text(raw.id)
          return {
            id,
            label: text(raw.label) || id,
            description: text(raw.description),
            help_url: text(raw.help_url),
            current:
              raw.current == null ? '' : pythonString(raw.current, orders),
            hidden: raw.hidden === true,
            print_safe: printSafe.has(id),
            options: entries(raw.options, orders).map(
              ([value, option]): ExtendedOption => {
                if (!optionValue.test(value) || !record(option))
                  throw new Error(`option '${value}'`)
                const rawInputs = option.inputs == null ? [] : option.inputs
                if (!Array.isArray(rawInputs)) throw new Error('inputs')
                const inputs = rawInputs.map((input): ExtendedInput => {
                  if (!record(input) || !inputName.test(text(input.name)))
                    throw new Error('input')
                  const name = text(input.name)
                  return {
                    name,
                    label: text(input.label) || name,
                    placeholder: text(input.placeholder),
                    regex: text(input.regex),
                  }
                })
                const confirm =
                  typeof option.confirm === 'string'
                    ? option.confirm
                    : pythonTruthy(option.confirm)
                      ? 'Apply this change?'
                      : ''
                return {
                  value,
                  label: text(option.label) || value,
                  confirm,
                  hidden: option.hidden === true,
                  inputs,
                }
              },
            ),
          }
        }),
      }
    })
    return { kind: 'ok', value: groups }
  } catch (error) {
    return {
      kind: 'refused',
      reason: `Firmware Config sent settings u1control can't read (${error instanceof Error ? error.message : 'invalid'})`,
    }
  }
}

export type ExtendedResponse =
  | { kind: 'http'; status: number; contentType: string; body: string }
  | { kind: 'network-error' }
export type ExtendedStatus = {
  status: Record<string, JsonValue> | null
  conclusive: boolean
}

/** Classify a previously observed response; performs no network request or retry. */
export function observeU1ExtendedStatus(
  response: ExtendedResponse,
): ExtendedStatus {
  if (response.kind === 'network-error')
    return { status: null, conclusive: false }
  if (response.status >= 400)
    return { status: null, conclusive: response.status < 500 }
  if (!response.contentType.includes('json'))
    return { status: null, conclusive: true }
  if (response.body.length > maxBody) return { status: null, conclusive: false }
  try {
    const parsed: unknown = JSON.parse(response.body)
    if (!record(parsed) || !bounded(parsed))
      return { status: null, conclusive: false }
    // JSON.parse and bounded establish the recursive JSON shape.
    return { status: parsed as Record<string, JsonValue>, conclusive: true }
  } catch {
    return { status: null, conclusive: false }
  }
}

/** Decode an observed settings response without granting a firmware command. */
export function observeU1ExtendedSettings(
  response: ExtendedResponse,
): ExtendedResult<ExtendedGroup[]> {
  if (
    response.kind !== 'http' ||
    response.status >= 400 ||
    !response.contentType.includes('json')
  )
    return { kind: 'refused', reason: 'Firmware Config API not available' }
  if (response.body.length > maxBody)
    return { kind: 'refused', reason: 'input exceeds limits or is not JSON' }
  try {
    const { value, orders } = parseOrderedJson(response.body)
    return normalize(value, orders)
  } catch {
    return { kind: 'refused', reason: 'invalid JSON' }
  }
}

/** Parse JSON in source order, including integer-looking object keys. */
function parseOrderedJson(body: string): {
  value: unknown
  orders: WeakMap<object, string[]>
} {
  let at = 0
  let nodes = 0
  const literal =
    /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/y
  const orders = new WeakMap<object, string[]>()
  const whitespace = () => {
    while (at < body.length && /[\x20\t\r\n]/.test(body[at] ?? '')) at++
  }
  const string = (): string => {
    const start = at++
    while (at < body.length) {
      const char = body[at++]
      if (char === '\\') {
        at++
        continue
      }
      if (char === '"') return JSON.parse(body.slice(start, at))
    }
    throw new Error('unterminated string')
  }
  const parse = (depth: number): unknown => {
    if (++nodes > maxNodes || depth > maxDepth) throw new Error('limit')
    whitespace()
    const char = body[at]
    if (char === '"') return string()
    if (char === '{') {
      at++
      const object: Record<string, unknown> = Object.create(null)
      const keys: string[] = []
      orders.set(object, keys)
      whitespace()
      if (body[at] === '}') {
        at++
        return object
      }
      while (true) {
        whitespace()
        if (body[at] !== '"') throw new Error('key')
        const key = string()
        whitespace()
        if (body[at++] !== ':') throw new Error('colon')
        const value = parse(depth + 1)
        if (!Object.hasOwn(object, key)) keys.push(key)
        object[key] = value
        whitespace()
        const separator = body[at++]
        if (separator === '}') return object
        if (separator !== ',') throw new Error('separator')
      }
    }
    if (char === '[') {
      at++
      const array: unknown[] = []
      whitespace()
      if (body[at] === ']') {
        at++
        return array
      }
      while (true) {
        array.push(parse(depth + 1))
        whitespace()
        const separator = body[at++]
        if (separator === ']') return array
        if (separator !== ',') throw new Error('separator')
      }
    }
    literal.lastIndex = at
    const match = literal.exec(body)
    if (!match) throw new Error('value')
    at += match[0].length
    return JSON.parse(match[0])
  }
  const value = parse(0)
  whitespace()
  if (at !== body.length) throw new Error('trailing data')
  return { value, orders }
}
