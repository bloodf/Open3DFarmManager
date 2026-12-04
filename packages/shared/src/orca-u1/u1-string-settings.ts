// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

import type { ExtendedResult } from './u1-extended-settings'

const maxCharacters = 1_000_000
const maxEntries = 20_000
export const U1_PIPELINE_NAME = 'U1 print setup'

function boundedStrings(values: readonly string[]): boolean {
  if (values.length > maxEntries) return false
  let length = 0
  for (const value of values) {
    if (typeof value !== 'string') return false
    length += value.length
    if (length > maxCharacters) return false
  }
  return true
}

/** Encode an ordered Orca string list using the source's quoting rules. */
export function serializeU1Strings(
  values: readonly string[],
): ExtendedResult<string> {
  if (!Array.isArray(values) || !boundedStrings(values))
    return {
      kind: 'refused',
      reason: 'string list exceeds limits or is invalid',
    }
  const encoded = values
    .map((value) => {
      if ((values.length === 1 && !value) || /[ ;\t\\"\r\n]/.test(value))
        return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\r', '\\r').replaceAll('\n', '\\n')}"`
      return value
    })
    .join(';')
  if (encoded.length > maxCharacters)
    return { kind: 'refused', reason: 'serialized value exceeds limit' }
  return { kind: 'ok', value: encoded }
}

/** Decode a string list or copy an already-decoded list. Missing values are empty. */
export function parseU1Strings(
  value: string | readonly string[] | null | undefined,
): ExtendedResult<string[]> {
  if (Array.isArray(value)) {
    if (!boundedStrings(value))
      return {
        kind: 'refused',
        reason: 'string list exceeds limits or is invalid',
      }
    return { kind: 'ok', value: [...value] }
  }
  if (value == null) return { kind: 'ok', value: [] }
  if (typeof value !== 'string')
    return { kind: 'refused', reason: 'invalid string list' }
  if (value.length > maxCharacters)
    return { kind: 'refused', reason: 'string value exceeds limit' }
  if (!value.trim()) return { kind: 'ok', value: [] }
  const entries: string[] = []
  let current = ''
  let quoted = false
  for (let i = 0; i < value.length; i++) {
    const char = value[i]!
    if (quoted && char === '\\') {
      if (++i >= value.length)
        return { kind: 'refused', reason: 'unterminated escape' }
      const escaped = value[i]!
      current += escaped === 'n' ? '\n' : escaped === 'r' ? '\r' : escaped
    } else if (char === '"') quoted = !quoted
    else if (char === ';' && !quoted) {
      entries.push(current)
      if (entries.length >= maxEntries)
        return { kind: 'refused', reason: 'too many entries' }
      current = ''
    } else current += char
  }
  if (quoted) return { kind: 'refused', reason: 'unterminated quote' }
  entries.push(current)
  return { kind: 'ok', value: entries }
}

/** Add only the explicitly requested pipeline name; null means it already exists. */
export function withU1Pipeline(
  value: string | readonly string[] | null | undefined,
  name: string = U1_PIPELINE_NAME,
): ExtendedResult<string | null> {
  const parsed = parseU1Strings(value)
  if (parsed.kind === 'refused') return parsed
  if (typeof name !== 'string' || name.length > maxCharacters)
    return {
      kind: 'refused',
      reason: 'pipeline name exceeds limit or is invalid',
    }
  if (parsed.value.includes(name)) return { kind: 'ok', value: null }
  return serializeU1Strings([
    ...parsed.value.filter((entry) => entry !== ''),
    name,
  ])
}
