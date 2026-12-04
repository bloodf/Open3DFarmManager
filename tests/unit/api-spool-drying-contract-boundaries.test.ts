import type { RequestEvent } from 'nuxt/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { SESSION_COOKIE_NAME } from '../../apps/farm/server/utils/auth/boundary.ts'
import type { FeatureOperation } from '../../apps/farm/server/storage/postgres-spool-drying.ts'

// The real service, session cookie guard, origin check and storage class run
// over synthetic runtime config, cookie unsealing and an in-memory SQL tag.
// Nothing connects or executes SQL; this is not PostgreSQL evidence.
const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  sessionRecordId: 'boundary-session' as unknown,
  postgres: vi.fn(),
}))

vi.mock('postgres', () => ({ default: mocks.postgres }))
vi.mock('nuxt/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('nuxt/server')>()),
  useRuntimeConfig: () => mocks.config,
  useSession: async () => ({
    data: { sessionRecordId: mocks.sessionRecordId },
  }),
}))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: () => ({
    origin: 'https://farm.example.invalid',
    idleTimeoutMs: 60_000,
    cookie: {},
  }),
}))
vi.mock('../../apps/farm/server/utils/auth/password.ts', () => ({}))

const origin = 'https://farm.example.invalid'
const farmId = '11111111-1111-4111-8111-111111111111'
const otherFarmId = '44444444-4444-4444-8444-444444444444'
const logId = '22222222-2222-4222-8222-222222222222'

type Role = 'owner' | 'admin' | 'operator' | 'viewer'

function database(
  options: {
    role?: Role
    revokedMember?: boolean
    revokedSession?: boolean
    allowedLogin?: boolean
    failWith?: Error
  } = {},
) {
  const feature: { statement: string; args: unknown[] }[] = []
  const touches: unknown[][] = []
  const members: unknown[][] = []
  const now = Date.now()
  const tag = async (parts: TemplateStringsArray, ...args: unknown[]) => {
    const statement = parts.join('?').replace(/\s+/g, ' ').trim()
    if (statement.startsWith('SELECT pg_has_role'))
      return [{ allowed: options.allowedLogin ?? true }]
    if (statement.startsWith('SELECT id, session_version'))
      return [{ id: 'account', sessionVersion: 0, disabled: false }]
    if (statement.startsWith('SELECT id, account_id'))
      return [
        {
          id: 'boundary-session',
          accountId: 'account',
          accountVersion: 0,
          createdAt: now - 1000,
          lastSeenAt: now - 1000,
          absoluteExpiresAt: now + 3_600_000,
          revokedAt: options.revokedSession ? now - 500 : null,
        },
      ]
    if (statement.startsWith('SELECT role')) {
      members.push(args)
      // The synthetic account is a member of farmId only.
      return args[0] === farmId
        ? [
            {
              role: options.role ?? 'owner',
              revoked_at: options.revokedMember ? now - 500 : null,
            },
          ]
        : []
    }
    if (statement.startsWith('UPDATE farm.account_sessions')) {
      touches.push(args)
      return []
    }
    feature.push({ statement, args })
    if (options.failWith) throw options.failWith
    return [{ id: logId }]
  }
  const sql = Object.assign(tag, {
    begin: async (work: (tx: typeof tag) => Promise<unknown>) => work(tag),
    end: vi.fn(async () => {}),
  })
  mocks.postgres.mockReturnValue(sql)
  return { feature, touches, members, end: sql.end }
}

function request(
  options: {
    method?: 'GET' | 'POST'
    body?: unknown
    origin?: string | null
    cookie?: boolean
  } = {},
) {
  const method = options.method ?? 'POST'
  const headers = new Headers()
  if (options.cookie ?? true)
    headers.set('cookie', `${SESSION_COOKIE_NAME}=sealed`)
  if (options.origin !== null) headers.set('origin', options.origin ?? origin)
  if (method === 'POST') headers.set('content-type', 'application/json')
  return {
    req: new Request(`${origin}/synthetic`, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(options.body ?? {}) : null,
    }),
    res: { headers: new Headers() },
  } as unknown as Pick<RequestEvent, 'req' | 'res'>
}

/** A fresh module per call so the cached runtime never leaks between tests. */
async function run(
  op: FeatureOperation,
  event = request(),
  farm = farmId,
  supplied: Record<string, unknown> = {},
) {
  const { spoolFeature } =
    await import('../../apps/farm/server/services/spool-drying.ts')
  return spoolFeature(event, farm, op, supplied)
}

const drying = {
  spoolId: 1,
  startedAt: 200,
  endedAt: 300,
  temperatureCelsius: 45,
  notes: null,
}
const humidity = {
  spoolId: 1,
  humidityPercent: 33,
  source: 'manual',
  recordedAt: 400,
}

beforeEach(() => {
  vi.resetModules()
  mocks.postgres.mockReset()
  mocks.sessionRecordId = 'boundary-session'
  mocks.config = {
    spoolFeatures: {
      enabled: true,
      databaseUrl: 'postgres://feature:synthetic@db.example.invalid/farm',
    },
  }
})

describe('runtime availability', () => {
  test.each([
    ['absent', undefined],
    ['disabled', { enabled: false, databaseUrl: '' }],
    ['not strictly enabled', { enabled: 'true', databaseUrl: 'postgres://x' }],
  ])(
    'answers 404, not an outage, when the feature is %s',
    async (_, config) => {
      database()
      mocks.config = { spoolFeatures: config }
      await expect(
        run('drying-create', request({ body: drying })),
      ).rejects.toMatchObject({ status: 404, message: 'Recurso indisponível.' })
      expect(mocks.postgres).not.toHaveBeenCalled()
    },
  )

  test('answers 503 for an unusable URL without connecting', async () => {
    database()
    mocks.config = {
      spoolFeatures: {
        enabled: true,
        databaseUrl: 'https://db.example.invalid',
      },
    }
    await expect(
      run('drying-create', request({ body: drying })),
    ).rejects.toMatchObject({ status: 503 })
    expect(mocks.postgres).not.toHaveBeenCalled()
  })

  test('answers 503 and closes a login that fails the role check', async () => {
    const db = database({ allowedLogin: false })
    await expect(
      run('drying-create', request({ body: drying })),
    ).rejects.toMatchObject({ status: 503 })
    expect(db.end).toHaveBeenCalledOnce()
    expect(db.feature).toEqual([])
  })

  test('hides storage failure details behind 503', async () => {
    const db = database({ failWith: new Error('synthetic storage detail') })
    await expect(
      run('drying-create', request({ body: drying })),
    ).rejects.toMatchObject({ status: 503, message: 'Recurso indisponível.' })
    expect(db.touches).toEqual([])
  })
})

describe('session, origin, farm and role binding', () => {
  test.each([
    ['missing origin', request({ origin: null, body: drying }), 403],
    [
      'foreign origin',
      request({ origin: 'https://evil.example.invalid', body: drying }),
      403,
    ],
    ['missing cookie', request({ cookie: false, body: drying }), 401],
  ])('refuses %s before opening storage', async (_, event, status) => {
    database()
    await expect(run('drying-create', event)).rejects.toMatchObject({ status })
    expect(mocks.postgres).not.toHaveBeenCalled()
  })

  test('refuses a malformed sealed session ID before storage', async () => {
    database()
    mocks.sessionRecordId = 'not a session'
    await expect(
      run('drying-create', request({ body: drying })),
    ).rejects.toMatchObject({ status: 401 })
    expect(mocks.postgres).not.toHaveBeenCalled()
  })

  test.each([
    ['a revoked session', { revokedSession: true }, farmId, 401],
    ['a revoked membership', { revokedMember: true }, farmId, 404],
    ['another farm', {}, otherFarmId, 404],
    ['a malformed farm ID', {}, 'not-a-farm', 400],
  ])(
    'refuses %s without touching spool data',
    async (_, options, farm, status) => {
      const db = database(options)
      await expect(
        run('drying-create', request({ body: drying }), farm),
      ).rejects.toMatchObject({ status })
      expect(db.feature).toEqual([])
      expect(db.touches).toEqual([])
    },
  )

  test.each([
    ['drying-create', drying],
    ['drying-end', { id: logId, endedAt: 300 }],
    ['humidity-create', humidity],
  ] as const)('refuses a viewer %s', async (op, body) => {
    const db = database({ role: 'viewer' })
    await expect(run(op, request({ body }))).rejects.toMatchObject({
      status: 403,
    })
    expect(db.feature).toEqual([])
    expect(db.touches).toEqual([])
  })

  test.each(['owner', 'admin', 'operator'] as const)(
    'binds an %s write to the route farm, not the body',
    async (role) => {
      const db = database({ role })
      await expect(
        run(
          'drying-create',
          request({
            body: { ...drying, farmId: otherFarmId, role: 'owner' },
          }),
        ),
      ).resolves.toEqual({ id: logId })
      expect(db.members).toEqual([[farmId, 'account']])
      expect(db.feature).toHaveLength(1)
      expect(db.feature[0]!.args).toContain(farmId)
      expect(db.feature[0]!.args).not.toContain(otherFarmId)
      expect(db.touches).toHaveLength(1)
    },
  )

  test('lets a viewer read with the supplied query and no origin', async () => {
    const db = database({ role: 'viewer' })
    await run('drying-list', request({ method: 'GET', origin: null }), farmId, {
      spoolId: 7,
    })
    expect(db.feature).toHaveLength(1)
    expect(db.feature[0]!.args).toEqual([farmId, 7])
  })
})

describe('malformed input is refused before spool storage', () => {
  const badIds = [0, -1, 1.5, '1', null, Number.MAX_SAFE_INTEGER + 1]
  const badTimes = [-1, 1.5, '200', null, Number.MAX_SAFE_INTEGER + 1]

  async function refused(op: FeatureOperation, body: unknown) {
    const db = database()
    await expect(run(op, request({ body }))).rejects.toMatchObject({
      status: 400,
    })
    expect(db.feature).toEqual([])
    expect(db.touches).toEqual([])
  }

  test.each(badIds)('drying-create spool ID %j', async (spoolId) => {
    await refused('drying-create', { ...drying, spoolId })
  })

  // A null spool ID is the valid "slot only" form for humidity.
  test.each(badIds.filter((value) => value !== null))(
    'humidity-create spool ID %j',
    async (spoolId) => {
      await refused('humidity-create', { ...humidity, spoolId })
    },
  )

  // Query strings reach the service through Number(), so absent is 0 and
  // non-numeric text is NaN.
  test.each([0, Number.NaN, -3, 2.5])(
    'drying-list and spool lookup ID %s',
    async (spoolId) => {
      for (const op of ['drying-list', 'spool'] as const) {
        const db = database()
        vi.resetModules()
        await expect(
          run(op, request({ method: 'GET' }), farmId, { spoolId }),
        ).rejects.toMatchObject({ status: 400 })
        expect(db.feature).toEqual([])
      }
    },
  )

  test.each([
    [[]],
    [[0]],
    [[1, 1]],
    [Array.from({ length: 101 }, (_, i) => i + 1)],
  ])('label spool IDs %j', async (spoolIds) => {
    const db = database()
    await expect(
      run('labels', request({ method: 'GET' }), farmId, { spoolIds }),
    ).rejects.toMatchObject({ status: 400 })
    expect(db.feature).toEqual([])
  })

  test.each(badTimes)('drying start time %j', async (startedAt) => {
    await refused('drying-create', { ...drying, startedAt })
  })

  // A null end time is the valid "still drying" form on create.
  test.each([...badTimes.filter((value) => value !== null), 199])(
    'drying-create end time %j',
    async (endedAt) => {
      await refused('drying-create', { ...drying, endedAt })
    },
  )

  test.each(badTimes)('drying-end end time %j', async (endedAt) => {
    await refused('drying-end', { id: logId, endedAt })
  })

  test.each(badTimes)('humidity record time %j', async (recordedAt) => {
    await refused('humidity-create', { ...humidity, recordedAt })
  })

  test.each([[[]], ['text'], [null]])('non-object body %j', async (body) => {
    database()
    const event = request()
    const invalid = new Request(event.req.url, {
      method: 'POST',
      headers: event.req.headers,
      body: JSON.stringify(body),
    })
    await expect(
      run('drying-create', { ...event, req: invalid } as typeof event),
    ).rejects.toMatchObject({ status: 400 })
    expect(mocks.postgres).not.toHaveBeenCalled()
  })
})

// Cancelling a reader settles its pending read as a finished upload, so the
// deadline has to refuse the request before it releases the stream.
describe('an upload that stalls never reaches spool storage', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  /** Sends `text` and, unless `finished`, never ends the upload. */
  function uploading(text: string, finished: boolean) {
    let cancelled = false
    let waiting = false
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text))
        if (finished) controller.close()
      },
      pull() {
        waiting = true
      },
      cancel() {
        cancelled = true
      },
    })
    const headers = new Headers()
    headers.set('cookie', `${SESSION_COOKIE_NAME}=sealed`)
    headers.set('origin', origin)
    headers.set('content-type', 'application/json')
    return {
      event: {
        req: new Request(`${origin}/synthetic`, {
          method: 'POST',
          headers,
          body: stream,
          duplex: 'half',
        } as RequestInit),
        res: { headers: new Headers() },
      } as unknown as Pick<RequestEvent, 'req' | 'res'>,
      cancelled: () => cancelled,
      waiting: () => waiting,
    }
  }

  /** Lets queued work run while the fake clock stays before the deadline. */
  async function settle(predicate: () => boolean) {
    for (let i = 0; i < 200 && !predicate(); i++)
      await vi.advanceTimersByTimeAsync(0)
    expect(predicate()).toBe(true)
  }

  test.each([
    ['a complete-looking object', JSON.stringify(drying)],
    ['a partial object', JSON.stringify(drying).slice(0, 12)],
  ])('answers 408 when the upload stalls after %s', async (_name, text) => {
    const db = database()
    const { spoolFeature } =
      await import('../../apps/farm/server/services/spool-drying.ts')
    vi.useFakeTimers()
    const upload = uploading(text, false)
    const outcome = expect(
      spoolFeature(upload.event, farmId, 'drying-create'),
    ).rejects.toMatchObject({
      status: 408,
      message: 'Tempo de envio esgotado.',
    })
    // The bytes arrive, the reader then waits for more, and the existing 5 s
    // deadline is the only armed timer.
    await settle(upload.waiting)
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(5000)
    await outcome
    expect(upload.cancelled()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(mocks.postgres).not.toHaveBeenCalled()
    expect(db.feature).toEqual([])
    expect(db.touches).toEqual([])
  })

  test('accepts an upload that ends', async () => {
    const db = database()
    const { spoolFeature } =
      await import('../../apps/farm/server/services/spool-drying.ts')
    vi.useFakeTimers()
    const upload = uploading(JSON.stringify(drying), true)
    await expect(
      spoolFeature(upload.event, farmId, 'drying-create'),
    ).resolves.toEqual({ id: logId })
    expect(vi.getTimerCount()).toBe(0)
    expect(db.feature).toHaveLength(1)
  })
})
