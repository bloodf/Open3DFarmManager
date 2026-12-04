// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/stats.py.
import { describe, expect, it } from 'vitest'
import {
  loadConsumptionReport,
  type ConsumptionReport,
} from '../../../apps/farm/app/utils/spool-reports-reference.ts'

const now = new Date(2026, 11, 4, 12).getTime()
const day = 86400000
const row = (grams: number, createdAt = now, spoolId = 1) => ({
  spoolId,
  grams,
  createdAt,
})
async function run(payload: unknown, period = '30') {
  const results: ConsumptionReport[] = []
  await loadConsumptionReport({
    fetchUsage: async () => payload,
    current: () => true,
    publish: (value) => results.push(value),
    period,
    now,
  })
  return results[0]
}

describe('operator spool consumption report workflow', () => {
  it('uses source period boundaries and history age for g/week, with weekly totals', async () => {
    const report = await run({
      records: [row(40, now - 14 * day), row(10), row(12, now, 2)],
    })
    expect(report?.kind).toBe('available')
    if (report?.kind !== 'available') throw new Error('Expected report')
    expect(report.start).toBe(now - 30 * day)
    expect(report.end).toBe(now)
    expect(report.grams).toBe(62)
    expect(report.rates).toEqual([
      { spoolId: 1, grams: 25 },
      { spoolId: 2, grams: 6 },
    ])
    expect(report.weeks).toHaveLength(8)
    expect(report.weeks.map((week) => week.grams)).toEqual([
      0, 0, 0, 0, 0, 40, 0, 22,
    ])
    expect(report.weeks[7]?.end).toBe(new Date(2026, 11, 7).getTime())
  })

  it('keeps explicit zero records and empty authorized history available', async () => {
    const zero = await run({ records: [row(0)] })
    expect(zero?.kind === 'available' && zero.rates).toEqual([
      { spoolId: 1, grams: 0 },
    ])
    const empty = await run({ records: [] })
    expect(empty?.kind === 'available' && empty.grams).toBe(0)
  })

  it.each([
    undefined,
    {},
    { records: null },
    { records: [row(NaN)] },
    { records: [row(-1)] },
    { records: [row(2, now + 1)] },
    { records: [{ grams: 3 }] },
    { records: Array.from({ length: 1000 }, () => row(1)) },
  ])(
    'does not invent totals for malformed, missing or truncated records: %j',
    async (payload) => {
      expect(await run(payload)).toEqual({ kind: 'unavailable' })
    },
  )

  it('keeps old history out of recent rates while honoring the selected period', async () => {
    const payload = {
      records: [row(100, now - 60 * day), row(40, now - 28 * day)],
    }
    const recent = await run(payload)
    expect(recent?.kind === 'available' && recent.grams).toBe(40)
    expect(recent?.kind === 'available' && recent.rates).toEqual([
      { spoolId: 1, grams: 10 },
    ])
    const all = await run(payload, 'all')
    expect(all?.kind === 'available' && all.grams).toBe(140)
    expect(all?.kind === 'available' && all.start).toBe(0)
  })

  it('refuses stale responses after a farm or request identity switch', async () => {
    let complete: (value: unknown) => void = () => {}
    let current = true
    const published: ConsumptionReport[] = []
    const pending = loadConsumptionReport({
      fetchUsage: () =>
        new Promise((resolve) => {
          complete = resolve
        }),
      current: () => current,
      publish: (value) => published.push(value),
      period: '30',
      now,
    })
    current = false
    await loadConsumptionReport({
      fetchUsage: async () => ({ records: [row(8)] }),
      current: () => true,
      publish: (value) => published.push(value),
      period: '30',
      now,
    })
    complete({ records: [row(900)] })
    await pending
    expect(published).toHaveLength(1)
    expect(published[0]?.kind === 'available' && published[0].grams).toBe(8)
  })

  it('reports failed reads as unavailable without retrying', async () => {
    let requests = 0
    const published: ConsumptionReport[] = []
    await loadConsumptionReport({
      fetchUsage: async () => {
        requests++
        throw new Error('Unavailable')
      },
      current: () => true,
      publish: (value) => published.push(value),
      period: '30',
      now,
    })
    expect(requests).toBe(1)
    expect(published).toEqual([{ kind: 'unavailable' }])
  })
})
