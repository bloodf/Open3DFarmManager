// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

import { describe, expect, it } from 'vitest'
import { openEdgeCount } from '../../../packages/shared/src/orca-embedder/embedder-open-edges.ts'

const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]

describe('openEdgeCount', () => {
  it('counts closed, open, reversed and duplicate faces', () => {
    expect(openEdgeCount([])).toBe(0)
    expect(
      openEdgeCount([
        { positions, indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3] },
      ]),
    ).toBe(0)
    expect(openEdgeCount([{ positions, indices: [0, 1, 2] }])).toBe(3)
    expect(openEdgeCount([{ positions, indices: [0, 1, 2, 0, 1, 2] }])).toBe(6)
    expect(openEdgeCount([{ positions, indices: [0, 1, 2, 2, 1, 0] }])).toBe(0)
  })

  it('matches split vertices by rounded position and keeps parts separate', () => {
    const split = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0.00004, 0, 0, 1, 0, 0, 0, 1, 0]
    expect(
      openEdgeCount([{ positions: split, indices: [0, 1, 2, 5, 4, 3] }]),
    ).toBe(0)
    expect(
      openEdgeCount([
        { positions, indices: [0, 1, 2] },
        { positions, indices: [2, 1, 0] },
      ]),
    ).toBe(6)
    expect(
      openEdgeCount([
        { positions: [0, 0, 0, 0.00005, 0, 0, 1, 0, 0], indices: [0, 1, 2] },
      ]),
    ).toBe(3)
    expect(openEdgeCount([{ positions, indices: [0, 0, 1] }])).toBe(0)
  })

  it('rejects malformed or unknown geometry', () => {
    expect(() => openEdgeCount([{ positions: [0], indices: [] }])).toThrow(
      RangeError,
    )
    expect(() => openEdgeCount([{ positions, indices: [0, 1] }])).toThrow(
      RangeError,
    )
    expect(() => openEdgeCount([{ positions, indices: [0, 1, 4] }])).toThrow(
      RangeError,
    )
    expect(() =>
      openEdgeCount([{ positions: [NaN, 0, 0], indices: [] }]),
    ).toThrow(RangeError)
  })
})
