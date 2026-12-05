// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/stats.py (stats_data).
// Expected values were produced by the pinned upstream stats_data with its I/O replaced by these inputs.
import { describe, expect, it } from 'vitest'
import {
  LOW_STOCK_DEFAULT,
  localMidnight,
  parseLowStock,
  statsCalendar,
  statsPeriod,
  statsProjection,
  type StatsProjectionInput,
} from '../../../packages/shared/src/orca-spooler/statistics-projection.ts'

const history = [
  {
    id: 'a',
    time: 1771500000,
    name: 'Benchy',
    printer: 'P1',
    result: 'done',
    rows: [
      {
        spool: 1,
        grams: 30,
        material: 'PLA',
        label: 'PLA Red',
        colour: 'ff0000',
        cost: 0.6,
      },
    ],
  },
  {
    id: 'b',
    time: 1773300000,
    name: 'Bracket',
    printer: 'P1',
    result: 'done',
    origin: 'http://spool:7912',
    pct: 100,
    rows: [
      {
        spool: 1,
        grams: 50,
        material: 'PLA',
        label: 'PLA Red',
        colour: 'ff0000',
        cost: 1.0,
        ws: 0.1,
        wp: 0.2,
      },
      {
        spool: 2,
        grams: 40,
        material: 'PETG',
        label: 'PETG Blue',
        colour: '0000ff',
        ws: 0.05,
        wp: 0.0,
      },
      {
        grams: 5,
      },
      {
        spool: 9,
        grams: '7',
      },
    ],
  },
  {
    id: 'c',
    time: 1773400000,
    name: 'Elsewhere',
    printer: 'P2',
    result: 'done',
    origin: 'http://other',
    rows: [
      {
        spool: 1,
        grams: 999,
      },
    ],
  },
  {
    id: 'd',
    time: 1774000000,
    name: 'Flow rate calibration',
    printer: 'P2',
    result: 'done',
    origin: 'http://spool:7912/',
    rows: [
      {
        spool: 2,
        grams: 12.5,
        material: '',
        cost: 0.375,
        ws: 0.5,
        wp: 0.5,
      },
    ],
  },
  {
    id: 'e',
    time: 1774600000,
    name: 'Vase',
    printer: 'P1',
    result: 'failed',
    pct: 42,
    rows: [
      {
        spool: 2,
        grams: 20,
        cost: 0.6,
        ws: 0,
        wp: 0.25,
      },
      {
        spool: 5,
        grams: 8,
        ws: 'x',
        wp: 0.1,
      },
    ],
  },
  {
    id: 'f',
    time: 1774700000,
    name: 'Clip',
    printer: 'P2',
    result: 'cancelled',
    rows: [],
  },
  {
    id: 'g',
    rows: 'nope',
  },
]

const spools = [
  {
    id: 1,
    label: 'PLA Red',
    colour: 'ff0000',
    remaining_weight: 120,
    price: 20,
    initial_weight: 1000,
    filament: {
      material: 'PLA',
    },
  },
  {
    id: 2,
    label: 'PETG Blue',
    colour: '0000ff',
    remaining_weight: 400,
    filament: {
      material: ' PETG ',
      price: 30,
      weight: 1000,
    },
  },
  {
    id: 3,
    label: 'Archived',
    colour: '',
    remaining_weight: 10,
    archived: true,
  },
  {
    id: 4,
    label: 'Unknown',
    colour: '',
    remaining_weight: null,
  },
  {
    id: 5,
    label: 'Bare',
    colour: '00ff00',
    remaining_weight: 900,
    filament: {},
  },
]

const base: StatsProjectionInput = {
  history,
  spoolmanUrl: ' http://spool:7912/ ',
  lowStockGrams: ' 1_50 ',
  period: '30',
  now: 1774872000,
  timeZone: 'Europe/London',
  code: 'GBP',
  spools,
  otherLabel: 'Other',
}

describe('Spooler stats_data projection parity', () => {
  it('projects the Stats tab for a Spoolman, its legacy history and its shelf', () => {
    expect(statsProjection(base)).toEqual({
      period: '30',
      since: 1771500000,
      code: 'GBP',
      sign: '£',
      grams: 130.5,
      prints: 4,
      cost: 1.98,
      low: 1,
      mats: [
        {
          name: 'PLA',
          g: 50,
        },
        {
          name: 'Other',
          g: 40.5,
        },
        {
          name: 'PETG',
          g: 40,
        },
      ],
      top: [
        {
          spool: 2,
          label: 'PETG Blue',
          colour: '0000ff',
          g: 72.5,
        },
        {
          spool: 1,
          label: 'PLA Red',
          colour: 'ff0000',
          g: 50,
        },
        {
          spool: 5,
          label: '',
          colour: '',
          g: 8,
        },
      ],
      weeks: [
        {
          start: 1770595200.0,
          now: false,
          parts: [],
        },
        {
          start: 1771200000.0,
          now: false,
          parts: [
            {
              label: 'PLA Red',
              colour: 'ff0000',
              g: 30,
            },
          ],
        },
        {
          start: 1771804800.0,
          now: false,
          parts: [],
        },
        {
          start: 1772409600.0,
          now: false,
          parts: [],
        },
        {
          start: 1773014400.0,
          now: false,
          parts: [
            {
              label: 'PLA Red',
              colour: 'ff0000',
              g: 50,
            },
            {
              label: 'PETG Blue',
              colour: '0000ff',
              g: 40,
            },
          ],
        },
        {
          start: 1773619200.0,
          now: false,
          parts: [
            {
              label: '',
              colour: '',
              g: 12.5,
            },
          ],
        },
        {
          start: 1774224000.0,
          now: false,
          parts: [
            {
              label: '',
              colour: '',
              g: 20,
            },
            {
              label: '',
              colour: '',
              g: 8,
            },
          ],
        },
        {
          start: 1774825200.0,
          now: true,
          parts: [],
        },
      ],
      soon: [
        {
          label: 'PLA Red',
          colour: 'ff0000',
          left: 120,
          low: true,
          weeks: 9.6,
          pct: 12.0,
        },
      ],
      waste: {
        model: 88.0,
        support: 7.0,
        purge: 15.0,
        calibration: 12.5,
        cost: 0.45,
        mcost: 1.15,
        scost: 0.1,
        pcost: 0.35,
        ccost: 0.38,
        prints: 3,
      },
      failed: {
        prints: 2,
        g: 28,
        cost: 0.6,
      },
      shelf: {
        g: 1420.0,
        value: 14.4,
        unpriced: 1,
        mats: [
          {
            name: 'Other',
            g: 900.0,
            value: 0.0,
          },
          {
            name: 'PETG',
            g: 400.0,
            value: 12.0,
          },
          {
            name: 'PLA',
            g: 120.0,
            value: 2.4,
          },
        ],
      },
      worst: [
        {
          name: 'Bracket',
          g: 17.0,
          cost: 0.3,
          kind: 'purge',
        },
        {
          name: 'Vase',
          g: 5.0,
          cost: 0.15,
          kind: 'purge',
        },
      ],
      history: [
        {
          time: 1774700000,
          name: 'Clip',
          printer: 'P2',
          result: 'cancelled',
          pct: null,
          rows: [],
          cal: false,
        },
        {
          time: 1774600000,
          name: 'Vase',
          printer: 'P1',
          result: 'failed',
          pct: 42,
          rows: [
            {
              label: '',
              colour: '',
              spool: 2,
              grams: 20,
              cost: 0.6,
              ws: 0,
              wp: 0.25,
            },
            {
              label: '',
              colour: '',
              spool: 5,
              grams: 8,
            },
          ],
          cal: false,
        },
        {
          time: 1774000000,
          name: 'Flow rate calibration',
          printer: 'P2',
          result: 'done',
          pct: null,
          rows: [
            {
              label: '',
              colour: '',
              spool: 2,
              grams: 12.5,
              material: '',
              cost: 0.375,
              ws: 0.5,
              wp: 0.5,
            },
          ],
          cal: true,
        },
        {
          time: 1773300000,
          name: 'Bracket',
          printer: 'P1',
          result: 'done',
          pct: 100,
          rows: [
            {
              label: 'PLA Red',
              colour: 'ff0000',
              spool: 1,
              grams: 50,
              material: 'PLA',
              cost: 1.0,
              ws: 0.1,
              wp: 0.2,
            },
            {
              label: 'PETG Blue',
              colour: '0000ff',
              spool: 2,
              grams: 40,
              material: 'PETG',
              ws: 0.05,
              wp: 0.0,
            },
          ],
          cal: false,
        },
      ],
    })
  })

  it('reads the local year, str(period) and the low-stock setting as stats_data does', () => {
    const santiago = { ...base, timeZone: 'America/Santiago' }
    const year = statsProjection({
      ...santiago,
      period: 'year',
      spoolmanUrl: '',
      lowStockGrams: 'nan',
      now: 1789300000,
    })
    expect({
      period: year.period,
      since: year.since,
      grams: year.grams,
      prints: year.prints,
      cost: year.cost,
      low: year.low,
      soon: year.soon,
      shelf: year.shelf,
      failed: year.failed,
      waste: year.waste,
      thisWeek: year.weeks[7]?.start,
    }).toEqual({
      period: 'year',
      since: 1771500000,
      grams: 58,
      prints: 3,
      cost: 1.2,
      low: 0,
      soon: [],
      shelf: null,
      failed: { prints: 2, g: 28, cost: 0.6 },
      waste: {
        model: 15,
        support: 0,
        purge: 5,
        calibration: 0,
        cost: 0.15,
        mcost: 0.45,
        scost: 0,
        pcost: 0.15,
        ccost: 0,
        prints: 1,
      },
      thisWeek: 1788750000,
    })

    const none = statsProjection({
      ...santiago,
      period: null,
      lowStockGrams: -5,
      now: 1788800000,
    })
    expect([
      none.period,
      none.prints,
      none.grams,
      none.cost,
      none.waste,
    ]).toEqual(['None', 0, 0, null, null])
    expect(none.failed).toEqual({ prints: 0, g: 0, cost: null })

    const all = statsProjection({
      ...santiago,
      period: 'all',
      lowStockGrams: true,
      now: 1775400000,
    })
    expect([
      all.period,
      all.grams,
      all.prints,
      all.cost,
      all.low,
      all.soon,
    ]).toEqual(['all', 160.5, 5, 2.58, 0, []])
    expect(all.weeks[7]?.start).toBe(1774839600)

    const ninety = statsProjection({
      ...santiago,
      period: 90,
      lowStockGrams: [1],
      now: 1767225600,
    })
    expect([ninety.period, ninety.grams, ninety.prints, ninety.low]).toEqual([
      '90',
      160.5,
      5,
      0,
    ])
    expect(ninety.soon).toEqual([
      {
        label: 'PLA Red',
        colour: 'ff0000',
        left: 120,
        low: false,
        weeks: 1.5,
        pct: 12,
      },
      {
        label: 'PETG Blue',
        colour: '0000ff',
        left: 400,
        low: false,
        weeks: 5.5,
        pct: 40,
      },
    ])
    expect(ninety.weeks[7]?.start).toBe(1766977200)
  })

  it('fails like the upstream key reads on hand-edited entries it shows', () => {
    const project = (h: unknown) =>
      statsProjection({ ...base, history: h, spoolmanUrl: '', timeZone: 'UTC' })
    expect(() =>
      project([{ time: 1774800000, printer: 'p', result: 'done', rows: [] }]),
    ).toThrow('"name"')
    expect(() =>
      project([{ name: 'x', printer: 'p', result: 'done', rows: [] }]),
    ).toThrow('"time"')
    const old = project([
      { time: 1, rows: [] },
      { time: 1774800000, name: 'n', printer: 'p', result: 'done', rows: [] },
    ])
    expect([old.since, old.prints, old.grams]).toEqual([1, 1, 0])
    expect(project({ rows: [] }).history).toEqual([])
    expect(() => project([{ time: 1, rows: [], origin: 5 }])).toThrow(TypeError)
  })
})

describe('Spooler stats_data local calendar parity', () => {
  it('matches time.mktime for the year start and nine Monday midnights', () => {
    expect(statsCalendar(1774872000, 'Europe/London')).toEqual({
      yearStart: 1767225600,
      weekStarts: [
        1770595200, 1771200000, 1771804800, 1772409600, 1773014400, 1773619200,
        1774224000, 1774825200, 1775430000,
      ],
    })
    // Crosses the 2026-09-06 daylight-saving start.
    expect(statsCalendar(1788800000, 'America/Santiago')).toEqual({
      yearStart: 1767236400,
      weekStarts: [
        1784520000, 1785124800, 1785729600, 1786334400, 1786939200, 1787544000,
        1788148800, 1788750000, 1789354800,
      ],
    })
    expect(statsCalendar(1788800000, 'Australia/Sydney')).toEqual({
      yearStart: 1767186000,
      weekStarts: [
        1784469600, 1785074400, 1785679200, 1786284000, 1786888800, 1787493600,
        1788098400, 1788703200, 1789308000,
      ],
    })
  })

  it('resolves skipped and repeated midnights as glibc mktime does', () => {
    expect(localMidnight(2026, 9, 6, 'America/Santiago')).toBe(1788667200)
    expect(localMidnight(2026, 4, 5, 'America/Santiago')).toBe(1775361600)
    expect(localMidnight(2026, 1, 0, 'UTC')).toBe(1767139200)
    expect(() => localMidnight(2026, 1, 1, 'Not/AZone')).toThrow(RangeError)
  })
})

describe('Spooler stats_data settings parity', () => {
  it('str(period) and core.parse_low', () => {
    expect([
      statsPeriod('30'),
      statsPeriod(90),
      statsPeriod(undefined),
      statsPeriod(true),
    ]).toEqual(['30', '90', 'None', 'True'])
    expect(
      [
        ' 1_50 ',
        '2.5e1',
        '.5',
        '1__0',
        '_1',
        'inf',
        '-0',
        '0x10',
        '',
        null,
        true,
        false,
        -1,
        '12.',
        '  7  ',
      ].map(parseLowStock),
    ).toEqual([150, 25, 0.5, 100, 100, 100, 0, 100, 100, 100, 1, 0, 100, 12, 7])
    expect(Object.is(parseLowStock('-0'), 0)).toBe(true)
    expect([
      parseLowStock(Number.NaN),
      parseLowStock({}),
      LOW_STOCK_DEFAULT,
    ]).toEqual([100, 100, 100])
  })
})
