// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest'
import {
  period_start,
  type LocalClock,
} from '../../../packages/shared/src/orca-spooler/history-period'

const clock: LocalClock = {
  localtime: () => ({
    year: 2024,
    month: 12,
    day: 31,
    hour: 23,
    minute: 59,
    second: 59,
  }),
  year_start: (year) => (year === 2024 ? 1704085200 : 1735707600),
}

describe('period_start', () => {
  it('matches the pinned period and fallback results in seconds', () => {
    const fixtures: [unknown, number, number][] = [
      ['30', 10000000, 7408000],
      [30, 10000000, 7408000],
      ['90', 10000000, 2224000],
      [90, 10000000, 2224000],
      ['all', 10000000, 0],
      ['year', 1735707599, 1704085200],
      ['unknown', 10000000, 7408000],
      ['', 10000000, 7408000],
      [null, 10000000, 7408000],
      [true, 10000000, 7408000],
      [[], 0, -2592000],
      ['30', 0.5, -2591999.5],
    ]
    for (const [period, now, expected] of fixtures) {
      expect(period_start(period, now, clock)).toBe(expected)
    }
  })

  it('uses the local year at the boundary', () => {
    const boundaryClock: LocalClock = {
      ...clock,
      localtime: (now) => ({
        year: now < 1735707600 ? 2024 : 2025,
        month: 1,
        day: 1,
        hour: 0,
        minute: 0,
        second: 0,
      }),
    }
    expect(period_start('year', 1735707599, boundaryClock)).toBe(1704085200)
    expect(period_start('year', 1735707600, boundaryClock)).toBe(1735707600)
  })
})
