// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import { bottom_triangles } from '../../../packages/shared/src/orca-embedder/bottom-facets'

describe('bottom_triangles', () => {
  it('returns flat downward facets in part and triangle order', () => {
    expect(
      bottom_triangles([[7, [0, 0, 0, 0, 2, 0, 2, 0, 0], [0, 1, 2, 0, 2, 1]]]),
    ).toEqual([
      [
        7,
        0,
        [
          [0, 0, 0],
          [0, 2, 0],
          [2, 0, 0],
        ],
        2,
      ],
    ])
    expect(bottom_triangles([])).toEqual([])
  })

  it('includes the flat tolerance boundary and prefers flat facets over bevels', () => {
    expect(
      bottom_triangles([[1, [0, 0, 0, 0, 1, 0.25, 1, 0, 0], [0, 1, 2]]]),
    ).toEqual([
      [
        1,
        0,
        [
          [0, 0, 0],
          [0, 1, 0.25],
          [1, 0, 0],
        ],
        0.5,
      ],
    ])
  })

  it('falls back to a bevel and assigns its fixed weight', () => {
    expect(
      bottom_triangles([[2, [0, 0, 0, 0, 2, 0.5, 2, 0, 0], [0, 1, 2]]]),
    ).toEqual([
      [
        2,
        0,
        [
          [0, 0, 0],
          [0, 2, 0.5],
          [2, 0, 0],
        ],
        1,
      ],
    ])
  })

  it('ignores degenerate and upward facets and rejects malformed meshes', () => {
    expect(
      bottom_triangles([[0, [0, 0, 0, 1, 0, 0, 2, 0, 0], [0, 1, 2]]]),
    ).toEqual([])
    expect(() => bottom_triangles([[0, [], []]])).toThrow(RangeError)
    expect(() => bottom_triangles([[0, [0, 0, 0], [0, 1, 2]]])).toThrow(
      RangeError,
    )
  })
})
