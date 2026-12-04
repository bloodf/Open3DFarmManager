// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/stats.py.
import {
  periodStart,
  weeklyRates,
} from '../../../../packages/shared/src/orca-spooler/spooler-weekly-rates.ts'

export const REPORT_PERIODS = [
  { value: '30', label: 'Últimos 30 dias' },
  { value: '90', label: 'Últimos 90 dias' },
  { value: 'year', label: 'Ano atual' },
  { value: 'all', label: 'Todo o histórico' },
]

type Usage = { spoolId: number; grams: number; createdAt: number }
export type ConsumptionReport =
  | { kind: 'unavailable' }
  | {
      kind: 'available'
      start: number
      end: number
      grams: number
      rates: { spoolId: number; grams: number }[]
      weeks: { start: number; end: number; grams: number }[]
    }

function usage(value: unknown, now: number): Usage | null {
  if (!value || typeof value !== 'object') return null
  if (!('spoolId' in value) || !('grams' in value) || !('createdAt' in value))
    return null
  const { spoolId, grams, createdAt } = value
  if (
    typeof spoolId !== 'number' ||
    !Number.isSafeInteger(spoolId) ||
    spoolId <= 0 ||
    typeof grams !== 'number' ||
    !Number.isFinite(grams) ||
    grams < 0 ||
    typeof createdAt !== 'number' ||
    !Number.isSafeInteger(createdAt) ||
    createdAt <= 0 ||
    createdAt > now
  )
    return null
  return { spoolId, grams, createdAt }
}

/** The scoped API has no cursor. A full page cannot establish complete totals. */
export function consumptionReport(
  payload: unknown,
  period: string,
  now: number,
): ConsumptionReport {
  if (
    !payload ||
    typeof payload !== 'object' ||
    !('records' in payload) ||
    !Array.isArray(payload.records) ||
    payload.records.length >= 1000
  )
    return { kind: 'unavailable' }
  const records: Usage[] = []
  for (const raw of payload.records) {
    const row = usage(raw, now)
    if (!row) return { kind: 'unavailable' }
    records.push(row)
  }
  const seconds = now / 1000
  const start = periodStart(period, seconds) * 1000
  const history = records.map((row) => ({
    time: row.createdAt / 1000,
    rows: [{ spool: row.spoolId, grams: row.grams }],
  }))
  const monday = new Date(now)
  monday.setHours(0, 0, 0, 0)
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
  const weeks = Array.from({ length: 8 }, (_, index) => {
    const a = new Date(monday)
    a.setDate(a.getDate() - (7 - index) * 7)
    const b = new Date(a)
    b.setDate(b.getDate() + 7)
    return {
      start: a.getTime(),
      end: b.getTime(),
      grams: records
        .filter(
          (row) => row.createdAt >= a.getTime() && row.createdAt < b.getTime(),
        )
        .reduce((sum, row) => sum + row.grams, 0),
    }
  })
  return {
    kind: 'available',
    start,
    end: now,
    grams: records
      .filter((row) => row.createdAt >= start)
      .reduce((sum, row) => sum + row.grams, 0),
    rates: [...weeklyRates(history, seconds)].map(([spoolId, grams]) => ({
      spoolId: Number(spoolId),
      grams,
    })),
    weeks,
  }
}

/** Public read-only workflow. Never publish a response after its farm/request changed. */
export async function loadConsumptionReport(input: {
  fetchUsage: () => Promise<unknown>
  current: () => boolean
  publish: (report: ConsumptionReport) => void
  period: string
  now: number
}) {
  try {
    const payload = await input.fetchUsage()
    if (input.current())
      input.publish(consumptionReport(payload, input.period, input.now))
  } catch {
    if (input.current()) input.publish({ kind: 'unavailable' })
  }
}
