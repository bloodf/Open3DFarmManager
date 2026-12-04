// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
import { describe, expect, it, vi } from 'vitest'
import {
  ORGANIZER_MAX_COPIES,
  organizerFill,
  organizerNest,
  organizerNextSpot,
  organizerPatternFits,
  type OrganizerBBox,
  type OrganizerCopy,
  type OrganizerFillPattern,
  type OrganizerNestOps,
  type OrganizerPlacement,
  type OrganizerPrepared,
  type OrganizerShape,
  type OrganizerSpot,
} from '../../../packages/shared/src/orca-organizer/organizer-nest'

function nth<T>(xs: readonly T[], i: number): T {
  const x = xs[i]
  if (x === undefined) throw new RangeError(`missing index ${i}`)
  return x
}
const grid = <T>(rows: string, on: T, off: T): T[][] =>
  rows.split('/').map((r) => [...r].map((c) => (c === '#' ? on : off)))
const bools = (rows: string) => grid(rows, true, false)
const nums = (rows: string) => grid(rows, 1, 0)
const shape = (
  raw: string,
  kernel = raw,
  pad = 0,
  angle = 0,
): OrganizerShape => ({
  angle,
  raw: bools(raw),
  kernel: bools(kernel),
  pad,
})

type Item = { index: number; objectId: number; name: string }
const item = (index: number, objectId = index, name = `p${index}`): Item => ({
  index,
  objectId,
  name,
})

describe('organizerPatternFits (upstream _pattern_layout fits)', () => {
  const sq = shape('##/##', '###/###/###', 0)
  it('accepts a clear spot and claims the raw footprint at pad offset in a new grid', () => {
    const occ = nums('....../....../......')
    const mine = bools('....../....../......')
    const padded = shape('#', '###/###/###', 1)
    const r = organizerPatternFits(occ, mine, padded, 2, 0)
    expect(r.ok).toBe(true)
    expect(r.mine).toEqual(bools('....../...#../......'))
    expect(mine).toEqual(bools('....../....../......'))
  })
  it('rejects kernel cells on occupancy not claimed by pattern copies', () => {
    const occ = nums('..#.../....../......')
    const mine = bools('....../....../......')
    const r = organizerPatternFits(occ, mine, sq, 0, 0)
    expect(r).toEqual({ ok: false, mine })
  })
  it('ignores occupancy already owned by pattern copies', () => {
    const occ = nums('..#.../....../......')
    const mine = bools('..#.../....../......')
    const r = organizerPatternFits(occ, mine, sq, 0, 0)
    expect(r.ok).toBe(true)
    expect(r.mine).toEqual(bools('###.../##..../......'))
  })
  it('ignores occupancy outside the kernel mask and non-positive cells', () => {
    const hole = shape('#./..', '#./..')
    expect(
      organizerPatternFits(
        [
          [0, 1],
          [1, 1],
        ],
        bools('../..'),
        hole,
        0,
        0,
      ).ok,
    ).toBe(true)
    expect(
      organizerPatternFits(
        [
          [-1, NaN],
          [0, 0],
        ],
        bools('../..'),
        shape('##/##'),
        0,
        0,
      ).ok,
    ).toBe(true)
  })
  it('accepts the exact boundary and throws on regions numpy would mismatch', () => {
    const occ = nums('.../.../...')
    const mine = bools('.../.../...')
    expect(organizerPatternFits(occ, mine, sq, 0, 0).ok).toBe(true)
    expect(() => organizerPatternFits(occ, mine, sq, 1, 0)).toThrow(RangeError)
    expect(() => organizerPatternFits(occ, mine, sq, -1, 0)).toThrow(
      'does not match footprint',
    )
  })
})

describe('organizerNextSpot (upstream _fill next_spot)', () => {
  const s = shape('#')
  const spots: OrganizerSpot[] = [
    [s, 0, 0],
    [s, 1, 0],
    [s, 2, 0],
  ]
  const pattern = (
    ok: (x: number) => boolean,
  ): OrganizerFillPattern<Item, string> => ({
    lead: item(0, 7, 'lead'),
    center: 'c',
    spots,
    fits: ([, x]) => ok(x),
  })
  it('consumes rejected spots and returns the first that fits with the lead as source', () => {
    const r = organizerNextSpot(
      pattern((x) => x === 1),
      0,
      item(5, 7),
    )
    expect(r.cursor).toBe(2)
    expect(r.next).toEqual({
      source: item(0, 7, 'lead'),
      center: 'c',
      spot: spots[1],
    })
  })
  it('exhausts the iterator when nothing fits', () => {
    expect(
      organizerNextSpot(
        pattern(() => false),
        1,
        item(0, 7),
      ),
    ).toEqual({ next: null, cursor: 3 })
    expect(
      organizerNextSpot(
        pattern(() => true),
        3,
        item(0, 7),
      ),
    ).toEqual({ next: null, cursor: 3 })
  })
  it('leaves the cursor for other objects and for no pattern', () => {
    const fits = vi.fn(() => true)
    const p = { ...pattern(() => true), fits }
    expect(organizerNextSpot(p, 1, item(0, 8))).toEqual({
      next: null,
      cursor: 1,
    })
    expect(organizerNextSpot(null, 1, item(0, 7))).toEqual({
      next: null,
      cursor: 1,
    })
    expect(fits).not.toHaveBeenCalled()
  })
})

function prep(it: Item, raw = '#'): OrganizerPrepared<Item, string> {
  return { item: it, center: `c${it.index}`, shapes: [shape(raw)] }
}

describe('organizerFill (upstream _fill)', () => {
  it('round-robins one entry per object, drops objects that stop fitting and grows bbox', () => {
    const budget = new Map([
      [1, 2],
      [2, 1],
    ])
    let x = 0
    const tryPlace = vi.fn(
      (shapes: readonly OrganizerShape[], _bbox: OrganizerBBox) => {
        const id = shapes === big.shapes ? 1 : 2
        const left = budget.get(id) ?? 0
        if (left === 0) return null
        budget.set(id, left - 1)
        return [shapes[0], x++, 0] as OrganizerSpot
      },
    )
    const stamp = vi.fn(
      (spot: OrganizerSpot, bbox: OrganizerBBox): OrganizerBBox =>
        bbox === null
          ? [spot[1], 0, spot[1] + 1, 1]
          : [bbox[0], 0, spot[1] + 1, 1],
    )
    const big = prep(item(0, 1), '##')
    const dup = prep(item(1, 1), '##')
    const small = prep(item(2, 2))
    const progress = vi.fn()
    const copies = organizerFill(
      [big, dup, small],
      null,
      { tryPlace, stamp },
      { progress },
    )
    expect(copies.map((c) => [c.source.index, c.x, c.center])).toEqual([
      [0, 0, 'c0'],
      [2, 1, 'c2'],
      [0, 2, 'c0'],
    ])
    expect(stamp.mock.calls.map((c) => c[1])).toEqual([
      null,
      [0, 0, 1, 1],
      [0, 0, 2, 1],
    ])
    expect(progress.mock.calls[0]).toEqual([
      0,
      2,
      {
        text: 'Filling: 0 copies added',
        code: 'fill',
        subject: '',
        counted: false,
      },
    ])
    expect(progress.mock.calls.map((c) => c.slice(0, 2))).toEqual([
      [0, 2],
      [1, 3],
      [2, 4],
      [3, 5],
      [3, 4],
    ])
  })
  it('honours the copy limit, defaulting to MAX_COPIES, and zero/negative limits', () => {
    const ops = {
      tryPlace: (shapes: readonly OrganizerShape[]) =>
        [shapes[0], 0, 0] as OrganizerSpot,
      stamp: (_s: OrganizerSpot, b: OrganizerBBox) => b,
    }
    const a = prep(item(0, 1))
    const b = prep(item(1, 2))
    expect(
      organizerFill([a, b], null, ops, { limit: 3 }).map((c) => c.source.index),
    ).toEqual([0, 1, 0])
    expect(organizerFill([a], null, ops)).toHaveLength(ORGANIZER_MAX_COPIES)
    expect(organizerFill([a], null, ops, { limit: 0 })).toEqual([])
    expect(organizerFill([a], null, ops, { limit: -1 })).toEqual([])
    expect(organizerFill([], null, ops)).toEqual([])
  })
  it('uses pattern spots on the lead object turns before searching', () => {
    const lead = prep(item(0, 1))
    const other = prep(item(1, 2))
    const ps = shape('#', '#', 0, 90)
    const tryPlace = vi.fn((shapes: readonly OrganizerShape[]) =>
      shapes === lead.shapes ? ([shapes[0], 9, 9] as OrganizerSpot) : null,
    )
    const copies = organizerFill(
      [lead, other],
      null,
      { tryPlace, stamp: (_s, b) => b },
      {
        limit: 3,
        pattern: {
          lead: item(5, 1, 'lead'),
          center: 'pc',
          spots: [
            [ps, 1, 1],
            [ps, 2, 2],
          ],
          fits: ([, x]) => x !== 2,
        },
      },
    )
    expect(
      copies.map((c) => [c.source.name, c.x, c.y, c.center, c.shape.angle]),
    ).toEqual([
      ['lead', 1, 1, 'pc', 90],
      ['p0', 9, 9, 'c0', 0],
      ['p0', 9, 9, 'c0', 0],
    ])
    expect(tryPlace).toHaveBeenCalledTimes(3)
  })
})

describe('organizerNest (upstream nest)', () => {
  type Layout = ReturnType<OrganizerNestOps<Item, string, string>['place']>
  type Prep = readonly OrganizerPrepared<Item, string>[]
  type Placed = ReadonlyMap<number, OrganizerPlacement<string>>
  type Copies = readonly OrganizerCopy<Item, string>[]
  const at = (
    shape: OrganizerShape,
    x: number,
    y: number,
    center: string,
  ): OrganizerPlacement<string> => ({
    shape,
    x,
    y,
    center,
  })
  const k3 = shape('#', '###/###/###', 1)
  function ops(over: Partial<OrganizerNestOps<Item, string, string>> = {}) {
    const raws: Record<number, string> = { 0: '#', 1: '##', 2: '###' }
    const base: OrganizerNestOps<Item, string, string> = {
      footprintKey: (it) => `${it.objectId}`,
      shapes: vi.fn((it: Item) => [shape(raws[it.objectId] ?? '#')]),
      center: (it) => `c${it.index}`,
      place: vi.fn((prepared: Prep): Layout => ({
        placed: new Map(
          prepared.map((e, i) => [
            e.item.index,
            at(nth(e.shapes, 0), i, 0, e.center),
          ]),
        ),
        failed: [],
        bbox: [0, 0, prepared.length, 1],
        occ: 'occ',
      })),
      latticeLayout: vi.fn(() => null),
      fill: vi.fn(() => []),
      centerLayout: vi.fn(
        (placed: Placed, _bbox: OrganizerBBox, copies: Copies) => ({
          placed,
          copies,
        }),
      ),
    }
    return { ...base, ...over }
  }

  it('orders largest footprint first, stable on ties, and caches footprints per key', () => {
    const o = ops()
    const progress = vi.fn()
    const items = [
      item(0, 0, 'a'),
      item(1, 2, 'b'),
      item(2, 1, 'c'),
      item(3, 2, 'd'),
    ]
    organizerNest(items, { center: false }, o, progress)
    const order = nth(vi.mocked(o.place).mock.calls, 0)[0].map(
      (e) => e.item.index,
    )
    expect(order).toEqual([1, 3, 2, 0])
    expect(o.shapes).toHaveBeenCalledTimes(3)
    expect(progress.mock.calls).toEqual([
      [
        0,
        4,
        { text: 'Footprint a', code: 'footprint', subject: 'a', counted: true },
      ],
      [
        1,
        4,
        { text: 'Footprint b', code: 'footprint', subject: 'b', counted: true },
      ],
      [
        2,
        4,
        { text: 'Footprint c', code: 'footprint', subject: 'c', counted: true },
      ],
    ])
    expect(o.latticeLayout).not.toHaveBeenCalled()
    expect(o.centerLayout).not.toHaveBeenCalled()
  })

  it('retries once with failed parts first and keeps the retry only with fewer failures', () => {
    const items = [item(0, 0), item(1, 1), item(2, 2)]
    const calls: number[][] = []
    const results: Array<(p: OrganizerPrepared<Item, string>[]) => Layout> = [
      (p) => ({
        placed: new Map([
          [nth(p, 0).item.index, at(nth(nth(p, 0).shapes, 0), 0, 0, 'x')],
        ]),
        failed: [nth(p, 1).item, nth(p, 2).item],
        bbox: [0, 0, 1, 1],
        occ: 'first',
      }),
      (p) => ({
        placed: new Map(),
        failed: [nth(p, 2).item],
        bbox: [0, 0, 2, 1],
        occ: 'retry',
      }),
    ]
    const o = ops({
      place: vi.fn((p: Prep) => {
        calls.push(p.map((e) => e.item.index))
        return nth(results, calls.length - 1)([...p])
      }),
      latticeLayout: vi.fn(() => null),
    })
    const r = organizerNest(items, { center: false }, o)
    expect(calls).toEqual([
      [2, 1, 0],
      [1, 0, 2],
    ])
    expect(r.failed.map((i) => i.index)).toEqual([2])
    expect(o.latticeLayout).toHaveBeenCalledTimes(1)
  })

  it('keeps the first pass when the retry is no better or would repeat the same key order', () => {
    const same = [item(0, 5), item(1, 5)]
    const failing = (
      p: readonly OrganizerPrepared<Item, string>[],
    ): Layout => ({
      placed: new Map(),
      failed: [nth(p, 1).item],
      bbox: null,
      occ: 'o',
    })
    const o = ops({ place: vi.fn(failing) })
    expect(organizerNest(same, { center: false }, o).failed).toEqual([same[1]])
    expect(o.place).toHaveBeenCalledTimes(1)
    const o2 = ops({ place: vi.fn(failing) })
    const r = organizerNest([item(0, 0), item(1, 1)], { center: false }, o2)
    expect(o2.place).toHaveBeenCalledTimes(2)
    expect(r.failed.map((i) => i.index)).toEqual([0])
    expect(
      nth(vi.mocked(o2.place).mock.calls, 1)[0].map((e) => e.item.index),
    ).toEqual([0, 1])
  })

  it('takes a lattice that places more originals, or as many plus copies, else greedy fill', () => {
    const items = [item(0, 0), item(1, 0)]
    const s = shape('#')
    const copy: OrganizerCopy<Item, string> = {
      source: nth(items, 0),
      shape: s,
      x: 5,
      y: 5,
      center: 'c0',
    }
    const twoPlaced = new Map([
      [0, at(s, 0, 0, 'c0')],
      [1, at(s, 1, 0, 'c1')],
    ])
    const lattice = {
      placed: twoPlaced,
      failed: [],
      copies: [copy],
      bbox: [0, 0, 6, 6] as const,
    }
    const o = ops({ latticeLayout: vi.fn(() => lattice) })
    expect(
      organizerNest(items, { fill: true, center: false }, o).copies,
    ).toEqual([copy])
    expect(o.fill).not.toHaveBeenCalled()

    const noCopies = ops({
      latticeLayout: vi.fn(() => ({ ...lattice, copies: [] })),
      fill: vi.fn(() => [copy, copy]),
    })
    const r = organizerNest(
      items,
      { fill: true, center: false, copies: 7 },
      noCopies,
    )
    expect(r.copies).toEqual([copy, copy])
    expect(noCopies.fill).toHaveBeenCalledWith(
      expect.any(Array),
      'occ',
      [0, 0, 2, 1],
      7,
    )

    const dflt = ops()
    organizerNest(items, { fill: true, center: false }, dflt)
    expect(nth(vi.mocked(dflt.fill).mock.calls, 0)[3]).toBe(
      ORGANIZER_MAX_COPIES,
    )
  })

  it('does not greedy-fill while parts are still unplaced', () => {
    const o = ops({
      place: vi.fn((p: Prep): Layout => ({
        placed: new Map(),
        failed: p.map((e) => e.item),
        bbox: null,
        occ: 'o',
      })),
    })
    const r = organizerNest([item(0, 0)], { fill: true }, o)
    expect(r.failed).toEqual([item(0, 0)])
    expect(o.fill).not.toHaveBeenCalled()
    expect(o.centerLayout).not.toHaveBeenCalled()
  })

  it('centres by default with the pass bbox, or the kernel bbox spanning fill copies', () => {
    const o = ops()
    organizerNest([item(0, 0), item(1, 0)], {}, o)
    expect(nth(vi.mocked(o.centerLayout).mock.calls, 0)[1]).toEqual([
      0, 0, 2, 1,
    ])

    const copy: OrganizerCopy<Item, string> = {
      source: item(0, 0),
      shape: k3,
      x: 7,
      y: 4,
      center: 'c0',
    }
    const f = ops({
      fill: vi.fn(() => [copy]),
      place: vi.fn((p: Prep): Layout => ({
        placed: new Map([[nth(p, 0).item.index, at(k3, 2, 1, 'c0')]]),
        failed: [],
        bbox: [2, 1, 5, 4],
        occ: 'o',
      })),
      centerLayout: vi.fn(
        (placed: Placed, _b: OrganizerBBox, copies: Copies) => ({
          placed: new Map(placed),
          copies: copies.map((c) => ({ ...c, x: c.x + 1 })),
        }),
      ),
    })
    const r = organizerNest([item(0, 0)], { fill: true }, f)
    expect(nth(vi.mocked(f.centerLayout).mock.calls, 0)[1]).toEqual([
      2, 1, 10, 7,
    ])
    expect(nth(r.copies, 0).x).toBe(8)
  })

  it('rejects items without footprints and handles no items', () => {
    expect(() =>
      organizerNest([item(0)], {}, ops({ shapes: () => [] })),
    ).toThrow('Item has no footprints')
    const o = ops()
    const r = organizerNest([], {}, o)
    expect(r.placed.size).toBe(0)
    expect(o.centerLayout).not.toHaveBeenCalled()
  })
})
