// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
import { describe, expect, it } from 'vitest'
import fixtures from '../../../third_party/orca-ports/organizer-round-robin-fill/fixtures.json'
import {
  organizerRoundRobinFill,
  type FillInput,
} from '../../../packages/shared/src/orca-organizer/organizer-round-robin-fill'

const limits = { cells: 1000, copies: 100, work: 100000 }
const base: FillInput = {
  prepared: [
    {
      objectId: 'a',
      center: [0, 0],
      shapes: [{ id: 'a', raw: [[1]], kernel: [[1]], pad: 0 }],
    },
  ],
  occupancy: [[0, 0]],
  bbox: null,
  copies: 2,
  failedOriginals: [],
  limits,
}
describe('Python _fill literal reference', () => {
  for (const fixture of fixtures) {
    it(fixture.name, () => {
      const input: FillInput = {
        occupancy: fixture.occupancy,
        copies: fixture.copies,
        prepared: fixture.prepared.map((p) => ({
          ...p,
          center: [p.center[0]!, p.center[1]!],
        })),
        bbox: fixture.bbox
          ? [
              fixture.bbox[0]!,
              fixture.bbox[1]!,
              fixture.bbox[2]!,
              fixture.bbox[3]!,
            ]
          : null,
        failedOriginals: [],
        limits,
      }
      if (fixture.name === 'pattern')
        input.pattern = {
          lead: input.prepared[0]!,
          spots: [0, 2].map((x) => ({
            shape: input.prepared[0]!.shapes[0]!,
            x,
            y: 0,
          })),
        }
      const original = structuredClone(input)
      const result = organizerRoundRobinFill(input)
      expect(result.status).toBe('success')
      if (result.status !== 'success') throw new Error(result.reason)
      expect(result.copies.map((c) => ({ ...c, shape: c.shape.id }))).toEqual(
        fixture.expectedCopies,
      )
      expect(result.occupancy).toEqual(fixture.expectedOccupancy)
      expect(result.bbox).toEqual(fixture.expectedBbox)
      expect(input).toEqual(original)
    })
  }
  it('refuses exhausted work without partial success', () => {
    expect(
      organizerRoundRobinFill({ ...base, limits: { ...limits, work: 0 } }),
    ).toEqual({ status: 'refused', reason: 'work-limit', work: 0 })
  })
  it('enforces finite copy and cell capacity before placement', () => {
    expect(
      organizerRoundRobinFill({ ...base, limits: { ...limits, copies: 1 } }),
    ).toEqual({ status: 'refused', reason: 'copy-limit', work: 0 })
    expect(
      organizerRoundRobinFill({ ...base, limits: { ...limits, cells: 1 } }),
    ).toEqual({ status: 'refused', reason: 'cell-limit', work: 0 })
    expect(organizerRoundRobinFill({ ...base, copies: Infinity })).toEqual({
      status: 'refused',
      reason: 'invalid-input',
      work: 0,
    })
  })
  it('refuses non-finite limits before traversing masks', () => {
    expect(
      organizerRoundRobinFill({ ...base, limits: { ...limits, cells: NaN } }),
    ).toEqual({ status: 'refused', reason: 'invalid-input', work: 0 })
  })
  it('guards nest fallback when originals failed', () => {
    expect(
      organizerRoundRobinFill({ ...base, failedOriginals: ['a'] }),
    ).toEqual({ status: 'refused', reason: 'failed-originals', work: 0 })
  })
})
