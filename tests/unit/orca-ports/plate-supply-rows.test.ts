import { describe, expect, it } from 'vitest'
import {
  checkGroup,
  groupSlots,
  type PlateSlot,
} from '../../../packages/shared/src/orca-spooler/plate-material-groups'
import {
  fmtGrams,
  plateRows,
  plateSpools,
  type PlateCheckResult,
} from '../../../packages/shared/src/orca-spooler/plate-supply-rows'

const slot = (n: number, grams: number): PlateSlot => ({
  n,
  grams,
  preset: 'Bambu PLA Basic @BBL X1C',
  vendor: 'Bambu',
  material: 'PLA',
  colour: '#FF0000',
})
const spool = (id: number, weight: number) => ({
  id,
  remaining_weight: weight,
  initial_weight: 1000,
  filament: {
    name: 'PLA Basic Red',
    material: 'PLA',
    color_hex: 'FF0000',
    vendor: { name: 'Bambu' },
  },
})
const base = (over: Partial<PlateCheckResult>): PlateCheckResult => ({
  slot: slot(1, 100),
  slots: [1],
  need: 100,
  pool: 1,
  matches: 1,
  status: 'ok',
  ids: [7],
  have: 400,
  worst: 400,
  total: 1000,
  ...over,
})

describe('Spooler plate supply rows', () => {
  it('fmtGrams rounds halves up and switches to kg at 1000 g', () => {
    expect(fmtGrams(296.15)).toBe('296.2 g')
    expect(fmtGrams(0)).toBe('0.0 g')
    expect(fmtGrams(999.9)).toBe('999.9 g')
    expect(fmtGrams(1000)).toBe('1.00 kg')
    expect(fmtGrams(1234.5)).toBe('1.23 kg')
  })

  it('plateSpools keeps active spools of a good read and refuses failed or malformed reads', () => {
    expect(
      plateSpools({
        ok: true,
        spools: [{ id: 1 }, { id: 2, archived: true }, 'x', null, [1]],
      }),
    ).toEqual([{ id: 1 }])
    expect(plateSpools({ ok: false, spools: [{ id: 1 }] })).toBeNull()
    expect(plateSpools({ ok: true })).toBeNull()
    expect(plateSpools({ ok: true, spools: {} })).toBeNull()
    expect(plateSpools(null)).toBeNull()
  })

  it('builds a single-slot ok row preserving material, amount and spool ids', () => {
    expect(
      plateRows([base({ name: 'PLA Basic Red', spool_colour: 'FF0000' })]),
    ).toEqual([
      {
        slots: 'Slot 1',
        first: 1,
        name: 'PLA Basic Red',
        meta: 'Bambu',
        colour: '#FF0000',
        status: 'ok',
        headline: 'Quantity OK',
        detail: '100.0 g needed · leaves 300.0 g',
        fill: 0.4,
        need_pct: 0.1,
        spool_colour: 'FF0000',
        ids: [7],
        material: 'PLA',
        need_grams: 100,
      },
    ])
  })

  it('covers each status headline and detail literally', () => {
    const rows = plateRows([
      base({ matches: 2, worst: 150 }),
      base({
        status: 'mixed',
        pool: 2,
        matches: 3,
        slots: [2, 4],
        have: 900,
        worst: 90,
      }),
      base({ status: 'barely', have: 105 }),
      base({ status: 'short', have: 40 }),
      base({ status: 'short', pool: 2, matches: 2, slots: [3, 1], have: 60 }),
      base({ status: 'mixed', matches: 2, have: 300, worst: 50 }),
    ])
    expect(rows.map((r) => [r.headline, r.detail])).toEqual([
      [
        'Quantity OK',
        '100.0 g needed · every matching spool has at least 150.0 g',
      ],
      [
        'Check the spools',
        '100.0 g needed · matching spools hold 90.0 g to 900.0 g',
      ],
      ['Barely enough', '100.0 g needed · 105.0 g left'],
      ['Not enough', '100.0 g needed · 40.0 g left'],
      ['Not enough', '100.0 g needed · 60.0 g across 2 spools'],
      [
        'Check the spool',
        '100.0 g needed · matching spools hold 50.0 g to 300.0 g',
      ],
    ])
    expect(rows[1]).toMatchObject({
      slots: 'Slots 2 + 4',
      first: 2,
      meta: 'Bambu · 2 slots, pooled',
    })
    expect(rows[4]?.first).toBe(1)
  })

  it('unknown rows fall back to preset, then vendor and material, and to need as scale', () => {
    const [one, many, bare] = plateRows([
      base({
        status: 'unknown',
        matches: 0,
        ids: [],
        have: undefined,
        worst: undefined,
        total: undefined,
      }),
      base({
        status: 'unknown',
        slots: [1, 2],
        pool: 2,
        matches: 0,
        ids: [],
        total: undefined,
        have: undefined,
      }),
      base({
        status: 'unknown',
        slot: { ...slot(1, 100), preset: ' @BBL', vendor: '' },
        matches: 0,
        ids: [],
        have: undefined,
        total: undefined,
      }),
    ])
    expect(one).toMatchObject({
      name: 'Bambu PLA Basic',
      headline: 'Not checked',
      detail: 'no spool found for this slot',
      fill: 0,
      need_pct: 1,
      spool_colour: '#FF0000',
      ids: [],
    })
    expect(many?.detail).toBe('no spool found for these slots')
    expect(bare).toMatchObject({ name: 'PLA', meta: '' })
  })

  it('caps fill and need at 1 and rounds to three places', () => {
    const [row] = plateRows([
      base({ status: 'ok', have: 2000, total: 3000, need: 3500 }),
    ])
    expect(row).toMatchObject({ fill: 0.667, need_pct: 1 })
  })

  it('composes with checkGroup output deterministically', () => {
    const groups = groupSlots([slot(1, 120), slot(2, 0)])
    const results = groups.map((g) =>
      checkGroup(g, [spool(5, 500), spool(6, 300)], 10),
    )
    const first = plateRows(results)
    expect(first).toEqual(plateRows(results))
    expect(first[0]).toMatchObject({
      slots: 'Slot 1',
      status: 'ok',
      ids: [5, 6],
      material: 'PLA',
      need_grams: 120,
      fill: 0.4,
      need_pct: 0.06,
    })
  })

  it('refuses malformed or missing selections', () => {
    const bad: unknown[] = [
      null,
      {},
      { ...base({}), slots: [] },
      { ...base({}), slots: ['1'] },
      { ...base({}), status: 'great' },
      { ...base({}), need: Number.NaN },
      { ...base({}), pool: 0 },
      { ...base({}), ids: undefined },
      { ...base({}), have: undefined },
      { ...base({ status: 'mixed' }), worst: undefined },
      { ...base({}), slot: { ...slot(1, 1), material: undefined } },
      { ...base({ status: 'unknown', need: 0, have: undefined }), total: 0 },
    ]
    for (const item of bad) expect(() => plateRows([item])).toThrow(TypeError)
    expect(() => plateRows(undefined as unknown as unknown[])).toThrow(
      TypeError,
    )
    expect(plateRows([])).toEqual([])
  })
})
