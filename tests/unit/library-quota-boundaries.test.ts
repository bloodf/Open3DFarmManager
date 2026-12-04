/**
 * Boundary regressions for the library quota module. Pure: the database is a
 * recording double, so no SQL ever runs.
 */
import type { Sql } from 'postgres'
import { describe, expect, test } from 'vitest'
import {
  DEFAULT_QUOTA_BYTES,
  QUOTA_ENV,
  checkQuota,
  connectorReports,
  defaultQuotaBytes,
  quotaBasis,
  recordConnectorStorage,
  serverUsedBytes,
  summarizeUsage,
  type ConnectorStorageReport,
} from '../../apps/farm/server/utils/library/quota.ts'

const FARM = '11111111-1111-4111-8111-111111111111'
const AGENT = '22222222-2222-4222-8222-222222222222'
const NOW = 1_700_000_000_000
const MAX = Number.MAX_SAFE_INTEGER

interface Query {
  text: string
  values: unknown[]
}

/** Records the template text apart from the bound values. */
function database(rows: (text: string) => unknown[] = () => []) {
  const queries: Query[] = []
  let transactions = 0
  const query = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?').replace(/\s+/g, ' ')
    queries.push({ text, values })
    return rows(text)
  }
  const sql = Object.assign(query, {
    begin: async <T>(work: (tx: typeof query) => Promise<T>) => {
      transactions++
      return work(query)
    },
  }) as unknown as Sql
  return { sql, queries, transactions: () => transactions }
}

const writes = (queries: Query[]) =>
  queries.filter(({ text }) => /\b(INSERT|UPDATE|DELETE)\b/.test(text))

describe('default quota from the environment', () => {
  const from = (value: string | undefined) =>
    defaultQuotaBytes({ [QUOTA_ENV]: value })

  test('unset and empty keep 20 GiB; explicit zero is zero, not the default', () => {
    expect(DEFAULT_QUOTA_BYTES).toBe(21_474_836_480)
    expect(from(undefined)).toBe(DEFAULT_QUOTA_BYTES)
    expect(from('')).toBe(DEFAULT_QUOTA_BYTES)
    expect(from('0')).toBe(0)
  })

  test('accepts up to the largest safe integer', () => {
    expect(from('1')).toBe(1)
    expect(from(String(MAX))).toBe(MAX)
  })

  test.each([
    '9007199254740992',
    '9999999999999999',
    '00000000000000001',
    ' ',
    ' 1',
    '1 ',
    '1\n',
    '+1',
    '-0',
    '1.0',
    '1e3',
    '0x10',
    '1_000',
    '20GiB',
    'Infinity',
    'NaN',
  ])('refuses %j instead of guessing a limit', (value) => {
    expect(() => from(value)).toThrow(
      new Error(`${QUOTA_ENV} must be a whole number of bytes`),
    )
  })
})

describe('quota decision', () => {
  test('fits exactly and refuses one byte more, up to the largest safe integer', () => {
    const basis = { usedBytes: MAX - 1, quotaBytes: MAX }
    expect(checkQuota('server', basis, 1)).toEqual({ ok: true })
    expect(checkQuota('server', basis, 2)).toMatchObject({
      ok: false,
      availableBytes: 1,
    })
  })

  test('a zero quota refuses any byte', () => {
    const basis = { usedBytes: 0, quotaBytes: 0 }
    expect(checkQuota('connector', basis, 0)).toEqual({ ok: true })
    expect(checkQuota('connector', basis, 1)).toMatchObject({
      ok: false,
      availableBytes: 0,
    })
  })

  test('usage above a lowered quota leaves zero free, never a negative figure', () => {
    expect(
      checkQuota('server', { usedBytes: 200, quotaBytes: 100 }, 1),
    ).toMatchObject({ ok: false, availableBytes: 0 })
  })

  test.each([
    [{ usedBytes: Number.NaN, quotaBytes: 100 }, 1],
    [{ usedBytes: 0, quotaBytes: Number.NaN }, 1],
    [{ usedBytes: 0, quotaBytes: 100 }, Number.NaN],
  ])('refuses when a figure is not a number (%o, %d)', (basis, incoming) => {
    expect(checkQuota('server', basis, incoming).ok).toBe(false)
  })

  test('one over-quota Connector does not take free space from another', () => {
    const usage = summarizeUsage('connector', { usedBytes: 0, quotaBytes: 0 }, [
      { agentId: AGENT, usedBytes: 30, quotaBytes: 10, reportedAt: NOW },
      { agentId: FARM, usedBytes: 0, quotaBytes: 50, reportedAt: NOW },
    ])
    expect(usage).toMatchObject({
      usedBytes: 30,
      quotaBytes: 60,
      availableBytes: 50,
    })
    expect(usage.connectors.map((c) => c.availableBytes)).toEqual([0, 50])
  })

  test('a Connector reporting a zero quota has reported', () => {
    expect(
      summarizeUsage('connector', { usedBytes: 0, quotaBytes: 0 }, [
        { agentId: AGENT, usedBytes: 0, quotaBytes: 0, reportedAt: NOW },
      ]).unreported,
    ).toBe(false)
  })
})

describe('quota queries stay scoped and parameterized', () => {
  test('server usage is bound to the farm and empty results count as zero', async () => {
    const db = database()
    expect(await serverUsedBytes(db.sql, FARM)).toBe(0)
    expect(db.queries).toHaveLength(1)
    expect(db.queries[0]!.values).toEqual([FARM])
    expect(db.queries[0]!.text).toContain('farm_id=?::uuid')
    expect(db.queries[0]!.text).toContain("storage_location='server'")
    expect(db.queries[0]!.text).toContain('purged_at IS NULL')
    expect(writes(db.queries)).toEqual([])
  })

  test('server basis keeps an explicit zero quota', async () => {
    const db = database(() => [{ used: 0 }])
    expect(await quotaBasis(db.sql, FARM, 'server', AGENT, 0)).toEqual({
      usedBytes: 0,
      quotaBytes: 0,
    })
    expect(db.queries.map((q) => q.values)).toEqual([[FARM]])
  })

  test('Connector basis is bound to both farm and Connector, ignoring the server quota', async () => {
    const db = database(() => [{ usedBytes: 4, quotaBytes: 0 }])
    expect(await quotaBasis(db.sql, FARM, 'connector', AGENT, MAX)).toEqual({
      usedBytes: 4,
      quotaBytes: 0,
    })
    expect(db.queries).toHaveLength(1)
    expect(db.queries[0]!.values).toEqual([FARM, AGENT])
    expect(db.queries[0]!.text).toContain(
      'farm_id=?::uuid AND agent_id=?::uuid',
    )
    expect(writes(db.queries)).toEqual([])
  })

  test('Connector reports are bound to the farm', async () => {
    const db = database()
    await connectorReports(db.sql, FARM)
    expect(db.queries[0]!.values).toEqual([FARM])
    expect(db.queries[0]!.text).toContain('WHERE farm_id=?::uuid')
    expect(writes(db.queries)).toEqual([])
  })
})

describe('Connector storage reports', () => {
  const report: ConnectorStorageReport = {
    farmId: FARM,
    agentId: AGENT,
    quotaBytes: 100,
    usedBytes: 10,
  }
  const badIds = [
    '',
    'not-a-uuid',
    `${FARM}\n`,
    ` ${FARM}`,
    `${FARM}0`,
    `${FARM}' OR '1'='1`,
  ]
  const badBytes: unknown[] = [
    -1,
    1.5,
    MAX + 1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '10',
    null,
    undefined,
  ]
  const malformed = [
    ...(['farmId', 'agentId'] as const).flatMap((field) =>
      badIds.map((value) => ({ field, value: value as unknown })),
    ),
    ...(['quotaBytes', 'usedBytes'] as const).flatMap((field) =>
      badBytes.map((value) => ({ field, value })),
    ),
  ]

  test.each(malformed)(
    'malformed $field ($value) reaches neither a transaction nor a query',
    async ({ field, value }) => {
      const db = database(() => [{}])
      expect(
        await recordConnectorStorage(
          db.sql,
          { ...report, [field]: value } as ConnectorStorageReport,
          NOW,
        ),
      ).toEqual({ ok: false, reason: 'invalid-input' })
      expect(db.transactions()).toBe(0)
      expect(db.queries).toEqual([])
    },
  )

  test.each([
    [0, 0],
    [0, 10],
    [MAX, MAX],
  ])(
    'stores quota %d with usage %d for the enrolled farm and Connector only',
    async (quotaBytes, usedBytes) => {
      const db = database(() => [{}])
      expect(
        await recordConnectorStorage(
          db.sql,
          { ...report, quotaBytes, usedBytes },
          NOW,
        ),
      ).toEqual({ ok: true })
      expect(db.transactions()).toBe(1)
      const [enrollment, upsert] = db.queries
      expect(enrollment!.text).toContain(
        "farm_id=?::uuid AND agent_id=?::uuid AND status='approved' FOR SHARE",
      )
      expect(enrollment!.values).toEqual([FARM, AGENT])
      expect(upsert!.text).toContain('ON CONFLICT (farm_id, agent_id)')
      expect(upsert!.values).toEqual([FARM, AGENT, quotaBytes, usedBytes, NOW])
      expect(db.queries).toHaveLength(2)
    },
  )

  test('a Connector without an approved enrollment writes nothing', async () => {
    const db = database()
    expect(await recordConnectorStorage(db.sql, report, NOW)).toEqual({
      ok: false,
      reason: 'forbidden',
    })
    expect(db.queries).toHaveLength(1)
    expect(writes(db.queries)).toEqual([])
  })
})
