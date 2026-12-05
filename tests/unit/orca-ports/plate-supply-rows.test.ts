// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/plate_check.py.
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
import { describe, expect, it } from 'vitest'
import {
  plateRows,
  plateSpools,
  type PlateResult,
} from '../../../packages/shared/src/orca-spooler/plate-supply-rows'

const grams = (n: number) => `${n} g`
const tr = (text: string, values: Record<string, string | number> = {}) =>
  text.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]))
const base: PlateResult = {
  slot: {
    preset: 'PLA @ printer',
    vendor: 'Acme',
    material: 'PLA',
    colour: '#fff',
  },
  slots: [2],
  status: 'ok',
  need: 20,
  have: 80,
  total: 100,
  pool: 1,
  matches: 1,
  ids: [42],
}

describe('plate supply snapshots', () => {
  it('keeps active spools in order and distinguishes unavailable from empty', () => {
    expect(
      plateSpools({
        ok: true,
        spools: [
          { id: 1 },
          { id: 2, archived: true },
          { id: 3, archived: false },
        ],
      }),
    ).toEqual([{ id: 1 }, { id: 3, archived: false }])
    expect(plateSpools({ ok: false, spools: [] })).toBeNull()
    expect(plateSpools({ ok: true, spools: [] })).toEqual([])
  })
  it('projects upstream row fields and retains material and amount', () => {
    expect(plateRows([base], grams, tr)).toEqual([
      {
        slots: 'Slot 2',
        first: 2,
        name: 'PLA',
        meta: 'Acme',
        colour: '#fff',
        status: 'ok',
        headline: 'Quantity OK',
        detail: '20 g needed · leaves 60 g',
        fill: 0.8,
        need_pct: 0.2,
        spool_colour: '#fff',
        ids: [42],
        material: 'PLA',
        need: 20,
      },
    ])
  })
  it('formats unknown, pooled, mixed, barely, short and multiple matches', () => {
    const rows = plateRows(
      [
        { ...base, status: 'unknown', slots: [3, 1], matches: 0, ids: [] },
        { ...base, slots: [1, 2], pool: 2, matches: 2 },
        { ...base, status: 'mixed', worst: 10, matches: 2 },
        { ...base, status: 'barely' },
        { ...base, status: 'short' },
        { ...base, matches: 2, worst: 30 },
      ],
      grams,
      tr,
    )
    expect(rows.map((r) => [r.headline, r.detail])).toEqual([
      ['Not checked', 'no spool found for these slots'],
      ['Quantity OK', '20 g needed · 80 g across 2 spools'],
      ['Check the spool', '20 g needed · matching spools hold 10 g to 80 g'],
      ['Barely enough', '20 g needed · 80 g left'],
      ['Not enough', '20 g needed · 80 g left'],
      ['Quantity OK', '20 g needed · every matching spool has at least 30 g'],
    ])
    expect([rows[0]!.first, rows[0]!.slots, rows[0]!.meta]).toEqual([
      1,
      'Slots 3 + 1',
      'Acme · 2 slots, pooled',
    ])
  })
  it('rejects missing and malformed selections and invalid quantities', () => {
    expect(() => plateRows([{ ...base, slots: [] }], grams, tr)).toThrow(
      TypeError,
    )
    expect(() => plateRows([{ ...base, status: 'mixed' }], grams, tr)).toThrow(
      TypeError,
    )
    expect(() =>
      plateRows([{ ...base, need: 0, have: 0, total: 0 }], grams, tr),
    ).toThrow(TypeError)
  })
})
