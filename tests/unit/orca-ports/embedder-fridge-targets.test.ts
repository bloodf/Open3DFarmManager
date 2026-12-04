// SPDX-License-Identifier: GPL-3.0
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  fridgeTargets,
  requiredFridgeMagnets,
  type FridgeTriangle,
} from '../../../packages/shared/src/orca-embedder/embedder-fridge-targets.ts'

const insert = { shape: 'disc', l: 6, w: 6, t: 3 } as const
const load = { volumeMm3: 100000, zComMm: 20, spanMm: 50, insert, coverMm: 1 }
const rectangle = (w: number, h: number): FridgeTriangle[] => [
  {
    corners: [
      [0, 0, 0],
      [w, 0, 0],
      [w, h, 0],
    ],
    areaMm2: (w * h) / 2,
  },
  {
    corners: [
      [0, 0, 0],
      [w, h, 0],
      [0, h, 0],
    ],
    areaMm2: (w * h) / 2,
  },
]
const targets = { downTris: rectangle(100, 60), insert, xyClearance: 0.2 }

describe('pinned pocket.py fridge source parity', () => {
  it('uses block area, material density, infill and grade/surface factors', () => {
    const [count, hold, required] = requiredFridgeMagnets({
      ...load,
      insert: { shape: 'block', l: 10, w: 5, t: 2 },
      infillPct: 100,
      grade: 'N52',
      surface: 'stainless',
      densityGcm3: 1.27,
    })
    expect(count).toBe(8)
    expect(hold).toBeCloseTo(0.4788388732896583, 14)
    expect(required).toBeCloseTo(3.73761, 14)
  })
  it('caps automatic counts at footprint capacity and handles a narrow footprint', () => {
    expect(
      fridgeTargets({
        ...targets,
        downTris: rectangle(25, 25),
        neededCount: 7,
      }),
    ).toEqual([
      [5.459999999999999, 5.459999999999999],
      [19.54, 5.459999999999999],
      [5.459999999999999, 19.54],
      [19.54, 19.54],
    ])
    expect(fridgeTargets({ ...targets, downTris: rectangle(40, 10) })).toEqual([
      [8.799999999999999, 5],
      [31.200000000000003, 5],
    ])
  })
  it('preserves force units, count rounding, and unknown-name defaults', () => {
    for (const options of [
      load,
      { ...load, grade: 'unknown', surface: 'unknown' },
      { ...load, grade: 'constructor', surface: '__proto__' },
    ]) {
      const [count, hold, required] = requiredFridgeMagnets(options)
      expect(count).toBe(2)
      expect(hold).toBeCloseTo(0.7386738249829085, 14)
      expect(required).toBeCloseTo(1.2772620000000001, 14)
    }
    const [count, hold, required] = requiredFridgeMagnets({
      ...load,
      grade: 'ferrite',
      surface: 'board',
    })
    expect(count).toBe(37)
    expect(hold).toBeCloseTo(0.0354563435991796, 14)
    expect(required).toBeCloseTo(1.2772620000000001, 14)
  })
  it('clamps negative volume and cover as upstream does', () => {
    const result = requiredFridgeMagnets({ ...load, volumeMm3: -1 })
    expect(result[0]).toBe(1)
    expect(result[1]).toBeCloseTo(0.7386738249829085, 14)
    expect(result[2]).toBe(0)
    const uncovered = requiredFridgeMagnets({ ...load, coverMm: -2 })
    expect(uncovered[0]).toBe(1)
    expect(uncovered[1]).toBeCloseTo(1.6399135622347463, 14)
  })
  it('returns row-major automatic targets and rounds a prime requirement up', () => {
    expect(fridgeTargets(targets)).toEqual([
      [21.999999999999996, 13.2],
      [78, 13.2],
      [21.999999999999996, 46.8],
      [78, 46.8],
    ])
    expect(
      fridgeTargets({ ...targets, rawCount: null, neededCount: 5 }),
    ).toEqual([
      [21.999999999999996, 13.2],
      [50, 13.2],
      [78, 13.2],
      [21.999999999999996, 46.8],
      [50, 46.8],
      [78, 46.8],
    ])
  })
  it('preserves both special triangular arrangements', () => {
    expect(fridgeTargets({ ...targets, rawCount: 3 })).toEqual([
      [21.999999999999996, 15.72],
      [78, 15.72],
      [50, 45.120000000000005],
    ])
    expect(
      fridgeTargets({ ...targets, downTris: rectangle(60, 100), rawCount: 3 }),
    ).toEqual([
      [15.72, 21.999999999999996],
      [15.72, 78],
      [45.120000000000005, 50],
    ])
  })
  it('preserves tiny-footprint, degenerate, truncated and nonpositive count behavior', () => {
    expect(fridgeTargets({ ...targets, downTris: rectangle(10, 10) })).toEqual([
      [5, 5],
    ])
    expect(fridgeTargets({ ...targets, downTris: rectangle(0, 0) })).toEqual([
      [0, 0],
    ])
    for (const rawCount of [0, -2, 1.9])
      expect(fridgeTargets({ ...targets, rawCount })).toEqual([[50, 30]])
    expect(fridgeTargets({ ...targets, rawCount: 7 })).toEqual([
      [7.759999999999991, 30],
      [21.839999999999996, 30],
      [35.92, 30],
      [50, 30],
      [64.08000000000001, 30],
      [78.16000000000001, 30],
      [92.24000000000001, 30],
    ])
  })
  it('rejects invalid and unbounded inputs at the typed API boundary', () => {
    expect(() => fridgeTargets({ ...targets, downTris: [] })).toThrow(
      RangeError,
    )
    expect(() => fridgeTargets({ ...targets, rawCount: Infinity })).toThrow(
      RangeError,
    )
    expect(() => fridgeTargets({ ...targets, rawCount: 10001 })).toThrow(
      RangeError,
    )
    expect(() =>
      fridgeTargets({ ...targets, downTris: rectangle(1e8, 1e8) }),
    ).toThrow(RangeError)
    expect(() => fridgeTargets({ ...targets, spread: NaN })).toThrow(RangeError)
    expect(() => requiredFridgeMagnets({ ...load, coverMm: NaN })).toThrow(
      RangeError,
    )
    expect(() =>
      requiredFridgeMagnets({ ...load, insert: { ...insert, t: 0 } }),
    ).toThrow(RangeError)
  })
})
