// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  bottomTriangles,
  faceCentre,
  snapToBottom,
  tilt,
} from '../../../packages/shared/src/orca-embedder/embedder-bottom-snap'

describe('embedder geometry', () => {
  const positions = [0, 0, 0, 0, 2, 0, 2, 0, 0, 2, 2, 0]
  const indices = [0, 1, 2, 1, 3, 2]
  it('selects downward bed triangles in source order and snaps inside and outside', () => {
    const triangles = bottomTriangles([[7, positions, indices]])
    expect(triangles).toEqual([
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
      [
        7,
        1,
        [
          [0, 2, 0],
          [2, 2, 0],
          [2, 0, 0],
        ],
        2,
      ],
    ])
    expect(snapToBottom(0.5, 0.5, triangles)).toEqual([7, 0, [0.5, 0.5, 0]])
    expect(snapToBottom(-1, 1, triangles)).toEqual([
      7,
      0,
      [0.053333, 0.973333, 0],
    ])
    expect(snapToBottom(1, 1, [])).toBeNull()
  })
  it('uses beveled facets only when there is no flat bed contact', () => {
    expect(
      bottomTriangles([[1, [0, 0, 0, 0, 2, 0, 2, 0, 1], [0, 1, 2]]]),
    ).toEqual([
      [
        1,
        0,
        [
          [0, 0, 0],
          [0, 2, 0],
          [2, 0, 1],
        ],
        1,
      ],
    ])
    expect(bottomTriangles([[1, positions, [0, 2, 1]]])).toEqual([])
  })
  it('classifies normals and rejects invalid vectors', () => {
    expect([tilt([0, 0, -2]), tilt([1, 0, 0]), tilt([1, 0, 1])]).toEqual([
      'flat',
      'side',
      'tilted',
    ])
    expect(() => tilt([0, 0, 0])).toThrow()
  })
  it('finds the area-weighted connected face centre and rejects opposite winding', () => {
    expect(faceCentre(positions, indices, 0, [0, 0, -1])).toEqual([1, 1, 0])
    expect(faceCentre(positions, indices, 0, [0, 0, 1])).toBeNull()
    expect(() => faceCentre(positions, [0, 1, 99], 0, [0, 0, -1])).toThrow()
  })
})
