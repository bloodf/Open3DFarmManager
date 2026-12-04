// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

import type { MassMeshPart } from './embedder-mass.ts'

/** Count unmatched directed edges in each mesh part. Coordinates are in millimeters. */
export function openEdgeCount(parts: readonly MassMeshPart[]): number {
  let openEdges = 0
  for (const { positions, indices } of parts) {
    if (positions.length % 3 !== 0 || indices.length % 3 !== 0) {
      throw new RangeError(
        'Mesh positions and indices must contain complete triples',
      )
    }
    if (positions.some((value) => !Number.isFinite(value))) {
      throw new RangeError('Mesh coordinates must be finite')
    }
    if (
      indices.some(
        (index) =>
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= positions.length / 3,
      )
    ) {
      throw new RangeError('Mesh index is out of range')
    }
    const seen = new Map<string, number>()
    const corner = (index: number): string =>
      positions
        .slice(index * 3, index * 3 + 3)
        .map(round4)
        .join(',')
    for (let t = 0; t < indices.length; t += 3) {
      const keys = [
        corner(indices[t]!),
        corner(indices[t + 1]!),
        corner(indices[t + 2]!),
      ]
      for (let k = 0; k < 3; k++) {
        const a = keys[k]!
        const b = keys[(k + 1) % 3]!
        if (a === b) continue
        const reverse = `${b}|${a}`
        const count = seen.get(reverse) ?? 0
        if (count > 0) seen.set(reverse, count - 1)
        else {
          const edge = `${a}|${b}`
          seen.set(edge, (seen.get(edge) ?? 0) + 1)
        }
      }
    }
    for (const count of seen.values()) openEdges += count
  }
  return openEdges
}

function round4(value: number): number {
  const scaled = value * 10000
  if (Number.isInteger(value * 32) && Math.abs(scaled % 1) === 0.5) {
    const lower = Math.floor(scaled)
    return (lower % 2 === 0 ? lower : lower + 1) / 10000
  }
  return Number(value.toFixed(4))
}
