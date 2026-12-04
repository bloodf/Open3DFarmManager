// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  from_3mf,
  to_3mf,
  from_config,
  to_config,
} from '../../../packages/shared/src/orca-embedder/embedder-transforms'

describe('embedder transform conversion', () => {
  it('converts column-ordered 3MF values without changing units', () => {
    const matrix = [1, 4, 7, 10, 2, 5, 8, 11, 3, 6, 9, 12, 0, 0, 0, 1] as const
    expect(from_3mf('1 2 3 4 5 6 7 8 9 10 11 12')).toEqual(matrix)
    expect(to_3mf(matrix)).toBe('1 2 3 4 5 6 7 8 9 10 11 12')
    expect(from_3mf('  ')).toEqual([
      1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
    ])
  })
  it('preserves all config matrix entries and formats significant digits', () => {
    const m = from_config('1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16')
    expect(to_config(m)).toBe('1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16')
    expect(
      to_config([
        1e-5,
        1e-4,
        1e9,
        -0,
        Infinity,
        -Infinity,
        NaN,
        1.2345678912,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        1,
      ]),
    ).toBe('1e-05 0.0001 1e+09 0 inf -inf nan 1.23456789 0 0 0 0 0 0 0 1')
    expect(
      from_config('nan inf -inf 0 0 0 0 0 0 0 0 0 0 0 0 1').slice(0, 3),
    ).toEqual([NaN, Infinity, -Infinity])
  })
  it('rejects malformed numbers and incorrect lengths', () => {
    expect(() => from_3mf('1 2')).toThrow('a 3MF transform has 12 numbers')
    expect(() => from_config('')).toThrow('a config matrix has 16 numbers')
    expect(() => from_config('0x10')).toThrow('invalid float')
  })
})
