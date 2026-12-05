// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

import type { U1SlicerConfig } from './u1-slicer-tools'

// Python's whitespace includes these control characters and excludes the BOM.
const whitespace =
  '[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]'
const setting = new RegExp(
  `^;${whitespace}*([A-Za-z0-9_\\[\\]() ]+?)${whitespace}*=${whitespace}*(.*?)${whitespace}*$`,
)
const trimWhitespace = new RegExp(`^${whitespace}+|${whitespace}+$`, 'g')

/** Read the last 6000 lines first, then fill missing keys from the first 400. */
export function readU1GcodeSettings(lines: readonly string[]): U1SlicerConfig {
  const result: Record<string, string> = Object.create(null)
  const read = (line: string) => {
    const match = setting.exec(line)
    if (match && !Object.hasOwn(result, match[1]!))
      result[match[1]!] = match[2]!
  }
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6000); i--)
    read(lines[i]!)
  for (const line of lines.slice(0, 400)) read(line)
  return result
}

/** Split slicer metadata without interpreting unknown values or changing units. */
export function splitU1GcodeList(
  value: string | null | undefined,
  numeric = false,
): string[] {
  if (value == null) return []
  const stripped = value.replace(trimWhitespace, '').replace(/^"+|"+$/g, '')
  if (!stripped) return []
  const separator = numeric && !stripped.includes(';') ? ',' : ';'
  return stripped
    .split(separator)
    .map((item) => item.replace(trimWhitespace, '').replace(/^"+|"+$/g, ''))
}
