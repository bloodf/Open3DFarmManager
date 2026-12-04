// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

const MARK = '; u1control: version'
const MAX_LINES = 1_000_000
const MAX_CHARS = 64 * 1024 * 1024
const MAX_VERSION_CHARS = 128

export type SlicerTagResult =
  | { kind: 'tagged'; lines: string[] }
  | { kind: 'already-tagged'; lines: string[] }
  | {
      kind: 'refused'
      reason: 'invalid-input' | 'input-too-large' | 'invalid-version'
    }

/** Explicitly prepares lines for a file; it does not send or execute them. */
export function tagSlicer(lines: unknown, version: unknown): SlicerTagResult {
  if (
    typeof version !== 'string' ||
    version.length > MAX_VERSION_CHARS ||
    /[\r\n\x00-\x1f\x7f]/.test(version)
  )
    return { kind: 'refused', reason: 'invalid-version' }
  if (!Array.isArray(lines)) return { kind: 'refused', reason: 'invalid-input' }
  if (lines.length > MAX_LINES)
    return { kind: 'refused', reason: 'input-too-large' }

  let chars = 0
  let tagged = false
  for (let i = 0; i < lines.length; i++) {
    const line: unknown = lines[i]
    if (typeof line !== 'string')
      return { kind: 'refused', reason: 'invalid-input' }
    chars += line.length
    if (chars > MAX_CHARS) return { kind: 'refused', reason: 'input-too-large' }
    if (i < 50 && line.startsWith(MARK)) tagged = true
  }
  // Validation above establishes that every element is a string.
  const result: string[] = []
  if (!tagged) result.push(`${MARK} ${version}`)
  for (const line of lines) {
    if (typeof line === 'string') result.push(line)
  }
  return { kind: tagged ? 'already-tagged' : 'tagged', lines: result }
}
