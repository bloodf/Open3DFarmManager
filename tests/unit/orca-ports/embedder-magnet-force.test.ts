// SPDX-License-Identifier: GPL-3.0
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  filamentDensity,
  magnetPullN,
  magnetShearHoldN,
  requiredHoldN,
} from '../../../packages/shared/src/orca-embedder/embedder-magnet-force.ts'

const disc = { shape: 'disc', l: 10, w: 10, t: 3 } as const
const block = { shape: 'block', l: 10, w: 5, t: 2 } as const

describe('pinned pocket.py magnet force parity', () => {
  it('uses density boundaries, first settings and material fallback', () => {
    expect(filamentDensity([' 0.2 ', '5'], 'PETG')).toBe(0.2)
    expect(filamentDensity('10', 'PLA')).toBe(10)
    expect(filamentDensity('0.199', 'petg-cf')).toBe(1.27)
    expect(filamentDensity('10.01', [' nylon natural '])).toBe(1.14)
    expect(filamentDensity('invalid', 'unknown', 2)).toBe(2)
    expect(filamentDensity([], [])).toBe(1.24)
    expect(filamentDensity('0x1', 'ABS')).toBe(1.04)
  })
  it('matches disc and block pull and shear in newtons', () => {
    expect(magnetPullN(disc, 0)).toBeCloseTo(11.527686642063063, 13)
    expect(magnetShearHoldN(disc, 0)).toBeCloseTo(2.536091061253874, 13)
    expect(magnetPullN(block, 0.5, 'N52', 'stainless')).toBeCloseTo(
      2.8548045576056458,
      13,
    )
    expect(magnetShearHoldN(block, 0.5, 'N52', 'stainless')).toBeCloseTo(
      0.628057002673242,
      13,
    )
    expect(magnetPullN(disc, -1, 'unknown', 'unknown')).toBeCloseTo(
      11.527686642063063,
      13,
    )
  })
  it('clamps fill, volume, density and peel according to the source', () => {
    expect(requiredHoldN(100000, 20, 100)).toBeCloseTo(1.1708235000000002, 13)
    expect(requiredHoldN(-1, -1, 0)).toBe(0)
    expect(requiredHoldN(100000, 0, 10, -100, 0)).toBeCloseTo(0.073575, 13)
    expect(requiredHoldN(100000, 0, 10, 1000, 1)).toBeCloseTo(2.4525, 13)
    expect(() => magnetPullN({ ...disc, l: 0 }, 0)).toThrow(RangeError)
    expect(() => requiredHoldN(Infinity, 0, 1)).toThrow(RangeError)
  })
})
