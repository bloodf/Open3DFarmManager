// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

const BEGIN = /^;\s*thumbnail(?:_PNG)? begin (\d+)x(\d+) (\d+)/
const END = /^;\s*thumbnail(?:_PNG)? end/
const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

/** Return the largest completed embedded preview as base64, or null. */
export function extractU1Thumbnail(lines: readonly string[]): string | null {
  let best: string | null = null
  let bestArea = 0n
  let current: string[] | null = null
  let area = 0n
  for (const line of lines.slice(0, 8000)) {
    const match = BEGIN.exec(line)
    if (match) {
      current = []
      area = BigInt(match[1]!) * BigInt(match[2]!)
    } else if (current !== null) {
      if (END.test(line)) {
        if (area > bestArea) {
          best = current.join('')
          bestArea = area
        }
        current = null
      } else {
        current.push(line.replace(/^[; ]+/, '').trim())
      }
    }
  }
  return best && !BASE64.test(best) ? null : best
}
