// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
import { describe, expect, it } from 'vitest'
import {
  checkBed,
  clearance,
  usableBedSpacing,
} from '../../../packages/shared/src/orca-organizer/organizer-bed'

describe('organizer bed source parity', () => {
  it('preserves point order and converts numeric coordinates in millimetres', () => {
    expect(
      checkBed([
        ['-2.5', '0'],
        [10, 0],
        [10, 5],
        [-2.5, 5],
      ]),
    ).toEqual([
      [-2.5, 0],
      [10, 0],
      [10, 5],
      [-2.5, 5],
    ])
    expect(
      checkBed([
        [0, 0],
        [1, 1],
        [2, 2],
      ]),
    ).toEqual([
      [0, 0],
      [1, 1],
      [2, 2],
    ])
  })
  it('rejects non-finite coordinates and zero width or depth', () => {
    expect(() => checkBed([])).toThrow()
    expect(() =>
      checkBed([
        [0, 0],
        [0, 1],
        [0, 2],
      ]),
    ).toThrow()
    expect(() =>
      checkBed([
        [0, 0],
        [1, 0],
        [2, 0],
      ]),
    ).toThrow()
    expect(() =>
      checkBed([
        [0, 0],
        [1, Infinity],
        [2, 2],
      ]),
    ).toThrow()
    expect(() =>
      checkBed([
        [0, 0],
        [1, ''],
        [2, 2],
      ]),
    ).toThrow()
  })
  it('uses the plate sequence before the project sequence and selects the largest radius', () => {
    const config = {
      print_sequence: 'by object',
      extruder_clearance_radius: ['10', '25', '5'],
    }
    expect(clearance({ config })).toBe(25)
    expect(clearance({ config, plateSequence: 'By layer' })).toBe(0)
    expect(clearance({ config, plateSequence: '  BY OBJECT  ' })).toBe(25)
    expect(clearance({ config, plateSequence: '' })).toBe(25)
    expect(
      clearance({
        config: {
          print_sequence: 'by object',
          extruder_clearance_radius: 0,
          extruder_clearance_max_radius: '12.5',
        },
      }),
    ).toBe(12.5)
    expect(
      clearance({
        config: { print_sequence: 'by object', extruder_clearance_radius: [] },
      }),
    ).toBe(0)
    expect(clearance({ config: {} })).toBe(0)
    expect(
      clearance({
        config: {
          print_sequence: 'by object',
          extruder_clearance_radius: NaN,
          extruder_clearance_max_radius: 12,
        },
      }),
    ).toBeNaN()
    expect(
      clearance({
        config: {
          print_sequence: 'by object',
          extruder_clearance_radius: 'inf',
        },
      }),
    ).toBe(Infinity)
    expect(() =>
      clearance({
        config: {
          print_sequence: 'by object',
          extruder_clearance_radius: '0b10',
        },
      }),
    ).toThrow()
    expect(
      clearance({
        config: {
          print_sequence: 'by object',
          extruder_clearance_radius: ['2', 'nan'],
        },
      }),
    ).toBe(2)
    expect(() =>
      clearance({
        config: {
          print_sequence: 'by object',
          extruder_clearance_radius: ['bad'],
        },
      }),
    ).toThrow()
  })
  it('applies the short-side half-width limit with source error precedence', () => {
    const bed = [
      [0, 0],
      [100, 0],
      [100, 60],
      [0, 60],
    ] as const
    expect(usableBedSpacing({ bed, spacing: 2, clearanceMm: 8 })).toEqual({
      kind: 'usable',
      spacing: 8,
      limit: 30,
    })
    expect(usableBedSpacing({ bed, spacing: 2, clearanceMm: 30 })).toEqual({
      kind: 'clearance_large',
      clearance: 30,
      limit: 30,
    })
    expect(usableBedSpacing({ bed, spacing: 30, clearanceMm: 30 })).toEqual({
      kind: 'spacing_large',
      spacing: 30,
      limit: 30,
    })
    expect(() =>
      usableBedSpacing({ bed, spacing: -1, clearanceMm: 0 }),
    ).toThrow()
  })
})
