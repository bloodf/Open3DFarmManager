// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc

export type SmallJsonValue =
  | null
  | boolean
  | string
  | number
  | SmallJsonValue[]
  | { [key: string]: SmallJsonValue }
export type SmallJsonObservation =
  | { kind: 'missing' | 'unreadable' | 'truncated' }
  | { kind: 'bytes'; bytes: Uint8Array }
export type SmallJsonResult =
  | { kind: 'ok'; snapshot: { [key: string]: SmallJsonValue } }
  | {
      kind: 'refused'
      reason:
        | 'missing'
        | 'unreadable'
        | 'truncated'
        | 'too-large'
        | 'invalid-encoding'
        | 'invalid-json'
        | 'unsupported-shape'
        | 'unsupported-value'
    }

const byteLimit = 5 * 1024 * 1024

function isJsonObject(
  value: unknown,
): value is { [key: string]: SmallJsonValue } {
  if (value === null || Array.isArray(value) || typeof value !== 'object')
    return false
  const pending: unknown[] = [value]
  while (pending.length > 0) {
    const item = pending.pop()
    if (item === null || typeof item === 'string' || typeof item === 'boolean')
      continue
    if (typeof item === 'number' && Number.isFinite(item)) continue
    if (typeof item !== 'object' || item === undefined) return false
    for (const child of Object.values(item)) pending.push(child)
  }
  return true
}

/** Decode a complete observed file; callers supply I/O outcomes and truncation. */
export function readSmallJsonSnapshot(
  observation: SmallJsonObservation,
): SmallJsonResult {
  if (observation.kind !== 'bytes')
    return { kind: 'refused', reason: observation.kind }
  if (observation.bytes.byteLength > byteLimit)
    return { kind: 'refused', reason: 'too-large' }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      observation.bytes,
    )
  } catch {
    return { kind: 'refused', reason: 'invalid-encoding' }
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { kind: 'refused', reason: 'invalid-json' }
  }
  if (value === null || Array.isArray(value) || typeof value !== 'object')
    return { kind: 'refused', reason: 'unsupported-shape' }
  // JavaScript reorders integer-index keys and cannot represent all Python numbers.
  // Examine every token, including values overwritten by duplicate keys.
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '"') {
      const start = i++
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') i++
        i++
      }
      let next = i + 1
      while (/\s/u.test(text[next] ?? '') && next < text.length) next++
      if (text[next] === ':') {
        const key: unknown = JSON.parse(text.slice(start, i + 1))
        if (
          typeof key === 'string' &&
          /^(0|[1-9]\d*)$/u.test(key) &&
          Number(key) < 4294967295
        )
          return { kind: 'refused', reason: 'unsupported-value' }
      }
    } else if (
      char === '-' ||
      (char !== undefined && char >= '0' && char <= '9')
    ) {
      const start = i
      while (i + 1 < text.length && /[0-9eE+.-]/u.test(text[i + 1] ?? '')) i++
      const token = text.slice(start, i + 1)
      if (
        /[.eE]/u.test(token) ||
        !Number.isSafeInteger(Number(token)) ||
        token === '-0'
      )
        return { kind: 'refused', reason: 'unsupported-value' }
    }
  }
  // Validate at the boundary rather than asserting the type of external data.
  if (!isJsonObject(value))
    return { kind: 'refused', reason: 'unsupported-value' }
  return { kind: 'ok', snapshot: value }
}
