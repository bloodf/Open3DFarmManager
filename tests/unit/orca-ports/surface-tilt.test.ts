// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  tilt,
  triangle_normal,
} from '../../../packages/shared/src/orca-embedder/surface-tilt'

describe('surface tilt', () => {
  it('computes a unit normal using triangle winding', () => {
    expect(triangle_normal([0, 0, 2], [2, 0, 2], [0, 3, 2])).toEqual([0, 0, 1])
    expect(triangle_normal([0, 0, 2], [0, 3, 2], [2, 0, 2])).toEqual([0, 0, -1])
    expect(() => triangle_normal([0, 0, 0], [1, 1, 1], [2, 2, 2])).toThrow(
      'zero-length vector',
    )
  })

  it('classifies both orientations and rejects a zero normal', () => {
    expect(tilt([0, 0, -4])).toBe('flat')
    expect(tilt([5, 0, 0])).toBe('side')
    expect(tilt([1, 0, 1])).toBe('tilted')
    expect(() => tilt([0, 0, 0])).toThrow('zero-length vector')
    expect(tilt([NaN, 0, 0])).toBe('tilted')
  })

  it('includes the five-degree boundaries on both sides of the plane', () => {
    const radians = (degrees: number) => (degrees * Math.PI) / 180
    const normal = (degrees: number): [number, number, number] => [
      Math.sin(radians(degrees)),
      0,
      Math.cos(radians(degrees)),
    ]
    expect(tilt(normal(5))).toBe('flat')
    expect(tilt(normal(5.001))).toBe('tilted')
    expect(tilt(normal(84.999))).toBe('tilted')
    expect(tilt(normal(85))).toBe('side')
    expect(tilt(normal(95))).toBe('tilted')
    expect(tilt(normal(175))).toBe('flat')
  })
})
