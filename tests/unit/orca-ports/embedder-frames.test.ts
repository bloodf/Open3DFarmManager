// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  frame,
  normalize,
  rigid_z,
} from '../../../packages/shared/src/orca-embedder/embedder-frames'

describe('embedder frames', () => {
  it('normalizes vectors and rejects the upstream near-zero threshold', () => {
    expect(normalize([3, 4, 0])).toEqual([0.6, 0.8, 0])
    expect(normalize([1e-12, 0, 0])).toEqual([1, 0, 0])
    expect(() => normalize([0, 0, 0])).toThrow('zero-length vector')
    expect(() => normalize([0.999e-12, 0, 0])).toThrow('zero-length vector')
  })

  it('places a vertical frame and rotates its local axes', () => {
    const m = frame([2, 3, 4], [0, 0, 2], 90)
    const expected = [0, -1, 0, 2, 1, 0, 0, 3, 0, 0, 1, 4, 0, 0, 0, 1]
    m.forEach((value, i) => expect(value).toBeCloseTo(expected[i]!, 12))
    expect(rigid_z(m)).toBe(true)
  })

  it('uses the alternate helper for a horizontal axis', () => {
    expect(frame([1, 2, 3], [1, 0, 0], 0)).toEqual([
      0, 0, 1, 1, 1, 0, 0, 2, 0, 1, 0, 3, 0, 0, 0, 1,
    ])
    expect(() => frame([0, 0, 0], [0, 0, 0], 0)).toThrow('zero-length vector')
  })

  it('matches the helper threshold and nonfinite normalization behavior', () => {
    const m = frame([0, 0, 0], [0.9, Math.sqrt(0.19), 0], 0)
    expect(m[0]).toBeCloseTo(-0.43588989435406733, 14)
    expect(m[4]).toBeCloseTo(0.9, 14)
    expect(m[9]).toBe(1)
    expect(normalize([1e308, 1e308, 0])).toEqual([0, 0, 0])
    expect(normalize([NaN, 0, 0])).toEqual([NaN, NaN, NaN])
    expect(frame([0, 0, 0], [0, 0, 1], 1e308)[0]).toBeCloseTo(
      -0.2392127917195601,
      14,
    )
    expect(() => frame([0, 0, 0], [0, 0, 1], Infinity)).toThrow(
      'math domain error',
    )
    expect(frame([0, 0, 0], [0, 0, 1], NaN)[0]).toBeNaN()
  })

  it('ignores translation and the bottom row, even when they are nonfinite', () => {
    const m = [
      1,
      0,
      0,
      NaN,
      0,
      1,
      0,
      Infinity,
      0,
      0,
      1,
      -Infinity,
      NaN,
      2,
      3,
      0,
    ] as const
    expect(rigid_z(m)).toBe(true)
    expect(rigid_z(m, 0)).toBe(false)
    expect(rigid_z(m, -1)).toBe(false)
  })

  it('rejects scale, mirror and tilt with a strict tolerance', () => {
    expect(rigid_z([1, 0, 0, 5, 0, 1, 0, 6, 0, 0, 1, 7, 0, 0, 0, 1])).toBe(true)
    expect(rigid_z([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])).toBe(
      false,
    )
    expect(rigid_z([-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])).toBe(
      false,
    )
    expect(rigid_z([1, 0, 1e-6, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])).toBe(
      false,
    )
    expect(
      rigid_z([1, 0, 1e-6, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 2e-6),
    ).toBe(true)
  })
})
