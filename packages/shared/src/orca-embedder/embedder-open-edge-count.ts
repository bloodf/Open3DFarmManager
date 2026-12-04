// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

import type { MeshPart } from './embedder-bottom-snap'

export type OpenEdgeCountResult =
  | { ok: true; count: number }
  | {
      ok: false
      reason:
        | 'invalid-parts'
        | 'invalid-part'
        | 'invalid-positions'
        | 'invalid-indices'
        | 'limit-exceeded'
    }

const MAX_PARTS = 1024
const MAX_COORDINATES = 3_000_000
const MAX_INDICES = 3_000_000
const MAX_COORDINATE = 1_000_000

// Round the exact binary64 value to four decimal places, ties to even.
// Multiplying a Number by 10000 first would erase information at some ties.
function roundedKey(value: number): string {
  if (value === 0) return '0'
  const buffer = new ArrayBuffer(8)
  const view = new DataView(buffer)
  view.setFloat64(0, Math.abs(value))
  const bits = view.getBigUint64(0)
  const exponent = Number((bits >> 52n) & 0x7ffn)
  const fraction = bits & ((1n << 52n) - 1n)
  const mantissa = exponent === 0 ? fraction : fraction | (1n << 52n)
  const shift = (exponent === 0 ? -1022 : exponent - 1023) - 52
  const scaled = mantissa * 10000n
  let rounded: bigint
  if (shift >= 0) rounded = scaled << BigInt(shift)
  else {
    const divisor = 1n << BigInt(-shift)
    const quotient = scaled / divisor
    const remainder = scaled % divisor
    rounded =
      quotient +
      (remainder * 2n > divisor ||
      (remainder * 2n === divisor && quotient % 2n === 1n)
        ? 1n
        : 0n)
  }
  return (value < 0 ? -rounded : rounded).toString()
}

/**
 * Count unmatched directed triangle edges, cancelling opposite directions only
 * within each part. Vertices match by Python `round(coordinate, 4)`; collapsed
 * edges are ignored. Input follows MeshPart: [part id, flat xyz, flat indices].
 * Refuses malformed data and limits work to 1024 parts, 3 million total
 * coordinates and indices each, and finite coordinates in [-1e6, 1e6].
 * Empty arrays are valid. No mesh repair or manifold validation is performed.
 */
export function openEdgeCount(
  parts: readonly MeshPart[] | unknown,
): OpenEdgeCountResult {
  if (!Array.isArray(parts)) return { ok: false, reason: 'invalid-parts' }
  if (parts.length > MAX_PARTS) return { ok: false, reason: 'limit-exceeded' }
  let coordinates = 0
  let indices = 0
  let count = 0
  for (const part of parts) {
    if (
      !Array.isArray(part) ||
      part.length !== 3 ||
      typeof part[0] !== 'number' ||
      !Number.isFinite(part[0])
    )
      return { ok: false, reason: 'invalid-part' }
    const pos: unknown = part[1]
    const idx: unknown = part[2]
    if (!Array.isArray(pos) || pos.length % 3 !== 0)
      return { ok: false, reason: 'invalid-positions' }
    if (!Array.isArray(idx) || idx.length % 3 !== 0)
      return { ok: false, reason: 'invalid-indices' }
    coordinates += pos.length
    indices += idx.length
    if (coordinates > MAX_COORDINATES || indices > MAX_INDICES)
      return { ok: false, reason: 'limit-exceeded' }
    if (
      !Array.from(pos).every(
        (v: unknown) =>
          typeof v === 'number' &&
          Number.isFinite(v) &&
          Math.abs(v) <= MAX_COORDINATE,
      )
    )
      return { ok: false, reason: 'invalid-positions' }
    if (
      !Array.from(idx).every(
        (v: unknown) =>
          typeof v === 'number' &&
          Number.isSafeInteger(v) &&
          v >= 0 &&
          v < pos.length / 3,
      )
    )
      return { ok: false, reason: 'invalid-indices' }
    const points = new Map<number, string>()
    const point = (index: number): string => {
      let key = points.get(index)
      if (key === undefined) {
        key = [pos[index * 3], pos[index * 3 + 1], pos[index * 3 + 2]]
          .map(roundedKey)
          .join(',')
        points.set(index, key)
      }
      return key
    }
    const seen = new Map<string, number>()
    for (let i = 0; i < idx.length; i += 3) {
      const keys = [point(idx[i]), point(idx[i + 1]), point(idx[i + 2])]
      for (let k = 0; k < 3; k++) {
        const a = keys[k],
          b = keys[(k + 1) % 3]
        if (a === b) continue
        const reverse = `${b}|${a}`
        const opposite = seen.get(reverse) ?? 0
        if (opposite > 0) seen.set(reverse, opposite - 1)
        else {
          const edge = `${a}|${b}`
          seen.set(edge, (seen.get(edge) ?? 0) + 1)
        }
      }
    }
    for (const value of seen.values()) count += value
  }
  return { ok: true, count }
}
