// SPDX-License-Identifier: GPL-3.0-or-later
// Source-derived oracle cases: see third_party/orca-ports/organizer-lattice-pattern.
import { describe, expect, it } from 'vitest'
import patternFixtures from '../../../third_party/orca-ports/organizer-lattice-pattern/pattern-fixtures.json'
import fixtures from '../../../third_party/orca-ports/organizer-lattice-pattern/fixtures.json'
import {
  organizerLatticeLayout,
  organizerPatternLayout,
  organizerSelectPatternLayout,
  type OrganizerLatticeRequest,
} from '../../../packages/shared/src/orca-organizer/organizer-lattice-pattern'

const base: OrganizerLatticeRequest = {
  prepared: [0, 1].map((index) => ({
    index,
    objectId: 'a',
    footprint: 'a',
    currentAngle: 0,
    center: [0, 0],
    shapes: [{ angle: 0, width: 1, height: 1, pad: 0 }],
  })),
  blocked: Array.from({ length: 4 }, () => Array<boolean>(4).fill(false)),
  step: 90,
  fill: false,
  copies: 0,
}

describe('source-derived rectangular organizer lattice layouts', () => {
  for (const fixture of fixtures)
    it(fixture.name, () => {
      const request: OrganizerLatticeRequest = {
        ...fixture.request,
        prepared: fixture.request.prepared.map((item) => ({
          ...item,
          center: [item.center[0]!, item.center[1]!],
        })),
      }
      expect(organizerLatticeLayout(request)).toEqual(fixture.expected)
    })

  for (const fixture of patternFixtures)
    it(fixture.name, () => {
      const request = {
        ...fixture.request,
        prepared: fixture.request.prepared.map((item) => ({
          ...item,
          center: [item.center[0]!, item.center[1]!] as const,
        })),
      }
      expect(organizerSelectPatternLayout(request)).toEqual(fixture.expected)
      if (request.patterns.length === 1)
        expect(organizerPatternLayout(request)).toEqual(fixture.expected)
    })

  it('declines a single original and large kernels like the source', () => {
    expect(
      organizerLatticeLayout({ ...base, prepared: base.prepared.slice(0, 1) }),
    ).toEqual({ status: 'unavailable' })
    expect(organizerLatticeLayout({ ...base, blocked: [[false]] })).toEqual({
      status: 'unavailable',
    })
  })

  it('refuses callbacks and unsupported geometry without mutating inputs', () => {
    const before = structuredClone(base)
    const callbackRequest = { ...base, progress: () => 0 }
    expect(organizerLatticeLayout(callbackRequest)).toEqual({
      status: 'refused',
      reason: 'unsupported request field or callback',
    })
    expect(
      organizerLatticeLayout({
        ...base,
        prepared: base.prepared.map((item) => ({
          ...item,
          shapes: [{ ...item.shapes[0]!, raw: [[true]] }],
        })),
      }),
    ).toEqual({
      status: 'refused',
      reason:
        'only filled rectangular coarse shapes up to 8 cells and pad 0..2 are supported',
    })
    expect(base).toEqual(before)
  })

  it('refuses missing, malformed and excessive inputs', () => {
    expect(organizerLatticeLayout(undefined!)).toEqual({
      status: 'refused',
      reason: 'missing request',
    })
    expect(organizerLatticeLayout({ ...base, copies: 129 })).toEqual({
      status: 'refused',
      reason: 'invalid parameters or copies outside 0..128',
    })
    expect(
      organizerLatticeLayout({ ...base, blocked: [[false], [false, false]] }),
    ).toEqual({ status: 'refused', reason: 'invalid rectangular boolean grid' })
    expect(organizerLatticeLayout({ ...base, prepared: [] })).toEqual({
      status: 'refused',
      reason: 'prepared count must be 1..32',
    })
    expect(organizerLatticeLayout({ ...base, copies: -1 })).toEqual({
      status: 'refused',
      reason: 'invalid parameters or copies outside 0..128',
    })
    expect(organizerLatticeLayout({ ...base, copies: 1.5 })).toEqual({
      status: 'refused',
      reason: 'invalid parameters or copies outside 0..128',
    })
    expect(organizerLatticeLayout({ ...base, copies: undefined! })).toEqual({
      status: 'refused',
      reason: 'invalid parameters or copies outside 0..128',
    })
    expect(
      organizerLatticeLayout({
        ...base,
        prepared: base.prepared.map((item) => ({ ...item, shapes: [] })),
      }),
    ).toEqual({ status: 'refused', reason: 'shape count must be 1..8' })
    expect(
      organizerLatticeLayout({
        ...base,
        prepared: base.prepared.map((item) => ({
          ...item,
          shapes: [
            { angle: 0, width: 1, height: 1, pad: 0 },
            { angle: 180, width: 2, height: 1, pad: 0 },
          ],
        })),
      }),
    ).toEqual({
      status: 'refused',
      reason: 'asymmetric half-turn twins are unsupported',
    })
    expect(
      organizerLatticeLayout({
        ...base,
        prepared: base.prepared.map((item) => ({
          ...item,
          shapes: [
            { angle: 0, width: 1, height: 1, pad: 0 },
            { angle: 360, width: 1, height: 1, pad: 0 },
          ],
        })),
      }),
    ).toEqual({ status: 'refused', reason: 'duplicate rotation variants' })
    expect(
      organizerLatticeLayout({
        ...base,
        prepared: [base.prepared[0]!, base.prepared[0]!],
      }),
    ).toEqual({ status: 'refused', reason: 'invalid item identity or center' })
  })

  it('refuses sparse collections and null nested entries', () => {
    const sparseRows = base.blocked.map((row) => [...row])
    Reflect.deleteProperty(sparseRows, 1)
    expect(organizerLatticeLayout({ ...base, blocked: sparseRows })).toEqual({
      status: 'refused',
      reason: 'invalid rectangular boolean grid',
    })
    expect(
      organizerLatticeLayout({ ...base, blocked: [Array<boolean>(4)] }),
    ).toEqual({ status: 'refused', reason: 'invalid rectangular boolean grid' })
    const center: [number, number] = [0, 0]
    Reflect.deleteProperty(center, 1)
    expect(
      organizerLatticeLayout({
        ...base,
        prepared: base.prepared.map((item) => ({ ...item, center })),
      }),
    ).toEqual({ status: 'refused', reason: 'invalid item identity or center' })
    const prepared = base.prepared.slice()
    Reflect.deleteProperty(prepared, 0)
    expect(organizerLatticeLayout({ ...base, prepared })).toEqual({
      status: 'refused',
      reason: 'unsupported item geometry or callback',
    })
    const shapes = base.prepared[0]!.shapes.slice()
    Reflect.deleteProperty(shapes, 0)
    expect(
      organizerLatticeLayout({
        ...base,
        prepared: base.prepared.map((item) => ({ ...item, shapes })),
      }),
    ).toEqual({
      status: 'refused',
      reason:
        'only filled rectangular coarse shapes up to 8 cells and pad 0..2 are supported',
    })
    expect(organizerLatticeLayout({ ...base, prepared: [null!] })).toEqual({
      status: 'refused',
      reason: 'unsupported item geometry or callback',
    })
    expect(
      organizerLatticeLayout({
        ...base,
        prepared: base.prepared.map((item) => ({ ...item, shapes: [null!] })),
      }),
    ).toEqual({
      status: 'refused',
      reason:
        'only filled rectangular coarse shapes up to 8 cells and pad 0..2 are supported',
    })
    const patterns = [[]]
    Reflect.deleteProperty(patterns, 0)
    const request = { ...base, group: [0, 1], patterns }
    expect(organizerSelectPatternLayout(request)).toEqual({
      status: 'refused',
      reason: 'pattern spot count exceeds 128',
    })
    const spots = Array<{ shapeIndex: number; x: number; y: number }>(1)
    expect(organizerPatternLayout({ ...request, patterns: [spots] })).toEqual({
      status: 'refused',
      reason: 'invalid pattern spot',
    })
    expect(organizerPatternLayout({ ...request, patterns: [[null!]] })).toEqual(
      { status: 'refused', reason: 'invalid pattern spot' },
    )
    const group = [0, 1]
    Reflect.deleteProperty(group, 0)
    expect(
      organizerSelectPatternLayout({ ...request, group, patterns: [[]] }),
    ).toEqual({
      status: 'refused',
      reason: 'missing or nonidentical group item',
    })
  })

  it('uses prototype-looking identifiers as ordinary group keys', () => {
    expect(
      organizerLatticeLayout({
        ...base,
        prepared: base.prepared.map((item) => ({
          ...item,
          objectId: '__proto__',
          footprint: 'constructor',
        })),
      }),
    ).toEqual(fixtures[0]!.expected)
  })

  it('refuses exhausted work with no partial placement result', () => {
    expect(
      organizerLatticeLayout({
        ...base,
        blocked: Array.from({ length: 32 }, () =>
          Array<boolean>(32).fill(false),
        ),
        step: 15,
        prepared: base.prepared.map((item) => ({
          ...item,
          shapes: Array.from({ length: 8 }, (_, i) => ({
            angle: i * 15,
            width: 8,
            height: 8,
            pad: 2,
          })),
        })),
      }),
    ).toEqual({ status: 'refused', reason: 'work limit exceeded' })
  })

  it('validates explicit pattern references, bounds and spacing', () => {
    const request = {
      ...base,
      group: [0, 1],
      patterns: [[{ shapeIndex: 0, x: 0, y: 0 }]],
    }
    expect(organizerPatternLayout({ ...request, patterns: [] })).toEqual({
      status: 'refused',
      reason: 'one pattern required',
    })
    expect(
      organizerPatternLayout({
        ...request,
        patterns: [[{ shapeIndex: 1, x: 0, y: 0 }]],
      }),
    ).toEqual({
      status: 'refused',
      reason: 'pattern spot or shape outside bounds',
    })
    expect(
      organizerPatternLayout({
        ...request,
        patterns: [[{ shapeIndex: 0, x: 4, y: 0 }]],
      }),
    ).toEqual({
      status: 'refused',
      reason: 'pattern spot or shape outside bounds',
    })
    expect(
      organizerPatternLayout({
        ...request,
        patterns: [
          [
            { shapeIndex: 0, x: 0, y: 0 },
            { shapeIndex: 0, x: 0, y: 0 },
          ],
        ],
      }),
    ).toEqual({
      status: 'refused',
      reason: 'pattern violates collision spacing',
    })
    expect(organizerSelectPatternLayout({ ...request, group: [99] })).toEqual({
      status: 'refused',
      reason: 'missing or nonidentical group item',
    })
  })
})
