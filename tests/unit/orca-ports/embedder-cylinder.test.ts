// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  cylinder_mesh,
  triangle_normal,
} from '../../../packages/shared/src/orca-embedder/embedder-cylinder'

describe('embedder cylinder geometry', () => {
  it('matches the upstream three-sided fixture and winding', () => {
    const [vertices, triangles] = cylinder_mesh(2, 3, 3)
    const expected = [
      [1.9999999999999996, 0, 0],
      [-0.9999999999999993, 1.7320508075688772, 0],
      [-1.0000000000000007, -1.7320508075688767, 0],
      [1.9999999999999996, 0, 3],
      [-0.9999999999999993, 1.7320508075688772, 3],
      [-1.0000000000000007, -1.7320508075688767, 3],
      [0, 0, 0],
      [0, 0, 3],
    ]
    vertices.forEach((v, i) =>
      v.forEach((value, j) => expect(value).toBeCloseTo(expected[i]![j]!, 14)),
    )
    expect(triangles).toEqual([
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
    ])
  })
  it('preserves boundary and unusual input values', () => {
    expect(cylinder_mesh(0, -2, -1)).toEqual([
      [
        [0, 0, 0],
        [0, 0, -2],
      ],
      [],
    ])
    expect(cylinder_mesh(0, 0, 1)[1]).toEqual([
      [0, 0, 1],
      [0, 1, 1],
      [2, 0, 0],
      [3, 1, 1],
    ])
    expect(cylinder_mesh(2, 1)[0]).toHaveLength(130)
    expect(cylinder_mesh(Number.NaN, 2, 3)[0][0]![0]).toBeNaN()
    expect(() => cylinder_mesh(1, 1, 0)).toThrow()
    expect(() => cylinder_mesh(1, 1, 1.5)).toThrow()
  })
  it('matches normals and rejects degenerate triangles', () => {
    expect(triangle_normal([0, 0, 2], [2, 0, 2], [0, 3, 2])).toEqual([0, 0, 1])
    expect(triangle_normal([0, 0, 2], [0, 3, 2], [2, 0, 2])).toEqual([0, 0, -1])
    expect(() => triangle_normal([0, 0, 0], [1, 1, 1], [2, 2, 2])).toThrow(
      'zero-length vector',
    )
  })
})
