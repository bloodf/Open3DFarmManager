// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/stats.py.

export interface WeeklyHistoryEntry {
  time?: number | null
  rows: readonly { spool: number | string; grams: number }[]
}

/** Unix seconds at the beginning of the selected period, using the host's local year. */
export function periodStart(
  period: string | number | null,
  now: number,
): number {
  const key = String(period)
  if (key === 'all') return 0
  if (key === 'year')
    return new Date(new Date(now * 1000).getFullYear(), 0, 1).getTime() / 1000
  return now - (key === '90' ? 90 : 30) * 86400
}

/** Average grams per week, keyed by spool ID, over at most four weeks. */
export function weeklyRates(
  hist: readonly WeeklyHistoryEntry[],
  now: number,
): Map<number | string, number> {
  const first =
    hist.reduce<number | undefined>(
      (earliest, entry) => Math.min(earliest ?? Infinity, entry.time || now),
      undefined,
    ) ?? now
  const weeks = Math.min(4, Math.max(1, (now - first) / (7 * 86400)))
  const rates = new Map<number | string, number>()
  for (const entry of hist) {
    if ((entry.time || 0) >= now - 28 * 86400) {
      for (const row of entry.rows) {
        rates.set(row.spool, (rates.get(row.spool) ?? 0) + row.grams / weeks)
      }
    }
  }
  return rates
}
