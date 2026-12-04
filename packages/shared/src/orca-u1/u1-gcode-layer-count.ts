// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

/** The caller supplies a complete file, split into lines, without altering its separators. */
export type U1LayerCountResult =
  | {
      readonly kind: 'updated'
      readonly lines: readonly string[]
      readonly totalLayers: number
    }
  | {
      readonly kind: 'unchanged'
      readonly lines: readonly string[]
      readonly reason:
        'by-object' | 'no-layers' | 'no-target' | 'already-correct'
    }
  | {
      readonly kind: 'refused'
      readonly reason: 'input-too-large' | 'invalid-max-print-height'
    }

const MAX_LINES = 2_000_000
const MAX_LINE_LENGTH = 64 * 1024
const MAX_TOTAL_LENGTH = 128 * 1024 * 1024
const layer = /^\s*;\s*(?:CHANGE_LAYER|LAYER_CHANGE)\s*$/
const sequence = /^;\s*print_sequence\s*=?\s*(.*?)\s*$/
const height = /^;\s*max_print_height\s*=?\s*([\d.]+)/
const target = /^(\s*SET_PRINT_STATS_INFO\b[^;]*\bTOTAL_LAYER=)(\d+)/i

/** Correct the slicer's TOTAL_LAYER field. This function neither authorizes nor sends G-code. */
export function realTotalLayers(
  lines: readonly string[],
  config?: Readonly<{ print_sequence?: string | null }>,
): U1LayerCountResult {
  if (lines.length > MAX_LINES)
    return { kind: 'refused', reason: 'input-too-large' }
  let length = 0
  for (const line of lines) {
    length += line.length
    if (line.length > MAX_LINE_LENGTH || length > MAX_TOTAL_LENGTH)
      return { kind: 'refused', reason: 'input-too-large' }
  }

  let byObject = false
  const configuredSequence = config?.print_sequence
  if (
    configuredSequence == null ||
    configuredSequence === 'by object' ||
    configuredSequence === 'by_object'
  ) {
    for (const line of lines) {
      const match = sequence.exec(line)
      if (match) byObject = match[1] === 'by object' || match[1] === 'by_object'
      const heightMatch = height.exec(line)
      if (heightMatch && Number.isNaN(Number(heightMatch[1])))
        return { kind: 'refused', reason: 'invalid-max-print-height' }
    }
  }
  if (byObject) return { kind: 'unchanged', lines, reason: 'by-object' }

  let count = 0
  for (const line of lines)
    if (!line.startsWith('G') && layer.test(line)) count++
  if (count === 0) return { kind: 'unchanged', lines, reason: 'no-layers' }
  let changed = false
  let found = false
  const output = lines.map((line) => {
    if (!line.includes('=')) return line
    return line.replace(target, (_match, prefix: string, previous: string) => {
      found = true
      if (previous !== String(count)) changed = true
      return prefix + String(count)
    })
  })
  return changed
    ? { kind: 'updated', lines: output, totalLayers: count }
    : {
        kind: 'unchanged',
        lines,
        reason: found ? 'already-correct' : 'no-target',
      }
}
