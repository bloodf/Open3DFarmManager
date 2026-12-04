// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

const MARK = '; kobracontrol_setup = '
const TAIL_BYTES = 64 * 1024
const MAX_DEPTH = 32
const MAX_VALUES = 4096

type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
export type KobraEmbeddedSetup = { [key: string]: JsonValue }
export type KobraEmbeddedReadResult =
  | { kind: 'found'; setup: KobraEmbeddedSetup }
  | { kind: 'absent' }
  | { kind: 'malformed' }
  | { kind: 'refused'; reason: 'input-too-large' | 'unsupported-value' }
export type KobraEmbeddedWriteResult =
  | { kind: 'serialized'; line: string }
  | { kind: 'refused'; reason: 'input-too-large' | 'unsupported-value' }

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// This bounded subset covers JSON setup choices without losing numeric precision.
function validate(
  value: unknown,
  depth: number,
  count: { value: number },
): value is JsonValue {
  if (++count.value > MAX_VALUES || depth > MAX_DEPTH) return false
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return true
  if (typeof value === 'number')
    return Number.isSafeInteger(value) && !Object.is(value, -0)
  if (Array.isArray(value))
    return value.every((item) => validate(item, depth + 1, count))
  if (!isObject(value) || Object.getPrototypeOf(value) !== Object.prototype)
    return false
  return Object.values(value).every((item) => validate(item, depth + 1, count))
}

function quote(value: string): string {
  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

function compareCodePoints(a: string, b: string): number {
  const left = Array.from(a, (character) => character.codePointAt(0) ?? 0)
  const right = Array.from(b, (character) => character.codePointAt(0) ?? 0)
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) return left[i]! - right[i]!
  }
  return left.length - right.length
}

function encode(value: JsonValue): string {
  if (typeof value === 'string') return quote(value)
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(encode).join(',')}]`
  return `{${Object.keys(value)
    .sort(compareCodePoints)
    .map((key) => `${quote(key)}:${encode(value[key]!)}`)
    .join(',')}}`
}

/** Serializes a choice as data. It never appends to a file or applies a choice. */
export function serializeKobraEmbeddedSetup(
  value: unknown,
): KobraEmbeddedWriteResult {
  if (!isObject(value) || !validate(value, 0, { value: 0 }))
    return { kind: 'refused', reason: 'unsupported-value' }
  const line = MARK + encode(value) + '\n'
  if (new TextEncoder().encode(line).length > TAIL_BYTES)
    return { kind: 'refused', reason: 'input-too-large' }
  return { kind: 'serialized', line }
}

/** Reads an explicit snapshot of the last at most 64 KiB of a file. No I/O occurs. */
export function readKobraEmbeddedSetup(
  tail: Uint8Array,
): KobraEmbeddedReadResult {
  if (tail.byteLength > TAIL_BYTES)
    return { kind: 'refused', reason: 'input-too-large' }
  const text = new TextDecoder('utf-8').decode(tail)
  const at = text.lastIndexOf(MARK)
  if (at < 0) return { kind: 'absent' }
  const payload = text.slice(at + MARK.length).split('\n', 1)[0] ?? ''
  let value: unknown
  try {
    value = JSON.parse(payload)
  } catch {
    return { kind: 'malformed' }
  }
  if (!isObject(value)) return { kind: 'malformed' }
  if (!validate(value, 0, { value: 0 }))
    return { kind: 'refused', reason: 'unsupported-value' }
  return { kind: 'found', setup: value }
}
