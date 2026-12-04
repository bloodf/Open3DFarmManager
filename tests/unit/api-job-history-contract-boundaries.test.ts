// Boundary coverage for the job history contract. The SQL doubles below execute
// nothing: they only model the bound values, so Postgres behaviour is not covered.
import { describe, expect, it, vi } from 'vitest'
import type { Sql, TransactionSql } from 'postgres'
import type { TelemetryEvent } from '@open3dfarmmanager/farm-protocol'

// The query parser shares a module with the HTTP handler; keep its auth and
// database runtimes out of this test's import graph.
vi.mock('../../apps/farm/server/services/authenticated-session.ts', () => ({}))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({}))
vi.mock('../../apps/farm/server/utils/job-history-runtime.ts', () => ({}))

import {
  canReadJobHistory,
  jobHistoryCursor,
  jobsFromEvents,
} from '../../apps/farm/server/services/job-history-core.ts'
import { parseJobHistoryQuery } from '../../apps/farm/server/services/job-history.ts'
import {
  PostgresJobHistory,
  recordJobs,
  type JobHistoryListInput,
} from '../../apps/farm/server/storage/job-history-store.ts'

const farmId = '3f0f8b7e-6a43-4f6e-9d3a-0b6a8f1f2c11'
const otherFarmId = '9a1c2d3e-4b5f-4a6b-8c7d-0e1f2a3b4c5d'
const maxEndedAt = String(Number.MAX_SAFE_INTEGER)
const maxId = '9'.repeat(18)

const snapshot = (
  printerKey: string,
  lastJob: Record<string, unknown>,
): TelemetryEvent =>
  ({
    eventId: '00000000-0000-4000-8000-000000000001',
    queuedAt: 1,
    kind: 'printer-state',
    state: { printerKey, state: 'idle', observedAt: 5000, lastJob },
  }) as TelemetryEvent
const recorded = (lastJob: Record<string, unknown>) =>
  jobsFromEvents([snapshot('p1', { outcome: 'completed', ...lastJob })])[0]

interface StoredRow {
  farmId: string
  id: string
  printerKey: string
  outcome: 'completed' | 'cancelled' | 'failed'
  filename: string | null
  printDurationSeconds: number | null
  totalDurationSeconds: number | null
  filamentUsage: { tool: string; millimetres?: number }[] | null
  librarySha256: string | null
  plate: number | null
  endedAt: number
}
const row = (
  id: string,
  endedAt: number,
  extra: Partial<StoredRow> = {},
): StoredRow => ({
  farmId,
  id,
  printerKey: 'p1',
  outcome: 'completed',
  filename: null,
  printDurationSeconds: null,
  totalDurationSeconds: null,
  filamentUsage: null,
  librarySha256: null,
  plate: null,
  endedAt,
  ...extra,
})

/** In-memory stand-in for the reader's transaction. */
function fakeStore(rows: StoredRow[], role: string = 'viewer') {
  const jobQueries: unknown[][] = []
  const tx = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?')
    if (text.includes('FROM farm.session_accounts'))
      return [{ id: 'account', sessionVersion: 1, disabled: false }]
    if (text.includes('FROM farm.account_sessions WHERE'))
      return [
        {
          id: 'session',
          accountId: 'account',
          accountVersion: 1,
          createdAt: 1,
          lastSeenAt: 1,
          absoluteExpiresAt: 1_000_000,
          revokedAt: null,
        },
      ]
    if (text.includes('FROM farm.memberships'))
      return [{ role, revoked_at: null }]
    if (text.includes('FROM farm.job_history')) {
      jobQueries.push(values)
      const [farm, printerKey, , beforeEnd, , beforeId, take] = values as [
        string,
        string | null,
        unknown,
        string | null,
        unknown,
        string | null,
        number,
      ]
      return rows
        .filter(
          (r) =>
            r.farmId === farm &&
            (printerKey === null || r.printerKey === printerKey) &&
            (beforeEnd === null ||
              r.endedAt < Number(beforeEnd) ||
              (r.endedAt === Number(beforeEnd) &&
                BigInt(r.id) < BigInt(beforeId!))),
        )
        .sort(
          (a, b) =>
            b.endedAt - a.endedAt || Number(BigInt(b.id) - BigInt(a.id)),
        )
        .slice(0, take)
        .map(({ farmId: _farm, ...selected }) => selected)
    }
    return []
  }
  const begin = vi.fn(async (run: (t: typeof tx) => unknown) => run(tx))
  const store = new PostgresJobHistory({ begin } as unknown as Sql, () => 100)
  const list = (input: Partial<JobHistoryListInput> = {}) =>
    store.list({
      sessionRecordId: 'session',
      policy: { idleTimeoutMs: 10_000 },
      farmId,
      printerKey: null,
      limit: 2,
      before: null,
      ...input,
    })
  return { list, begin, jobQueries }
}
const page = async (
  list: ReturnType<typeof fakeStore>['list'],
  input: Partial<JobHistoryListInput> = {},
) => {
  const result = await list(input)
  if (!result.ok) throw new Error(result.reason)
  return result
}

describe('cursor boundaries', () => {
  it('covers the largest stored end time and an 18 digit id', () => {
    for (const cursor of ['0-0', '0-1', `${maxEndedAt}-${maxId}`]) {
      expect(jobHistoryCursor.test(cursor), cursor).toBe(true)
      // No sticky match state between calls.
      expect(jobHistoryCursor.test(cursor), cursor).toBe(true)
    }
  })
  it('rejects malformed and over-long parts', () => {
    for (const cursor of [
      '',
      '-',
      '1',
      '1-',
      '-1',
      '1-2-3',
      '-1-2',
      '1--2',
      '+1-2',
      '1.5-2',
      '1e3-2',
      '0x1-2',
      ' 1-2',
      '1-2 ',
      '1-2\n',
      '1 -2',
      '١-٢',
      `${'1'.repeat(17)}-1`,
      `1-${'1'.repeat(19)}`,
    ])
      expect(jobHistoryCursor.test(cursor), JSON.stringify(cursor)).toBe(false)
  })
})

describe('reader roles', () => {
  it('does not coerce look-alike role values', () => {
    for (const role of [
      ['owner'],
      { toString: () => 'owner' },
      'owner ',
      'owner,admin',
      '__proto__',
    ])
      expect(canReadJobHistory(role)).toBe(false)
  })
})

describe('finished job values', () => {
  it('keeps reported zeros', () => {
    expect(
      recorded({
        printDuration: 0,
        totalDuration: 0,
        filamentUsedMillimetres: 0,
        endedAt: 0,
      }),
    ).toStrictEqual({
      printerKey: 'p1',
      outcome: 'completed',
      printDurationSeconds: 0,
      totalDurationSeconds: 0,
      filamentUsage: [{ tool: 'unknown', millimetres: 0 }],
      endedAt: 0,
    })
  })
  it('omits unreported values instead of filling them in', () => {
    const absent = { printerKey: 'p1', outcome: 'completed', endedAt: 1 }
    expect(recorded({ endedAt: 1 })).toStrictEqual(absent)
    expect(
      recorded({ filename: '', filamentUsage: [], plate: 3, endedAt: 1 }),
    ).toStrictEqual(absent)
  })
  it('prefers per-tool usage and falls back to the total when it is empty', () => {
    expect(
      recorded({
        filamentUsage: [{ tool: 'T0' }],
        filamentUsedMillimetres: 12,
        endedAt: 1,
      })?.filamentUsage,
    ).toStrictEqual([{ tool: 'T0' }])
    expect(
      recorded({ filamentUsage: [], filamentUsedMillimetres: 12, endedAt: 1 })
        ?.filamentUsage,
    ).toStrictEqual([{ tool: 'unknown', millimetres: 12 }])
  })
  it('stores unreported values as null under the caller scope', async () => {
    const inserts: unknown[][] = []
    const tx = async (_: TemplateStringsArray, ...values: unknown[]) => {
      inserts.push(values)
      return []
    }
    await recordJobs(
      tx as unknown as TransactionSql,
      { farmId, agentId: otherFarmId },
      jobsFromEvents([snapshot('p1', { outcome: 'failed', endedAt: 0 })]),
    )
    expect(inserts).toEqual([
      [
        farmId,
        otherFarmId,
        'p1',
        'failed',
        null,
        null,
        null,
        null,
        null,
        null,
        0,
      ],
    ])
  })
})

describe('listing pages', () => {
  const rows = [
    row('1', 100),
    row('2', 200),
    row('3', 200),
    row('4', 200),
    row('5', 300),
    row('6', 250, { printerKey: 'p2' }),
    row('7', 400, { farmId: otherFarmId }),
  ]

  it('walks tied end times once each, with cursors the parser accepts', async () => {
    const { list, jobQueries } = fakeStore(rows)
    const seen: string[] = []
    let before: string | null = null
    do {
      const result: Awaited<ReturnType<typeof page>> = await page(list, {
        printerKey: 'p1',
        before,
      })
      expect(result.jobs.length).toBeLessThanOrEqual(2)
      seen.push(...result.jobs.map((job) => job.id))
      before = result.nextBefore
      if (before !== null)
        expect(
          parseJobHistoryQuery(
            `/api/job-history?farmId=${farmId}&printerKey=p1&limit=2&before=${before}`,
          ).before,
        ).toBe(before)
    } while (before !== null && seen.length <= rows.length)
    expect(seen).toEqual(['5', '4', '3', '2', '1'])
    expect(jobQueries.map((values) => [values[0], values[1]])).toEqual(
      Array(3).fill([farmId, 'p1']),
    )
    // One extra row is fetched only to learn whether another page exists.
    expect(jobQueries.map((values) => values.at(-1))).toEqual([3, 3, 3])
  })

  it('offers no further cursor when the page is exactly full', async () => {
    const { list } = fakeStore([row('1', 100), row('2', 200)])
    expect((await page(list)).nextBefore).toBeNull()
    expect(await page(fakeStore([]).list)).toMatchObject({
      jobs: [],
      nextBefore: null,
    })
  })

  it('keeps the printer and farm scope when a cursor is reused', async () => {
    const { list } = fakeStore(rows)
    const first = await page(list, { printerKey: 'p1' })
    const other = await page(list, {
      printerKey: 'p2',
      before: first.nextBefore,
    })
    expect(other.jobs).toEqual([])
    expect(
      (await page(list, { printerKey: 'p2' })).jobs.map((job) => job.id),
    ).toEqual(['6'])
    expect((await page(list, { printerKey: 'missing' })).jobs).toEqual([])
  })

  it('splits the largest cursor without losing precision', async () => {
    const { list, jobQueries } = fakeStore([])
    await page(list, { before: `${maxEndedAt}-${maxId}` })
    expect(jobQueries[0]?.slice(3, 6)).toEqual([maxEndedAt, maxEndedAt, maxId])
  })

  it('omits NULL columns, keeps zeros and never returns a plate alone', async () => {
    const { list } = fakeStore([
      row('1', 1, { plate: 2, filamentUsage: [] }),
      row('2', 2, {
        printDurationSeconds: 0,
        totalDurationSeconds: 0,
      }),
    ])
    expect((await page(list)).jobs).toStrictEqual([
      {
        id: '2',
        printerKey: 'p1',
        outcome: 'completed',
        endedAt: 2,
        printDurationSeconds: 0,
        totalDurationSeconds: 0,
      },
      { id: '1', printerKey: 'p1', outcome: 'completed', endedAt: 1 },
    ])
  })

  it('rejects out-of-range input before opening a transaction', async () => {
    const { list, begin } = fakeStore(rows)
    for (const input of [
      { limit: 0 },
      { limit: 51 },
      { limit: 1.5 },
      { limit: Number.NaN },
      { before: '' },
      { before: `1-${'1'.repeat(19)}` },
      { farmId: '' },
      { farmId: farmId.toUpperCase() },
      { farmId: `${farmId}\n` },
      { sessionRecordId: '' },
      { sessionRecordId: 'a'.repeat(129) },
      { policy: { idleTimeoutMs: 0 } },
    ])
      expect(await list(input), JSON.stringify(input)).toEqual({
        ok: false,
        reason: 'invalid-input',
      })
    expect(begin).not.toHaveBeenCalled()
  })

  it('never reads jobs for an unknown role', async () => {
    const { list, jobQueries } = fakeStore(rows, 'guest')
    expect(await list()).toEqual({ ok: false, reason: 'forbidden' })
    expect(jobQueries).toEqual([])
  })
})
