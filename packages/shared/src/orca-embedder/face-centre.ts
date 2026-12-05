// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

import { normalize, type Vector3 } from './embedder-frames.ts'

export type Triangle = readonly [Vector3, Vector3, Vector3]
const sub = (a: Vector3, b: Vector3): Vector3 => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
]
const cross = (a: Vector3, b: Vector3): Vector3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const dot = (a: Vector3, b: Vector3): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

function corners(
  pos: readonly number[],
  idx: readonly number[],
  triangle: number,
): Triangle {
  const at = (values: readonly number[], index: number): number => {
    const value = values[index < 0 ? values.length + index : index]
    if (value === undefined) throw new Error('index out of range')
    return value
  }
  const vertex = (offset: number): Vector3 => {
    const i = at(idx, 3 * triangle + offset)
    return [at(pos, 3 * i), at(pos, 3 * i + 1), at(pos, 3 * i + 2)]
  }
  return [vertex(0), vertex(1), vertex(2)]
}

function round4(value: number): number {
  const scaled = value * 10000
  // Exact binary halfway values are multiples of 1/32; Python rounds them to even.
  if (Number.isInteger(value * 32) && Math.abs(scaled % 1) === 0.5) {
    const lower = Math.floor(scaled)
    return (lower % 2 === 0 ? lower : lower + 1) / 10000
  }
  return Number(value.toFixed(4))
}

/**
 * Undirected edge keys of one triangle: corners rounded to four decimals
 * (Python-compatible halfway rounding), collapsed endpoints kept as one key.
 * Shared with the selected-face preflight so both count the same edges.
 */
export function roundedTriangleEdgeKeys(cs: Triangle): string[] {
  const keys = cs.map((c) => c.map(round4).join(','))
  return [
    [keys[0]!, keys[1]!],
    [keys[1]!, keys[2]!],
    [keys[2]!, keys[0]!],
  ].map((pair) => [...new Set(pair)].sort().join('|'))
}

/** Area-weighted centre of the connected coplanar face, or null if it lies outside it. */
export function face_centre(
  pos: readonly number[],
  idx: readonly number[],
  tri: number,
  normal: Vector3,
  dist = 1e-3,
  cos_tol = 1 - 1e-4,
): Vector3 | null {
  const n = normalize(normal)
  const plane = dot(n, corners(pos, idx, tri)[0])
  const flat = new Map<number, Triangle>()
  const byEdge = new Map<string, number[]>()
  for (let k = 0; k < Math.floor(idx.length / 3); k++) {
    const cs = corners(pos, idx, k)
    if (cs.some((c) => Math.abs(dot(n, c) - plane) > dist)) continue
    const areaVector = cross(sub(cs[1], cs[0]), sub(cs[2], cs[0]))
    let nk: Vector3
    try {
      nk = normalize(areaVector)
    } catch {
      continue
    }
    if (dot(nk, n) < cos_tol) continue
    flat.set(k, cs)
    for (const edge of roundedTriangleEdgeKeys(cs))
      byEdge.set(edge, [...(byEdge.get(edge) ?? []), k])
  }
  if (!flat.has(tri)) return null
  const face = new Set([tri])
  const todo = [tri]
  while (todo.length) {
    const current = todo.pop()!
    for (const edge of roundedTriangleEdgeKeys(flat.get(current)!)) {
      for (const k of byEdge.get(edge) ?? []) {
        if (!face.has(k)) {
          face.add(k)
          todo.push(k)
        }
      }
    }
  }
  let total = 0
  const acc = [0, 0, 0]
  for (const k of face) {
    const [a, b, c] = flat.get(k)!
    const v = cross(sub(b, a), sub(c, a))
    const area = Math.sqrt(dot(v, v)) / 2
    total += area
    for (let i = 0; i < 3; i++)
      acc[i] = acc[i]! + (area * (a[i]! + b[i]! + c[i]!)) / 3
  }
  const centre: Vector3 = [acc[0]! / total, acc[1]! / total, acc[2]! / total]
  for (const k of face) {
    const cs = flat.get(k)!
    if (
      [
        [0, 1],
        [1, 2],
        [2, 0],
      ].every(
        ([u, v]) =>
          dot(n, cross(sub(cs[v!]!, cs[u!]!), sub(centre, cs[u!]!))) >= -1e-6,
      )
    )
      return centre
  }
  return null
}
