// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

// Python's \s includes the four ASCII information separators but not the BOM.
const toolLine =
  /^T(\p{Decimal_Number}+)[\p{White_Space}\u001c-\u001f]*(?:;[^\n]*)?(?:\n)?(?![\s\S])/u
const decimal = /^\p{Decimal_Number}$/u

/** Count switches between recognized tool lines in sliced G-code. */
export function toolChanges(lines: readonly string[]): number {
  let current: string | undefined
  let count = 0
  for (const line of lines) {
    const match = toolLine.exec(line)
    const digits = match?.[1]
    if (digits === undefined) continue
    if (Array.from(digits).length > 4300)
      throw new RangeError(
        'tool number exceeds Python integer conversion limit',
      )
    let value = ''
    for (const character of digits) {
      let point = character.codePointAt(0) ?? 0
      let offset = 0
      while (point > 0 && decimal.test(String.fromCodePoint(point - 1))) {
        point--
        offset++
      }
      value += String(offset % 10)
    }
    value = value.replace(/^0+/, '') || '0'
    if (current !== undefined && value !== current) count++
    current = value
  }
  return count
}
