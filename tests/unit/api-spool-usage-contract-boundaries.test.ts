import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Pure boundary coverage for the spool usage service. The database driver, role
 * check and session cookie are in-process doubles: no SQL is executed, so
 * constraints and the `used_weight` clamp stay with the Postgres suites.
 */
type Row = Record<string, unknown>
const state = vi.hoisted(() => ({
  config: {} as unknown,
  sql: undefined as unknown,
  connections: 0,
  originAllowed: true,
}))

// `nuxt/server` errors expose `status`; plain h3 v1 errors do not.
vi.mock('nuxt/server', () => ({
  createError: (input: object) =>
    Object.assign(new Error('request error'), input),
  useRuntimeConfig: () => ({ spoolUsage: state.config }),
}))
vi.mock('postgres', () => ({
  default: () => {
    state.connections++
    return state.sql
  },
}))
vi.mock('../../apps/farm/server/services/spool-usage-role.ts', () => ({
  validateSpoolUsageRole: async () => {},
}))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: () => ({ idleTimeoutMs: 300_000 }),
}))
vi.mock('../../apps/farm/server/services/authenticated-session.ts', () => ({
  authResponse: () => {},
  mutation: () => {
    if (!state.originAllowed)
      throw Object.assign(new Error('origin'), { status: 403 })
  },
  sealedSessionRecordId: async () => 'session-1',
}))

import {
  body,
  closeSpoolUsageRuntime,
  spoolInventoryReport,
  spoolUsageFeature,
  spoolUsageReport,
  spoolUsageRuntime,
  usageQuery,
} from '../../apps/farm/server/services/spool-usage.ts'
import type { UsageOperation } from '../../apps/farm/server/storage/postgres-spool-usage.ts'

const FARM = '11111111-1111-4111-8111-111111111111'
const OTHER_FARM = '22222222-2222-4222-8222-222222222222'
const PRINTER = '33333333-3333-4333-8333-333333333333'
const RECORD = '44444444-4444-4444-8444-444444444444'
const JOB = 9

interface UsageRow {
  farm: string
  id: string
  jobId: number | null
  grams: number
  source: string
}

/** Answers only the statements these paths issue; anything else fails loudly. */
function fakeDatabase() {
  const db = {
    role: 'operator' as string,
    revoked: false,
    failure: undefined as Error | undefined,
    records: [] as UsageRow[],
    /** Gram deltas sent to `farm.spools.used_weight`. */
    deltas: [] as number[],
    statements: 0,
  }
  const answer = (text: string, values: unknown[]): Row[] => {
    const now = Date.now()
    if (text.includes('FROM farm.session_accounts'))
      return [{ id: 'account', sessionVersion: 1, disabled: false }]
    if (text.startsWith('SELECT id, account_id AS'))
      return [
        {
          id: 'session-1',
          accountId: 'account',
          accountVersion: 1,
          createdAt: now - 1000,
          lastSeenAt: now - 1000,
          absoluteExpiresAt: now + 3_600_000,
          revokedAt: null,
        },
      ]
    if (text.includes('FROM farm.memberships'))
      return values[0] === FARM
        ? [{ role: db.role, revoked_at: db.revoked ? 1 : null }]
        : []
    if (text.includes('pg_advisory_xact_lock')) return []
    if (text.startsWith('UPDATE farm.account_sessions')) return []
    if (text.startsWith('INSERT INTO farm.spool_usage_records')) {
      // Telemetry inserts are VALUES; manual and API inserts are INSERT..SELECT.
      const telemetry = text.includes("'telemetry'")
      const record = {
        farm: values[0] as string,
        id: values[1] as string,
        jobId: values[telemetry ? 3 : 2] as number | null,
        grams: values[telemetry ? 5 : 4] as number,
        source: telemetry ? 'telemetry' : (values[5] as string),
      }
      db.records.push(record)
      return [{ id: record.id }]
    }
    if (text.startsWith('SELECT spool_id::float8'))
      return db.records
        .filter((r) => r.farm === values[0] && r.id === values[1])
        .map((r) => ({ spoolId: 1, grams: r.grams, printerId: null }))
    if (text.startsWith('UPDATE farm.spool_usage_records')) {
      const record = db.records.find((r) => r.id === values[3])
      if (record) record.grams = values[0] as number
      return []
    }
    if (text.startsWith('SELECT filament_id::float8'))
      return [{ filamentId: 2 }]
    if (text.startsWith('SELECT sum(GREATEST')) return [{ remaining: 500 }]
    if (text.startsWith('UPDATE farm.spools SET used_weight')) {
      db.deltas.push(values[0] as number)
      return []
    }
    if (text.startsWith('SELECT COALESCE(f.low_stock'))
      return [{ threshold: null, name: 'PLA', material: 'PLA' }]
    if (text.startsWith('SELECT agent_id AS'))
      return [
        {
          agentId: PRINTER,
          printerKey: 'p1',
          usage: [{ tool: 'T0', grams: 12 }],
          endedAt: 10_000,
          printSeconds: 5,
          totalSeconds: 5,
        },
      ]
    if (text.startsWith('SELECT 1 FROM farm.spool_usage_records'))
      return db.records.some(
        (r) => r.jobId === values[1] && r.source === 'telemetry',
      )
        ? [{}]
        : []
    if (text.startsWith('SELECT id FROM farm.printer_assignments'))
      return [{ id: PRINTER }]
    if (text.startsWith('SELECT a.spool_id'))
      return [
        {
          spoolId: 1,
          slotKind: 'toolhead',
          slotIndex: 0,
          diameter: 1.75,
          density: 1.24,
        },
      ]
    if (text.startsWith('SELECT default_low_stock_threshold_grams'))
      return [{ defaultLowStockThresholdGrams: null, currency: 'BRL' }]
    if (text.startsWith('INSERT INTO farm.spool_farm_settings')) return []
    if (text.startsWith('UPDATE farm.spool_filaments'))
      return [{ id: values[2] }]
    // Report fragments and report rows.
    if (text.startsWith('WITH r AS') || text.startsWith('count(*)::int'))
      return []
    if (text.includes('FROM r GROUP BY'))
      return [
        {
          filamentId: 2,
          filamentName: '=HYPERLINK("x")',
          material: 'PLA',
          records: 1,
          grams: 12,
          cost: null,
          unpricedRecords: 1,
        },
      ]
    if (text.startsWith('SELECT f.material, s.location')) return []
    if (text.startsWith('SELECT id::float8 AS id, name')) return []
    throw new Error(`Unexpected statement: ${text}`)
  }
  const tx = Object.assign(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      db.statements++
      if (db.failure) throw db.failure
      return answer(strings.join('?').replace(/\s+/g, ' ').trim(), values)
    },
    { unsafe: (text: string) => text },
  )
  const sql = Object.assign(tx, {
    begin: async <T>(work: (t: typeof tx) => Promise<T>) => work(tx),
    end: async () => {},
  })
  return { db, sql }
}

let db: ReturnType<typeof fakeDatabase>['db']

beforeEach(() => {
  const fake = fakeDatabase()
  db = fake.db
  state.sql = fake.sql
  state.connections = 0
  state.originAllowed = true
  state.config = {
    enabled: true,
    databaseUrl: 'postgres://user:secret@db.invalid/farm',
  }
})
afterEach(async () => {
  vi.useRealTimers()
  await closeSpoolUsageRuntime()
})

const json = (payload: BodyInit, headers: Record<string, string> = {}) =>
  new Request('http://localhost/usage', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: payload,
    duplex: 'half',
  } as RequestInit)

const event = (req: Request) => ({ req, res: { headers: new Headers() } })
const get = (query = '') => event(new Request(`http://localhost/usage${query}`))

const post = (
  op: UsageOperation,
  payload: string | Record<string, unknown>,
  supplied: Record<string, unknown> = {},
  farm = FARM,
) =>
  spoolUsageFeature(
    event(
      json(typeof payload === 'string' ? payload : JSON.stringify(payload)),
    ),
    farm,
    op,
    supplied,
  )

/** Sends `text` and then never finishes the upload. */
function stalled(text: string) {
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text))
    },
    cancel() {
      cancelled = true
    },
  })
  return { req: json(stream), cancelled: () => cancelled }
}

const noWrites = () => {
  expect(db.records).toEqual([])
  expect(db.deltas).toEqual([])
}

describe('request body bounds', () => {
  it.each([
    ['a complete-looking object', '{"spoolId":1,"grams":5}'],
    ['a partial object', '{"spoolId":1,'],
  ])(
    'times out with 408 when an upload stalls after %s',
    async (_name, text) => {
      vi.useFakeTimers()
      const upload = stalled(text)
      const outcome = expect(body(upload.req)).rejects.toMatchObject({
        status: 408,
      })
      await vi.advanceTimersByTimeAsync(5000)
      await outcome
      expect(upload.cancelled()).toBe(true)
    },
  )

  it('records nothing for an upload that never finished', async () => {
    vi.useFakeTimers()
    const upload = stalled('{"spoolId":1,"grams":5}')
    const outcome = expect(
      spoolUsageFeature(event(upload.req), FARM, 'usage-record'),
    ).rejects.toMatchObject({ status: 408 })
    await vi.advanceTimersByTimeAsync(5000)
    await outcome
    expect(db.statements).toBe(0)
    noWrites()
  })

  it.each([
    ['another media type', json('{}', { 'content-type': 'text/plain' }), 415],
    ['a content encoding', json('{}', { 'content-encoding': 'gzip' }), 415],
    ['an oversized payload', json(`{"a":"${'x'.repeat(8192)}"}`), 413],
    ['malformed JSON', json('{'), 400],
    ['an array', json('[]'), 400],
    ['null', json('null'), 400],
    ['invalid UTF-8', json(new Uint8Array([123, 34, 255, 34, 125])), 400],
    [
      'no payload',
      new Request('http://localhost/usage', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      }),
      400,
    ],
  ])('refuses %s', async (_name, request, status) => {
    await expect(body(request)).rejects.toMatchObject({ status })
  })

  it('accepts an object with a charset parameter', async () => {
    await expect(
      body(
        json('{"grams":1}', {
          'content-type': 'application/json; charset=utf-8',
        }),
      ),
    ).resolves.toEqual({ grams: 1 })
  })
})

describe('query bounds', () => {
  it('refuses duplicate and unknown keys', () => {
    for (const query of [
      'spoolId=1&spoolId=2',
      'limit=1&limit=1',
      'format=csv&format=json',
      'farmId=' + OTHER_FARM,
      '__proto__=1',
      'constructor=1',
    ])
      expect(() => usageQuery(`/usage?${query}`), query).toThrowError(
        expect.objectContaining({ status: 400 }),
      )
  })

  it.each(['NaN', 'Infinity', '1e3', '-1', '1.5', '0x10', '', '1'.repeat(17)])(
    'never turns %j into a usable number',
    async (value) => {
      expect(usageQuery(`/usage?limit=${value}`).limit).toBeNaN()
      await expect(
        spoolUsageFeature(
          get(),
          FARM,
          'usage-list',
          usageQuery(`/usage?spoolId=${value}`),
        ),
      ).rejects.toMatchObject({ status: 400 })
    },
  )
})

describe('gram accounting', () => {
  // Raw JSON: `1e400` parses to Infinity, which JSON.stringify cannot produce.
  it.each(['1e400', '-1e400', '-1', '-0.001', '0', '1000000.5', '"5"', 'null'])(
    'refuses to record %s grams',
    async (grams) => {
      await expect(
        post('usage-record', `{"spoolId":1,"grams":${grams}}`),
      ).rejects.toMatchObject({ status: 400 })
      noWrites()
    },
  )

  it.each(['1e400', '-1', '1000000.5', 'null'])(
    'refuses to correct a record to %s grams',
    async (grams) => {
      db.records.push({
        farm: FARM,
        id: RECORD,
        jobId: null,
        grams: 20,
        source: 'manual',
      })
      await expect(
        post('usage-correct', `{"grams":${grams}}`, { id: RECORD }),
      ).rejects.toMatchObject({ status: 400 })
      expect(db.records[0]?.grams).toBe(20)
      expect(db.deltas).toEqual([])
    },
  )

  it('returns exactly the recorded grams when corrected to zero, once', async () => {
    const created = (await post('usage-record', {
      spoolId: 1,
      grams: 20,
    })) as { id: string }
    await post('usage-correct', { grams: 0 }, { id: created.id })
    await post('usage-correct', { grams: 0 }, { id: created.id })
    expect(db.deltas).toEqual([20, -20, 0])
  })

  it('takes the record id from the route, not from the body', async () => {
    db.records.push({
      farm: FARM,
      id: RECORD,
      jobId: null,
      grams: 20,
      source: 'manual',
    })
    await expect(
      post(
        'usage-correct',
        { id: RECORD, grams: 1 },
        { id: '55555555-5555-4555-8555-555555555555' },
      ),
    ).rejects.toMatchObject({ status: 404 })
    expect(db.records[0]?.grams).toBe(20)
    expect(db.deltas).toEqual([])
  })

  it('reserves telemetry records for job completion, recorded once', async () => {
    await expect(
      post('usage-record', {
        spoolId: 1,
        grams: 5,
        jobId: JOB,
        source: 'telemetry',
      }),
    ).rejects.toMatchObject({ status: 400 })
    noWrites()
    const usage = await spoolUsageRuntime()
    await expect(usage.recordJob(FARM, JOB)).resolves.toMatchObject({
      records: 1,
    })
    await expect(usage.recordJob(FARM, JOB)).resolves.toMatchObject({
      records: 0,
    })
    expect(db.deltas).toEqual([12])
  })
})

describe('role and farm scope', () => {
  const writes: [UsageOperation, Record<string, unknown>][] = [
    ['usage-record', { spoolId: 1, grams: 5 }],
    ['usage-correct', { grams: 5 }],
    ['settings-set', { currency: 'BRL' }],
    ['filament-threshold', { filamentId: 2, thresholdGrams: 5 }],
  ]

  it.each(writes)('refuses %s from a viewer', async (op, payload) => {
    db.role = 'viewer'
    await expect(post(op, payload)).rejects.toMatchObject({ status: 403 })
    noWrites()
  })

  it.each(writes.slice(2))(
    'refuses %s from an operator',
    async (op, payload) => {
      await expect(post(op, payload)).rejects.toMatchObject({ status: 403 })
    },
  )

  it.each(writes)(
    'hides another farm and revoked members on %s',
    async (op, payload) => {
      db.role = 'owner'
      await expect(post(op, payload, {}, OTHER_FARM)).rejects.toMatchObject({
        status: 404,
      })
      db.revoked = true
      await expect(post(op, payload)).rejects.toMatchObject({ status: 404 })
      noWrites()
    },
  )

  it('lets a viewer read without a mutation origin check', async () => {
    db.role = 'viewer'
    state.originAllowed = false
    await expect(
      spoolUsageFeature(get(), FARM, 'settings-get'),
    ).resolves.toMatchObject({ currency: 'BRL' })
  })

  it('stops a refused origin before the database', async () => {
    state.originAllowed = false
    await expect(
      post('usage-record', { spoolId: 1, grams: 5 }),
    ).rejects.toMatchObject({ status: 403 })
    expect(state.connections).toBe(0)
    expect(db.statements).toBe(0)
  })

  it('refuses a farm id that is not a UUID', async () => {
    await expect(
      post('usage-record', { spoolId: 1, grams: 5 }, {}, 'farm'),
    ).rejects.toMatchObject({ status: 400 })
    expect(db.statements).toBe(0)
  })
})

describe('failure and report responses', () => {
  it('is absent and opens no connection when disabled', async () => {
    state.config = { enabled: 'true', databaseUrl: 'postgres://u:p@h/d' }
    await expect(
      spoolUsageFeature(get(), FARM, 'settings-get'),
    ).rejects.toMatchObject({ status: 404 })
    expect(state.connections).toBe(0)
  })

  it('hides database errors behind a generic 503', async () => {
    db.failure = new Error('password authentication failed for secret')
    const error = await spoolUsageFeature(get(), FARM, 'settings-get').catch(
      (e: unknown) => e as Error,
    )
    expect(error).toMatchObject({
      status: 503,
      message: 'Recurso indisponível.',
    })
  })

  it('serves usage CSV as a neutralised attachment', async () => {
    const request = get('?format=csv')
    await expect(spoolUsageReport(request, FARM)).resolves.toBe(
      'filamentId,filamentName,material,records,grams,cost,unpricedRecords,currency\r\n' +
        '2,"\'=HYPERLINK(""x"")",PLA,1,12,,1,BRL\r\n',
    )
    expect(request.res.headers.get('content-disposition')).toBe(
      'attachment; filename="usage-by-filament.csv"',
    )
    expect(request.res.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('refuses unsupported report formats, views and filters', async () => {
    await expect(
      spoolUsageReport(get('?format=xml'), FARM),
    ).rejects.toMatchObject({ status: 400 })
    for (const query of ['?format=xml', '?view=all', '?spoolId=1'])
      await expect(
        spoolInventoryReport(get(query), FARM),
        query,
      ).rejects.toMatchObject({ status: 400 })
    expect(db.statements).toBe(0)
  })
})
