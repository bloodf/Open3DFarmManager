// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
import { describe, expect, it } from 'vitest'
import {
  organizerXYBox,
  parseOrganizerPolygon,
} from '../../../packages/shared/src/orca-organizer/organizer-shape-bounds'

describe('organizer polygon parsing', () => {
  it('preserves parsed components and order', () => {
    expect(parseOrganizerPolygon(['0x1', '-2.5x3e1', '4x5x6'])).toEqual([
      [0, 1],
      [-2.5, 30],
      [4, 5, 6],
    ])
  })
  it('returns null for fewer than three points, after parsing them', () => {
    expect(parseOrganizerPolygon(null)).toBeNull()
    expect(parseOrganizerPolygon(undefined)).toBeNull()
    expect(parseOrganizerPolygon([])).toBeNull()
    expect(parseOrganizerPolygon(['1x2'])).toBeNull()
    expect(() => parseOrganizerPolygon(['bad'])).toThrow(
      'Invalid polygon coordinate',
    )
  })
  it('rejects malformed numbers and supports Python special floats', () => {
    expect(parseOrganizerPolygon(['infx-Inf', 'nanx0', '1_000x.5'])).toEqual([
      [Infinity, -Infinity],
      [NaN, 0],
      [1000, 0.5],
    ])
    expect(parseOrganizerPolygon(['1_0.x.1_0', '1_0.e1_0x0', '2x3'])).toEqual([
      [10, 0.1],
      [100000000000, 0],
      [2, 3],
    ])
    expect(() => parseOrganizerPolygon(['0x1', '1x2', '3x'])).toThrow(
      'Invalid polygon coordinate',
    )
  })
})

describe('organizer XY bounds', () => {
  it('uses every vertex across parts and ignores Z', () => {
    expect(
      organizerXYBox([
        [
          [3, -2, 99],
          [-4, 6, -9],
        ],
        [
          [8, 1, 0],
          [2, -7, 2],
        ],
      ]),
    ).toEqual({ min: [-4, -7], max: [8, 6] })
  })
  it('handles singleton and empty meshes', () => {
    expect(organizerXYBox([[], [[2, 3, 4]]])).toEqual({
      min: [2, 3],
      max: [2, 3],
    })
    expect(() => organizerXYBox([])).toThrow('empty mesh')
    expect(() => organizerXYBox([[]])).toThrow('empty mesh')
  })
  it('keeps the last signed zero for tied extrema', () => {
    expect(
      organizerXYBox([
        [
          [0, -0, 0],
          [-0, 0, 0],
        ],
      ]),
    ).toEqual({ min: [-0, 0], max: [-0, 0] })
  })
  it('propagates NaN per axis', () => {
    expect(
      organizerXYBox([
        [
          [NaN, 2, 0],
          [1, 4, 0],
        ],
      ]),
    ).toEqual({ min: [NaN, 2], max: [NaN, 4] })
  })
})
