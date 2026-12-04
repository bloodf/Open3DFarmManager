// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import { meshMassProps } from '../../../packages/shared/src/orca-embedder/embedder-mass.ts'

const positions = [0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0, 4]
const indices = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]

describe('mesh mass properties', () => {
  it('matches upstream tetrahedron and winding results in mm', () => {
    expect(meshMassProps([{ positions, indices }])).toEqual([4, 1])
    expect(
      meshMassProps([{ positions, indices: [...indices].reverse() }]),
    ).toEqual([4, 1])
  })

  it('uses the global lowest vertex and sums each part independently', () => {
    const raised = positions.map((value, i) => value + (i % 3 === 2 ? 10 : 0))
    expect(
      meshMassProps([
        { positions, indices },
        { positions: raised, indices: [...indices].reverse() },
      ]),
    ).toEqual([8, 6])
    expect(
      meshMassProps([{ positions: [...positions, 0, 0, -10], indices }]),
    ).toEqual([4, 11])
  })

  it('matches upstream empty, open, and near-zero volume behavior', () => {
    expect(meshMassProps([])).toEqual([0, 0])
    expect(meshMassProps([{ positions, indices: [1, 2, 3] }])).toEqual([4, 1])
    expect(
      meshMassProps([
        { positions: positions.map((value) => value * 0.0005), indices },
      ]),
    ).toEqual([0, 0])
    expect(meshMassProps([{ positions, indices: [] }])).toEqual([0, 0])
  })

  it('rejects malformed coordinates and indices instead of returning invalid numbers', () => {
    for (const part of [
      { positions: [], indices: [] },
      { positions: [0, 0], indices: [] },
      { positions: [0, 0, NaN], indices: [] },
      { positions, indices: [0, 1] },
      { positions, indices: [0, 1, 4] },
      { positions, indices: [0, 1, -1] },
      { positions, indices: [0, 1, 1.5] },
    ])
      expect(() => meshMassProps([part])).toThrow(RangeError)
  })
  it('rejects oversized input before processing its coordinates', () => {
    expect(() =>
      meshMassProps([{ positions: new Array<number>(3_000_003), indices: [] }]),
    ).toThrow(RangeError)
  })
})
