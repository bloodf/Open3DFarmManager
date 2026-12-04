// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

/** This is a caller-requested in-memory file transform, never a printer command. */
export type ChamberWaitResult =
  | {
      readonly kind: 'refused'
      readonly reason: 'invalid-input' | 'input-too-large'
    }
  | {
      readonly kind: 'prepared'
      readonly outcome:
        'disabled' | 'already-present' | 'inserted' | 'no-bed-wait'
      readonly lines: readonly string[]
    }

const MAX_LINES = 1_000_000
const MAX_CHARACTERS = 16 * 1024 * 1024
const CHAMBER_WAIT = /^\s*WAIT_CHAMBER_TEMP(?![\p{L}\p{N}_])/iu
const BED_WAIT = /^\s*M190(?![\p{L}\p{N}_])/iu

/** Lines must be the caller's already split file; ordering and line contents are preserved. */
export function prepareU1ChamberWait(input: {
  readonly lines: readonly string[]
  readonly enabled: boolean
}): ChamberWaitResult {
  if (
    !input ||
    !Array.isArray(input.lines) ||
    typeof input.enabled !== 'boolean'
  ) {
    return { kind: 'refused', reason: 'invalid-input' }
  }
  if (input.lines.length > MAX_LINES) {
    return { kind: 'refused', reason: 'input-too-large' }
  }
  let characters = 0
  for (const line of input.lines) {
    if (typeof line !== 'string')
      return { kind: 'refused', reason: 'invalid-input' }
    characters += line.length
    if (characters > MAX_CHARACTERS)
      return { kind: 'refused', reason: 'input-too-large' }
  }
  const lines = [...input.lines]
  if (!input.enabled) return { kind: 'prepared', outcome: 'disabled', lines }
  if (lines.some((line) => CHAMBER_WAIT.test(line))) {
    return { kind: 'prepared', outcome: 'already-present', lines }
  }
  const index = lines.findIndex((line) => BED_WAIT.test(line))
  if (index < 0) return { kind: 'prepared', outcome: 'no-bed-wait', lines }
  lines.splice(
    index + 1,
    0,
    '; u1control: chamber wait',
    'WAIT_CHAMBER_TEMP TIMEOUT=180',
  )
  return { kind: 'prepared', outcome: 'inserted', lines }
}
