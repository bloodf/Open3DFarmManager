// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  plateOrigin,
  PlateOriginError,
  toPlate,
  variableLayers,
  type Matrix4,
} from '../../../packages/shared/src/orca-embedder/embedder-variable-layers'

const bed = [
  [10, 20],
  [210, 120],
] as const
const matrix: Matrix4 = [1, 0, 0, 250, 0, 1, 0, -110, 0, 0, 1, 3, 0, 0, 0, 1]

describe('embedder variable layers and plate frames', () => {
  it('uses the global profile or the object index in ranges', () => {
    const state = {
      profile: false,
      objects: new Map([
        ['a', { index: 2 }],
        ['b', { index: 1 }],
      ]),
      ranges: new Set([2]),
    }
    expect(variableLayers(state, 'a')).toBe(true)
    expect(variableLayers(state, 'b')).toBe(false)
    expect(() => variableLayers(state, 'missing')).toThrow(
      'Unknown object: missing',
    )
    expect(variableLayers({ ...state, profile: true }, 'missing')).toBe(true)
  })

  it('places plates in row-major order and rounds offsets', () => {
    expect(plateOrigin(1, 4, null)).toEqual([0, 0])
    expect(plateOrigin(0, 4, null)).toEqual([0, 0])
    expect(plateOrigin(2, 4, bed)).toEqual([240, 0])
    expect(plateOrigin(3, 4, bed)).toEqual([0, -120])
    expect(plateOrigin(4, 4, bed)).toEqual([240, -120])
    expect(
      plateOrigin(2, 4, [
        [0, 0],
        [1.23456789, 2],
      ]),
    ).toEqual([1.481481, 0])
    expect(() => plateOrigin(2, 4, null)).toThrow(PlateOriginError)
  })

  it('subtracts the plate origin from the complete homogeneous transform', () => {
    expect(toPlate({ plate: 4, transform: matrix }, 4, bed)).toEqual([
      1, 0, 0, 10, 0, 1, 0, 10, 0, 0, 1, 3, 0, 0, 0, 1,
    ])
    expect(toPlate({ plate: null, transform: matrix }, 4, null)).toEqual(matrix)
    expect(
      toPlate(
        {
          plate: 2,
          transform: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 0.5, 0, 0, 1],
        },
        4,
        bed,
      ),
    ).toEqual([-119, 2, 3, -236, 5, 6, 7, 8, 9, 10, 11, 12, 0.5, 0, 0, 1])
  })
})
