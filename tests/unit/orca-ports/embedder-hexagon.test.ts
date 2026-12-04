// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  hexagon_corners,
  hexagon_mesh,
} from '../../../packages/shared/src/orca-embedder/embedder-hexagon'

// Literal fixtures produced by the pinned Python implementation.
const fixtures = [
  [
    [
      [1.1547005383792515, 0.0, 0.0],
      [0.5773502691896258, 0.9999999999999999, 0.0],
      [-0.5773502691896255, 1.0, 0.0],
      [-1.1547005383792515, 1.4141003182998758e-16, 0.0],
      [-0.5773502691896263, -0.9999999999999997, 0.0],
      [0.5773502691896258, -0.9999999999999999, 0.0],
      [1.1547005383792515, 0.0, 3.0],
      [0.5773502691896258, 0.9999999999999999, 3.0],
      [-0.5773502691896255, 1.0, 3.0],
      [-1.1547005383792515, 1.4141003182998758e-16, 3.0],
      [-0.5773502691896263, -0.9999999999999997, 3.0],
      [0.5773502691896258, -0.9999999999999999, 3.0],
      [0.0, 0.0, 0.0],
      [0.0, 0.0, 3.0],
    ],
    [
      [0, 1, 7],
      [0, 7, 6],
      [12, 1, 0],
      [13, 6, 7],
      [1, 2, 8],
      [1, 8, 7],
      [12, 2, 1],
      [13, 7, 8],
      [2, 3, 9],
      [2, 9, 8],
      [12, 3, 2],
      [13, 8, 9],
      [3, 4, 10],
      [3, 10, 9],
      [12, 4, 3],
      [13, 9, 10],
      [4, 5, 11],
      [4, 11, 10],
      [12, 5, 4],
      [13, 10, 11],
      [5, 0, 6],
      [5, 6, 11],
      [12, 0, 5],
      [13, 11, 6],
    ],
  ],
  [
    [
      [1.0, 0.5773502691896256, 0.0],
      [2.220446049250313e-16, 1.1547005383792515, 0.0],
      [-0.9999999999999998, 0.577350269189626, 0.0],
      [-1.0, -0.5773502691896255, 0.0],
      [-6.661338147750939e-16, -1.1547005383792515, 0.0],
      [1.0, -0.5773502691896257, 0.0],
      [1.0, 0.5773502691896256, 3.0],
      [2.220446049250313e-16, 1.1547005383792515, 3.0],
      [-0.9999999999999998, 0.577350269189626, 3.0],
      [-1.0, -0.5773502691896255, 3.0],
      [-6.661338147750939e-16, -1.1547005383792515, 3.0],
      [1.0, -0.5773502691896257, 3.0],
      [0.0, 0.0, 0.0],
      [0.0, 0.0, 3.0],
    ],
    [
      [0, 1, 7],
      [0, 7, 6],
      [12, 1, 0],
      [13, 6, 7],
      [1, 2, 8],
      [1, 8, 7],
      [12, 2, 1],
      [13, 7, 8],
      [2, 3, 9],
      [2, 9, 8],
      [12, 3, 2],
      [13, 8, 9],
      [3, 4, 10],
      [3, 10, 9],
      [12, 4, 3],
      [13, 9, 10],
      [4, 5, 11],
      [4, 11, 10],
      [12, 5, 4],
      [13, 10, 11],
      [5, 0, 6],
      [5, 6, 11],
      [12, 0, 5],
      [13, 11, 6],
    ],
  ],
  [
    [
      [0.0, 0.0, 0.0],
      [0.0, 0.0, 0.0],
      [-0.0, 0.0, 0.0],
      [-0.0, 0.0, 0.0],
      [-0.0, -0.0, 0.0],
      [0.0, -0.0, 0.0],
      [0.0, 0.0, 0.0],
      [0.0, 0.0, 0.0],
      [-0.0, 0.0, 0.0],
      [-0.0, 0.0, 0.0],
      [-0.0, -0.0, 0.0],
      [0.0, -0.0, 0.0],
      [0.0, 0.0, 0.0],
      [0.0, 0.0, 0.0],
    ],
    [
      [0, 1, 7],
      [0, 7, 6],
      [12, 1, 0],
      [13, 6, 7],
      [1, 2, 8],
      [1, 8, 7],
      [12, 2, 1],
      [13, 7, 8],
      [2, 3, 9],
      [2, 9, 8],
      [12, 3, 2],
      [13, 8, 9],
      [3, 4, 10],
      [3, 10, 9],
      [12, 4, 3],
      [13, 9, 10],
      [4, 5, 11],
      [4, 11, 10],
      [12, 5, 4],
      [13, 10, 11],
      [5, 0, 6],
      [5, 6, 11],
      [12, 0, 5],
      [13, 11, 6],
    ],
  ],
  [
    [
      [-1.1547005383792515, -0.0, 0.0],
      [-0.5773502691896258, -0.9999999999999999, 0.0],
      [0.5773502691896255, -1.0, 0.0],
      [1.1547005383792515, -1.4141003182998758e-16, 0.0],
      [0.5773502691896263, 0.9999999999999997, 0.0],
      [-0.5773502691896258, 0.9999999999999999, 0.0],
      [-1.1547005383792515, -0.0, -3.0],
      [-0.5773502691896258, -0.9999999999999999, -3.0],
      [0.5773502691896255, -1.0, -3.0],
      [1.1547005383792515, -1.4141003182998758e-16, -3.0],
      [0.5773502691896263, 0.9999999999999997, -3.0],
      [-0.5773502691896258, 0.9999999999999999, -3.0],
      [0.0, 0.0, 0.0],
      [0.0, 0.0, -3.0],
    ],
    [
      [0, 1, 7],
      [0, 7, 6],
      [12, 1, 0],
      [13, 6, 7],
      [1, 2, 8],
      [1, 8, 7],
      [12, 2, 1],
      [13, 7, 8],
      [2, 3, 9],
      [2, 9, 8],
      [12, 3, 2],
      [13, 8, 9],
      [3, 4, 10],
      [3, 10, 9],
      [12, 4, 3],
      [13, 9, 10],
      [4, 5, 11],
      [4, 11, 10],
      [12, 5, 4],
      [13, 10, 11],
      [5, 0, 6],
      [5, 6, 11],
      [12, 0, 5],
      [13, 11, 6],
    ],
  ],
]

describe('hexagon source parity', () => {
  it('preserves flat-to-flat conversion, including zero and negative values', () => {
    expect(hexagon_corners(2)).toBeCloseTo(2.309401076758503, 14)
    expect(hexagon_corners(0)).toBe(0)
    expect(hexagon_corners(-2)).toBeCloseTo(-2.309401076758503, 14)
  })

  it.each([
    [2, 3, false, 0],
    [2, 3, true, 1],
    [0, 0, false, 2],
    [-2, -3, false, 3],
  ])(
    'matches Python vertices and faces for %s, %s, turned=%s',
    (flat, height, turned, fixtureIndex) => {
      const [vertices, triangles] = hexagon_mesh(flat, height, turned)
      const fixture = fixtures[fixtureIndex]
      if (!fixture?.[0] || !fixture[1]) throw new Error('Missing fixture')
      expect(vertices).toHaveLength(fixture[0].length)
      expect(triangles).toEqual(fixture[1])
      vertices.forEach((vertex, i) =>
        vertex.forEach((coordinate, j) => {
          const expected = fixture[0]?.[i]?.[j]
          if (expected === undefined) throw new Error('Missing coordinate')
          expect(coordinate).toBeCloseTo(expected, 13)
        }),
      )
    },
  )
  it('preserves non-finite source arithmetic without validation', () => {
    expect(hexagon_corners(NaN)).toBeNaN()
    expect(hexagon_corners(Infinity)).toBe(Infinity)
    const [nanVertices, nanFaces] = hexagon_mesh(NaN, 2)
    expect(nanVertices[0]).toEqual([NaN, NaN, 0])
    expect(nanVertices[12]).toEqual([0, 0, 0])
    expect(nanVertices[13]).toEqual([0, 0, 2])
    expect(nanFaces).toEqual(fixtures[0]?.[1])
    const [infiniteVertices, infiniteFaces] = hexagon_mesh(Infinity, Infinity)
    expect(infiniteVertices[0]).toEqual([Infinity, NaN, 0])
    expect(infiniteVertices[13]).toEqual([0, 0, Infinity])
    expect(infiniteFaces).toEqual(fixtures[0]?.[1])
    const [turnedVertices] = hexagon_mesh(2, Infinity, true)
    expect(turnedVertices[6]).toEqual([NaN, NaN, Infinity])
    expect(turnedVertices[13]).toEqual([NaN, NaN, Infinity])
  })
})
