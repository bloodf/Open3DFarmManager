// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  spoolDetail,
  statsData,
  type StatsInput,
} from '../../../packages/shared/src/orca-spooler/spooler-detail-stats'

const now = 1736726400
const input: StatsInput = {
  now,
  origin: 'https://spoolman',
  code: 'EUR',
  lowStockGrams: 150,
  otherLabel: 'Other',
  calendar: {
    yearStart: 1735689600,
    weekStarts: [
      1732492800, 1733097600, 1733702400, 1734307200, 1734912000, 1735516800,
      1736121600, 1736726400, 1737331200,
    ],
  },
  history: [
    {
      time: now - 7 * 86400,
      name: 'Part',
      printer: 'P',
      result: 'failed',
      rows: [
        {
          spool: 1,
          grams: 100,
          cost: 2,
          material: 'PLA',
          label: 'Red',
          colour: 'ff0000',
          ws: 0.1,
          wp: 0.2,
        },
      ],
    },
    {
      time: now,
      name: 'Flow rate',
      printer: 'P',
      result: 'success',
      rows: [{ spool: 1, grams: 20, cost: 0.4, material: 'PLA' }],
    },
    {
      time: now,
      name: 'Other server',
      printer: '',
      result: '',
      origin: 'https://other',
      rows: [{ spool: 1, grams: 999 }],
    },
  ],
  spools: [
    {
      id: 1,
      label: 'Red',
      colour: 'ff0000',
      remaining_weight: 120,
      initial_weight: 1000,
      price: 20,
      filament: { material: 'PLA' },
    },
  ],
}
describe('spool detail statistics', () => {
  it('matches detail totals, source filtering, order, rates and send state', () => {
    expect(
      spoolDetail({
        ...input,
        spoolId: '1',
        presets: [{ name: 'A', where: 'hidden' }, { name: 'B' }],
        send: new Set(['B']),
      }),
    ).toEqual({
      id: 1,
      prints: [
        { time: now, name: 'Flow rate', grams: 20, cost: 0.4 },
        { time: now - 7 * 86400, name: 'Part', grams: 100, cost: 2 },
      ],
      grams: 120,
      presets: [
        { name: 'A', send: false },
        { name: 'B', send: true },
      ],
      cost: 2.4,
      rate: 120,
      weeks: 1,
      code: 'EUR',
      sign: '€',
    })
  })
  it('keeps invalid identifiers and unknown values', () => {
    expect(
      spoolDetail({ ...input, spoolId: 'bad', presets: [], send: null }),
    ).toEqual({
      id: 'bad',
      prints: [],
      grams: 0,
      cost: null,
      rate: null,
      weeks: null,
      code: '',
      sign: '',
    })
    expect(
      spoolDetail({
        ...input,
        history: [],
        spoolId: 2,
        presets: [{ name: 'A' }],
        send: null,
      }),
    ).toEqual({
      id: 2,
      prints: [],
      grams: 0,
      presets: [{ name: 'A', send: true }],
      cost: null,
      rate: null,
      weeks: null,
      code: 'EUR',
      sign: '€',
    })
  })
  it('aggregates waste, calibration, failed prints and shelf', () => {
    const result = statsData({ ...input, period: '30' })
    expect(result.grams).toBe(120)
    expect(result.prints).toBe(2)
    expect(result.weeks[6]).toEqual({
      start: 1736121600,
      now: false,
      parts: [{ label: 'Red', colour: 'ff0000', g: 100 }],
    })
    expect(result.weeks[7]).toEqual({
      start: 1736726400,
      now: true,
      parts: [{ label: '', colour: '', g: 20 }],
    })
    expect(result.mats).toEqual([{ name: 'PLA', g: 120 }])
    expect(result.waste).toEqual({
      model: 70,
      support: 10,
      purge: 20,
      calibration: 20,
      cost: 0.6,
      mcost: 1.4,
      scost: 0.2,
      pcost: 0.4,
      ccost: 0.4,
      prints: 2,
    })
    expect(result.failed).toEqual({ prints: 1, g: 100, cost: 2 })
    expect(result.shelf).toEqual({
      g: 120,
      value: 2.4,
      unpriced: 0,
      mats: [{ name: 'PLA', g: 120, value: 2.4 }],
    })
    expect(result.soon).toEqual([
      {
        label: 'Red',
        colour: 'ff0000',
        left: 120,
        low: true,
        weeks: 1,
        pct: 12,
      },
    ])
    expect(result.worst).toEqual([
      { name: 'Part', g: 30, cost: 0.6, kind: 'purge' },
    ])
  })
  it('uses Python ties-to-even rounding and drops incomplete waste splits', () => {
    const entry = {
      time: now,
      name: 'Part',
      printer: '',
      result: '',
      rows: [{ spool: 1, grams: 1.25, ws: 0.5 }],
    }
    const detail = spoolDetail({
      ...input,
      history: [entry],
      spoolId: 1,
      presets: [],
      send: null,
    })
    expect(detail.grams).toBe(1.2)
    const result = statsData({ ...input, history: [entry], period: 'all' })
    expect(result.waste).toBeNull()
    expect(result.history[0]?.rows).toEqual([
      { spool: 1, grams: 1.25, label: '', colour: '' },
    ])
  })
})
