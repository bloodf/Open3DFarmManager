// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  default_shape,
  fit,
  hexagon_turned,
  vent_radius,
} from '../../../packages/shared/src/orca-embedder/embedder-fit'

describe('embedder pocket fit', () => {
  it('matches pinned Python fixtures for defaults and fits', () => {
    const disc = { shape: 'disc', l: 10, w: 10 }
    const block = { shape: 'block', l: 10, w: 4 }
    expect(default_shape(disc)).toBe('hexagon')
    expect(default_shape({ ...block, shape: 'unknown' })).toBe('rectangle')
    expect(fit(disc, 'circle', 0.2)).toEqual([10.4, 10.4])
    expect(fit(disc, 'hexagon', 0.2)).toEqual([10.4, 10.4])
    expect(fit(block, 'circle', 0)[0]).toBeCloseTo(10.770329614269007, 14)
    expect(fit(block, 'hexagon', 0)).toEqual([10, 10])
    expect(fit(block, 'square', 0)).toEqual([10, 10])
    expect(fit(block, 'unknown', -3)).toEqual([4, -2])
    expect(fit(block, 'rectangle', 0)).toEqual([10, 4])
  })

  it('matches orientation and vent boundaries', () => {
    expect(hexagon_turned({ shape: 'disc', l: 10, w: 4 }, 0)).toBe(false)
    expect(hexagon_turned({ shape: 'block', l: 10, w: 4 }, 0)).toBe(true)
    expect(hexagon_turned({ shape: 'block', l: 4, w: 10 }, 0)).toBe(false)
    expect(hexagon_turned({ shape: 'unknown', l: 0, w: 0 }, 0)).toBe(false)
    expect(vent_radius(10, 3)).toBe(0.5)
    expect(vent_radius(1, 2)).toBe(0.45)
    expect(vent_radius(0, 2)).toBe(0)
    expect(vent_radius(-2, 3)).toBe(-0.9)
  })
})
