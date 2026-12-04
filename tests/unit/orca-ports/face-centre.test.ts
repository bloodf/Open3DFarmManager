// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import { face_centre } from '../../../packages/shared/src/orca-embedder/face-centre'

describe('face_centre', () => {
  it('weights connected triangles by area and ignores disconnected coplanar triangles', () => {
    const pos = [
      0, 0, 0, 4, 0, 0, 4, 2, 0, 0, 2, 0, 10, 0, 0, 11, 0, 0, 10, 1, 0,
    ]
    expect(face_centre(pos, [0, 1, 2, 0, 2, 3, 4, 5, 6], 0, [0, 0, 1])).toEqual(
      [2, 1, 0],
    )
  })

  it('returns null when a connected L-shaped face has its centre outside the face', () => {
    const p = [0, 0, 0, 3, 0, 0, 3, 1, 0, 1, 1, 0, 1, 3, 0, 0, 3, 0]
    expect(
      face_centre(p, [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5], 0, [0, 0, 1]),
    ).toBeNull()
  })

  it('preserves degenerate and normal direction behavior', () => {
    const p = [0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0]
    expect(face_centre(p, [0, 1, 2], 0, [0, 0, 1])).toEqual([1 / 3, 1 / 3, 0])
    expect(face_centre(p, [0, 1, 3], 0, [0, 0, 1])).toBeNull()
    expect(face_centre(p, [0, 1, 2], 0, [0, 0, -1])).toBeNull()
    expect(() => face_centre(p, [0, 1, 2], 0, [0, 0, 0])).toThrow(
      'zero-length vector',
    )
  })

  it('joins edges by rounded coordinates instead of vertex identity', () => {
    const p = [0, 0, 0, 2, 0, 0, 2, 2, 0, 0.00001, 0, 0, 2.00001, 2, 0, 0, 2, 0]
    expect(face_centre(p, [0, 1, 2, 3, 4, 5], 0, [0, 0, 1])).toEqual([
      1.0000025000104167, 1.0000008333312502, 0,
    ])
  })

  it('joins exact halfway edges using Python round-to-even', () => {
    const p = [0.03125, 0, 0, 2, 0, 0, 2, 2, 0, 0.0312, 0, 0, 2, 2, 0, 0, 2, 0]
    expect(face_centre(p, [0, 1, 2, 3, 4, 5], 0, [0, 0, 1])).toEqual([
      1.007783595800525, 1.0026246719160106, 0,
    ])
  })

  it('preserves Python negative list indexing', () => {
    const p = [0, 0, 0, 1, 0, 0, 0, 1, 0]
    expect(face_centre(p, [-3, -2, -1], 0, [0, 0, 1])).toEqual([
      1 / 3,
      1 / 3,
      0,
    ])
    expect(face_centre(p, [0, 1, 2], -1, [0, 0, 1])).toBeNull()
  })

  it('includes the distance boundary and excludes points beyond it', () => {
    const p = [0, 0, 0, 1, 0, 0, 0, 1, 0.001]
    expect(face_centre(p, [0, 1, 2], 0, [0, 0, 1], 0.001, 0.999)).toEqual([
      0.33333333333333337, 0.33333333333333337, 0.0003333333333333334,
    ])
    expect(face_centre(p, [0, 1, 2], 0, [0, 0, 1], 0.000999, 0.999)).toBeNull()
  })
})
