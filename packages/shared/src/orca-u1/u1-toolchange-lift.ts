// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

const MAX_LINES = 250_000
const MAX_LINE_CHARACTERS = 4096
const MAX_CHARACTERS = 16 * 1024 * 1024
const MARKER = '; u1control: absolute tool-change lift (Snapmaker Orca #958)'
const SEQUENCE = /^;\s*print_sequence\s*=?\s*(.*?)\s*$/
const HEIGHT = /^;\s*max_print_height\s*=?\s*([\d.]+)/
const CHANGE = /^;\s*Change Tool\d+\s*->/
const TOOL = /^\s*T\d+\s*(;.*)?$/
const LIFT = /^G1 Z([\d.]+) F600\s*$/

export type ToolchangeLiftResult =
  | {
      readonly kind: 'prepared'
      readonly lines: readonly string[]
      readonly changes: number
    }
  | {
      readonly kind: 'refused'
      readonly reason:
        'input-limit' | 'invalid-input' | 'invalid-number' | 'missing-height'
    }

/** Prepare caller-supplied G-code lines. This function does not read, write, or send files. */
export function prepareByObjectToolchangeLift(
  lines: readonly string[],
  config?: { readonly print_sequence?: string | null },
): ToolchangeLiftResult {
  if (!Array.isArray(lines) || (config != null && typeof config !== 'object'))
    return { kind: 'refused', reason: 'invalid-input' }
  if (lines.length > MAX_LINES)
    return { kind: 'refused', reason: 'input-limit' }
  let characters = 0
  for (const line of lines) {
    if (typeof line !== 'string' || /[\r\n]/.test(line))
      return { kind: 'refused', reason: 'invalid-input' }
    if (line.length > MAX_LINE_CHARACTERS)
      return { kind: 'refused', reason: 'input-limit' }
    characters += line.length
    if (characters > MAX_CHARACTERS)
      return { kind: 'refused', reason: 'input-limit' }
  }
  if (
    config?.print_sequence != null &&
    typeof config.print_sequence !== 'string'
  )
    return { kind: 'refused', reason: 'invalid-input' }
  if (
    config?.print_sequence != null &&
    !['by object', 'by_object'].includes(config.print_sequence)
  )
    return { kind: 'prepared', lines: [...lines], changes: 0 }

  let byObject = false
  let height: number | undefined
  for (const line of lines) {
    const sequence = SEQUENCE.exec(line)
    if (sequence)
      byObject = sequence[1] === 'by object' || sequence[1] === 'by_object'
    const match = HEIGHT.exec(line)
    if (match) {
      const value = Number(match[1])
      if (!Number.isFinite(value))
        return { kind: 'refused', reason: 'invalid-number' }
      height = value
    }
  }
  if (!byObject) return { kind: 'prepared', lines: [...lines], changes: 0 }

  const output: string[] = []
  let inBlock = false
  let changes = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const trimmed = line.trim()
    if (CHANGE.test(line)) inBlock = true
    else if (
      TOOL.test(line) ||
      (trimmed && !trimmed.startsWith(';') && trimmed !== 'G91')
    )
      inBlock = false
    const liftLine = lines[i + 1]
    const after = lines[i + 2]
    const lift = liftLine === undefined ? null : LIFT.exec(liftLine.trim())
    if (inBlock && trimmed === 'G91' && after?.trim() === 'G90' && lift) {
      let z = Number(lift[1])
      if (!Number.isFinite(z))
        return { kind: 'refused', reason: 'invalid-number' }
      if (z <= 1.5) {
        if (!height) return { kind: 'refused', reason: 'missing-height' }
        z = height
      }
      output.push(MARKER, 'G90', `G1 Z${formatPythonG(z)} F600`)
      changes++
      i += 2
      inBlock = false
      continue
    }
    if (inBlock && trimmed === 'G91') inBlock = false
    output.push(line)
  }
  return { kind: 'prepared', lines: output, changes }
}

// Python's %g defaults to six significant digits and switches notation at -4 and 6.
function formatPythonG(value: number): string {
  if (value === 0) return '0'
  const rounded = Number(value.toPrecision(6))
  const exponent = Math.floor(Math.log10(Math.abs(rounded)))
  if (exponent < -4 || exponent >= 6) {
    const [mantissa = '', power = '0'] = rounded.toExponential(5).split('e')
    const trimmed = mantissa.replace(/\.?0+$/, '')
    const numericPower = Number(power)
    return `${trimmed}e${numericPower < 0 ? '-' : '+'}${String(Math.abs(numericPower)).padStart(2, '0')}`
  }
  return rounded
    .toFixed(Math.max(0, 5 - exponent))
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '')
}
