// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
import { describe, expect, it } from 'vitest'
import {
  plateOrigin,
  perPlate,
} from '../../../packages/shared/src/orca-organizer/organizer-plate-origin'

describe('organizer plate grid', () => {
  it('uses the square-root column count and 20% bed gap', () => {
    expect(plateOrigin(1, 5, 200, 100)).toEqual([0, -0])
    expect(plateOrigin(3, 5, 200, 100)).toEqual([480, -0])
    expect(plateOrigin(4, 5, 200, 100)).toEqual([0, -120])
    expect(plateOrigin(0, 5, 200, 100)).toEqual([480, 120])
    expect(plateOrigin(2, 0, 10, 20)).toEqual([0, -24])
    expect(() => plateOrigin(1, -1, 1, 1)).toThrow(RangeError)
  })
})

describe('organizer per-plate values', () => {
  it('filters missing values, selects a plate, and falls back to the first', () => {
    const config = { x: [null, '', '12.5', -3, 0] }
    expect(perPlate(config, 'x', 1)).toBe(12.5)
    expect(perPlate(config, 'x', 2)).toBe(-3)
    expect(perPlate(config, 'x', 3)).toBe(0)
    expect(perPlate(config, 'x', 4)).toBe(12.5)
    expect(perPlate(config, 'x', 0)).toBe(0)
    expect(perPlate({ x: '1_000.5' }, 'x', 1)).toBe(1000.5)
    expect(perPlate({}, 'x', 1)).toBeNull()
    expect(perPlate({ x: [null, ''] }, 'x', 1)).toBeNull()
  })
  it('rejects non-finite and malformed selected values', () => {
    for (const value of [true, 'NaN', 'inf', ' ', '1__0', {}, Infinity]) {
      expect(() => perPlate({ x: value }, 'x', 1)).toThrow(RangeError)
    }
    expect(() => perPlate({ x: [1] }, 'x', -1)).toThrow(RangeError)
  })
})
