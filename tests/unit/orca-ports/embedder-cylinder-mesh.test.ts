// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import { cylinder_mesh } from '../../../packages/shared/src/orca-embedder/embedder-cylinder-mesh'

// Literal outputs from the pinned Python source for diameter 2, height 3.
const triangles3 = [
  [0, 1, 4],
  [0, 4, 3],
  [6, 1, 0],
  [7, 3, 4],
  [1, 2, 5],
  [1, 5, 4],
  [6, 2, 1],
  [7, 4, 5],
  [2, 0, 3],
  [2, 3, 5],
  [6, 0, 2],
  [7, 5, 3],
]
const vertices3 = [
  [1.9999999999999996, 0, 0],
  [-0.9999999999999993, 1.732050807568877, 0],
  [-1.0000000000000007, -1.7320508075688763, 0],
  [1.9999999999999996, 0, 3],
  [-0.9999999999999993, 1.732050807568877, 3],
  [-1.0000000000000007, -1.7320508075688763, 3],
  [0, 0, 0],
  [0, 0, 3],
]
const vertices4 = [
  [1.414213562373095, 0, 0],
  [8.659560562354932e-17, 1.414213562373095, 0],
  [-1.414213562373095, 1.7319121124709863e-16, 0],
  [-2.5978681687064796e-16, -1.414213562373095, 0],
  [1.414213562373095, 0, 3],
  [8.659560562354932e-17, 1.414213562373095, 3],
  [-1.414213562373095, 1.7319121124709863e-16, 3],
  [-2.5978681687064796e-16, -1.414213562373095, 3],
  [0, 0, 0],
  [0, 0, 3],
]
const triangles4 = [
  [0, 1, 5],
  [0, 5, 4],
  [8, 1, 0],
  [9, 4, 5],
  [1, 2, 6],
  [1, 6, 5],
  [8, 2, 1],
  [9, 5, 6],
  [2, 3, 7],
  [2, 7, 6],
  [8, 3, 2],
  [9, 6, 7],
  [3, 0, 4],
  [3, 4, 7],
  [8, 0, 3],
  [9, 7, 4],
]

describe('cylinder_mesh', () => {
  it.each([
    { segments: 3, vertices: vertices3, triangles: triangles3 },
    { segments: 4, vertices: vertices4, triangles: triangles4 },
  ])(
    'matches source mesh ordering for $segments sides',
    ({ segments, vertices, triangles }) => {
      const result = cylinder_mesh(2, 3, segments)
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.mesh[1]).toEqual(triangles)
      expect(result.mesh[0]).toHaveLength(vertices.length)
      result.mesh[0].forEach((vertex, i) =>
        vertex.forEach((coordinate, axis) => {
          expect(coordinate).toBeCloseTo(vertices[i]![axis]!, 14)
        }),
      )
    },
  )

  it('rejects invalid and missing dimensions and segment counts', () => {
    for (const value of [
      undefined,
      null,
      '2',
      0,
      -1,
      NaN,
      Infinity,
      0.0000001,
      1_000_001,
    ]) {
      expect(cylinder_mesh(value, 1)).toEqual({
        ok: false,
        reason: 'invalid-diameter',
      })
      expect(cylinder_mesh(1, value)).toEqual({
        ok: false,
        reason: 'invalid-height',
      })
    }
    for (const value of [null, '3', 2, 3.5, 4097, NaN, Infinity]) {
      expect(cylinder_mesh(1, 1, value)).toEqual({
        ok: false,
        reason: 'invalid-segments',
      })
    }
  })

  it('accepts bounds and defaults to 64 sides', () => {
    for (const [diameter, height, segments] of [
      [0.000001, 1_000_000, 3],
      [1_000_000, 0.000001, 4096],
    ]) {
      const result = cylinder_mesh(diameter, height, segments)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.mesh[1]).toHaveLength(segments! * 4)
    }
    const result = cylinder_mesh(2, 3)
    expect(result.ok && result.mesh[0].length).toBe(130)
  })

  it('closes every edge with opposite winding', () => {
    const result = cylinder_mesh(2, 3, 7)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const edges = new Map<string, number>()
    for (const [a, b, c] of result.mesh[1]) {
      for (const [from, to] of [
        [a, b],
        [b, c],
        [c, a],
      ]) {
        const key = [Math.min(from!, to!), Math.max(from!, to!)].join(':')
        edges.set(key, (edges.get(key) ?? 0) + (from! < to! ? 1 : -1))
      }
    }
    expect(edges.size).toBe(42)
    expect([...edges.values()]).toEqual(Array.from({ length: 42 }, () => 0))
  })

  it('keeps each side at least the requested radius from the center within floating point tolerance', () => {
    for (const n of [3, 4, 5, 64, 4096]) {
      const result = cylinder_mesh(10, 2, n)
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      const vertices = result.mesh[0]
      for (let i = 0; i < n; i++) {
        const [x1, y1] = vertices[i]!
        const [x2, y2] = vertices[(i + 1) % n]!
        const distance =
          Math.abs(x1 * y2 - y1 * x2) / Math.hypot(x2 - x1, y2 - y1)
        expect(distance).toBeGreaterThanOrEqual(5 - 1e-11)
      }
    }
  })
})
