// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/stats.py.
import { describe, expect, it } from 'vitest'
import {
  periodStart,
  weeklyRates,
} from '../../../packages/shared/src/orca-spooler/spooler-weekly-rates'

describe('Spooler period and weekly rates', () => {
  it('uses the selected period and defaults invalid periods to 30 days', () => {
    expect(periodStart('30', 10000000)).toBe(7408000)
    expect(periodStart('90', 10000000)).toBe(2224000)
    expect(periodStart('all', 10000000)).toBe(0)
    expect(periodStart('bad', 10000000)).toBe(7408000)
    const now = new Date(2024, 6, 15).getTime() / 1000
    expect(periodStart('year', now)).toBe(new Date(2024, 0, 1).getTime() / 1000)
  })

  it('divides recent usage by history age and includes the cutoff', () => {
    const now = 10000000
    expect([
      ...weeklyRates(
        [
          { time: now - 14 * 86400, rows: [{ spool: 1, grams: 40 }] },
          {
            time: now,
            rows: [
              { spool: 1, grams: 10 },
              { spool: 2, grams: 12 },
            ],
          },
        ],
        now,
      ),
    ]).toEqual([
      [1, 25],
      [2, 6],
    ])
    expect([
      ...weeklyRates(
        [
          { time: now - 29 * 86400, rows: [{ spool: 1, grams: 100 }] },
          { time: now - 28 * 86400, rows: [{ spool: 2, grams: 40 }] },
        ],
        now,
      ),
    ]).toEqual([[2, 10]])
  })

  it('uses at least one week and treats zero or missing time as absent', () => {
    expect([
      ...weeklyRates(
        [
          { time: 0, rows: [{ spool: 1, grams: 100 }] },
          { rows: [{ spool: 1, grams: 100 }] },
          { time: 10000000 - 3 * 86400, rows: [{ spool: 1, grams: 40 }] },
        ],
        10000000,
      ),
    ]).toEqual([[1, 40]])
    expect([...weeklyRates([], 10000000)]).toEqual([])
  })
})
