// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

export interface U1ColourHead {
  readonly loaded: boolean
  readonly colour: string | null
}

export interface U1ColourMapping {
  readonly filamentIndex: number
  readonly headIndex: number
}

export type U1RecolourResult =
  | { readonly kind: 'ok'; readonly lines: readonly string[] }
  | {
      readonly kind: 'refused'
      readonly reason:
        'input-limit' | 'invalid-line' | 'invalid-mapping' | 'invalid-colour'
    }

const MAX_LINES = 1_000_000
const MAX_CHARACTERS = 64 * 1024 * 1024
const MAX_HEADS = 256
const MAX_MAPPINGS = 4096

/** Rewrites metadata comments only; this function never creates or dispatches commands. */
export function recolourU1Metadata(input: {
  readonly lines: readonly string[]
  readonly mapping: readonly U1ColourMapping[]
  readonly heads: readonly U1ColourHead[]
}): U1RecolourResult {
  const { lines, mapping, heads } = input
  if (
    lines.length > MAX_LINES ||
    mapping.length > MAX_MAPPINGS ||
    heads.length > MAX_HEADS
  )
    return { kind: 'refused', reason: 'input-limit' }

  let characters = 0
  for (const line of lines) {
    characters += line.length
    if (characters > MAX_CHARACTERS)
      return { kind: 'refused', reason: 'input-limit' }
    if (/[\r\n]/.test(line)) return { kind: 'refused', reason: 'invalid-line' }
  }
  const indices = new Set<number>()
  for (const { filamentIndex, headIndex } of mapping) {
    if (
      !Number.isSafeInteger(filamentIndex) ||
      filamentIndex < 0 ||
      !Number.isSafeInteger(headIndex) ||
      headIndex < 0 ||
      indices.has(filamentIndex)
    )
      return { kind: 'refused', reason: 'invalid-mapping' }
    indices.add(filamentIndex)
  }
  for (const head of heads) {
    if (
      head.colour !== null &&
      (head.colour.length > 1024 || /[\r\n;\x00-\x1f\x7f]/.test(head.colour))
    )
      return { kind: 'refused', reason: 'invalid-colour' }
  }

  const out: string[] = []
  let outputCharacters = 0
  for (const line of lines) {
    const equals =
      line.startsWith(';') && line.includes('filament_colour')
        ? line.indexOf('=')
        : -1
    if (equals < 0 || line.slice(1, equals).trim() !== 'filament_colour') {
      out.push(line)
      outputCharacters += line.length
      if (outputCharacters > MAX_CHARACTERS)
        return { kind: 'refused', reason: 'input-limit' }
      continue
    }
    if (line.length > 65_536) return { kind: 'refused', reason: 'input-limit' }
    const value = line
      .slice(equals + 1)
      .trim()
      .replace(/^"+|"+$/g, '')
    const colours = value
      ? value.split(';').map((part) => part.trim().replace(/^"+|"+$/g, ''))
      : []
    for (const { filamentIndex, headIndex } of mapping) {
      const head = heads[headIndex]
      if (head?.loaded && head.colour && filamentIndex < colours.length)
        colours[filamentIndex] = head.colour
    }
    if (colours.length > MAX_MAPPINGS)
      return { kind: 'refused', reason: 'input-limit' }
    const result = `; filament_colour = ${colours.join(';')}`
    outputCharacters += result.length
    if (outputCharacters > MAX_CHARACTERS)
      return { kind: 'refused', reason: 'input-limit' }
    out.push(result)
  }
  return { kind: 'ok', lines: out }
}
