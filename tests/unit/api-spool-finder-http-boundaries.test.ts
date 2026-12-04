import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * HTTP boundary of the spool finder scan: request parsing, session checks and
 * the status of each refusal. The session cookie, session store and spool
 * repository are in-process doubles; no server or database is involved.
 */
const session = vi.hoisted(() => ({ reads: 0 }))

vi.mock('nuxt/server', () => ({
  createError: (input: object) =>
    Object.assign(new Error('request error'), input),
  getCookie: () => 'sealed',
  getRequestIP: () => undefined,
  useSession: async () => {
    session.reads++
    return { data: { sessionRecordId: 'session-1' } }
  },
}))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: () => {
    throw new Error('configured auth must not be used')
  },
}))
vi.mock('../../apps/farm/server/utils/spool-library/runtime.ts', () => ({
  spoolLibraryRuntime: () => {
    throw new Error('configured storage must not be used')
  },
}))

import { SESSION_COOKIE_NAME } from '../../apps/farm/server/utils/auth/boundary.ts'
import {
  spoolFinderScan,
  type SpoolFinderHttpDependencies,
} from '../../apps/farm/server/utils/spool-library/finder-http.ts'

const FARM = '11111111-1111-4111-8111-111111111111'
const OTHER_FARM = '22222222-2222-4222-8222-222222222222'
const ORIGIN = 'https://farm.example.invalid'

function fakes() {
  const state = {
    access: 'write' as 'read' | 'write',
    revoked: false,
    scopeFailure: undefined as string | undefined,
    readFailure: undefined as string | undefined,
    writeFailure: undefined as string | undefined,
    archived: false,
    authorities: [] as unknown[],
    writes: [] as unknown[],
  }
  const spool = () => ({ id: 1, location: 'A1', archived: state.archived })
  const repository = {
    farmId: FARM,
    get access() {
      return state.access
    },
    spools: {
      get: async () =>
        state.readFailure
          ? { ok: false, reason: state.readFailure }
          : { ok: true, value: spool() },
      update: async (id: number, patch: { location: string }) => {
        state.writes.push([id, patch])
        return state.writeFailure
          ? { ok: false, reason: state.writeFailure }
          : { ok: true, value: { ...spool(), ...patch } }
      },
    },
  }
  const dependencies = {
    auth: {
      origin: ORIGIN,
      idleTimeoutMs: 300_000,
      cookie: {},
      sessions: {
        authorizeAndTouch: async () =>
          state.revoked
            ? { ok: false, reason: 'revoked' }
            : { ok: true, accountId: 'account-1' },
      },
    },
    storage: {
      withScope: async (
        authority: unknown,
        work: (value: unknown) => Promise<unknown>,
      ) => {
        state.authorities.push(authority)
        return state.scopeFailure
          ? { ok: false, reason: state.scopeFailure }
          : work(repository)
      },
    },
  } as unknown as SpoolFinderHttpDependencies
  return { state, dependencies }
}

interface RequestOptions {
  method?: string
  headers?: Record<string, string | null>
  body?: BodyInit | null
}

function event(options: RequestOptions = {}) {
  const method = options.method ?? 'POST'
  const headers = new Headers()
  for (const [name, value] of Object.entries({
    origin: ORIGIN,
    cookie: `${SESSION_COOKIE_NAME}=sealed`,
    'content-type': 'application/json',
    ...options.headers,
  }))
    if (value !== null) headers.set(name, value)
  const body =
    options.body === undefined
      ? JSON.stringify({ label: '#1', location: 'B2' })
      : options.body
  const req = new Request(`${ORIGIN}/api/spool-finder/${FARM}/scan`, {
    method,
    headers,
    ...(method === 'GET' || body === null ? {} : { body, duplex: 'half' }),
  } as RequestInit)
  return { req, res: { headers: new Headers(), status: 200 } }
}

/** A body that sends `chunks` and then stays open unless `end` says otherwise. */
function streamed(chunks: Uint8Array[], end?: 'close' | 'error') {
  const cancelled = vi.fn()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      if (end === 'close') controller.close()
    },
    pull(controller) {
      if (end === 'error') controller.error(new Error('connection reset'))
    },
    cancel: cancelled,
  })
  return { body, cancelled }
}

const utf8 = (text: string) => new TextEncoder().encode(text)

beforeEach(() => {
  session.reads = 0
})
afterEach(() => {
  vi.useRealTimers()
})

describe('spool finder scan authority', () => {
  it('takes the farm from the path and the session from the cookie only', async () => {
    const { state, dependencies } = fakes()
    const request = event({
      method: 'post',
      headers: { 'content-type': 'Application/JSON; charset=utf-8' },
      body: JSON.stringify({
        label: '#1',
        location: 'B2',
        farmId: OTHER_FARM,
      }),
    })

    await expect(
      spoolFinderScan(request, FARM, dependencies),
    ).resolves.toMatchObject({
      ok: true,
      status: 'moved',
      spoolId: 1,
      from: 'A1',
      to: 'B2',
    })
    expect(state.authorities).toEqual([
      {
        kind: 'session',
        sessionRecordId: 'session-1',
        policy: { idleTimeoutMs: 300_000 },
        farmId: FARM,
      },
    ])
    expect(state.writes).toEqual([[1, { location: 'B2' }]])
    expect(request.res.headers.get('cache-control')).toBe('no-store')
    expect(request.res.headers.get('referrer-policy')).toBe('no-referrer')
  })

  it.each([
    ['a malformed farm', 'not-a-farm', {}, 400],
    ['a read method', FARM, { method: 'GET' }, 405],
    [
      'a foreign origin',
      FARM,
      { headers: { origin: 'https://other.example.invalid' } },
      403,
    ],
    ['a missing origin', FARM, { headers: { origin: null } }, 403],
    ['a missing session cookie', FARM, { headers: { cookie: null } }, 401],
  ] satisfies [string, string, RequestOptions, number][])(
    'refuses %s without reading the body or opening storage',
    async (_name, farmId, options, status) => {
      const { state, dependencies } = fakes()
      const request = event(options)

      await expect(
        spoolFinderScan(request, farmId, dependencies),
      ).rejects.toMatchObject({ status })
      expect(request.req.bodyUsed).toBe(false)
      expect(state.authorities).toEqual([])
      expect(request.res.headers.get('cache-control')).toBe('no-store')
    },
  )

  it('refuses a revoked session before reading the body', async () => {
    const { state, dependencies } = fakes()
    state.revoked = true
    const request = event()

    await expect(
      spoolFinderScan(request, FARM, dependencies),
    ).rejects.toMatchObject({ status: 401 })
    expect(session.reads).toBe(1)
    expect(request.req.bodyUsed).toBe(false)
    expect(state.authorities).toEqual([])
  })
})

describe('spool finder scan body', () => {
  async function refused(options: RequestOptions, status: number) {
    const { state, dependencies } = fakes()
    await expect(
      spoolFinderScan(event(options), FARM, dependencies),
    ).rejects.toMatchObject({ status })
    expect(state.authorities).toEqual([])
    expect(state.writes).toEqual([])
  }

  it.each([
    ['no content type', { 'content-type': null }],
    ['a form content type', { 'content-type': 'text/plain' }],
    ['a content encoding', { 'content-encoding': 'gzip' }],
  ] satisfies [string, Record<string, string | null>][])(
    'answers 415 to %s',
    async (_name, headers) => {
      await refused({ headers, body: utf8('{}') }, 415)
    },
  )

  it.each([
    ['no body', null],
    ['an empty body', ''],
    ['truncated JSON', '{"label":"#1"'],
    ['a duplicated key', '{"label":"#1","location":"B2","location":"C3"}'],
    ['a top-level array', '["#1","B2"]'],
    ['a top-level null', 'null'],
    ['a top-level string', '"#1"'],
    ['deep nesting', '{"label":[["#1"]],"location":"B2"}'],
    ['too many fields', '{"label":"#1","location":"B2","a":1,"b":2}'],
    [
      'invalid UTF-8',
      Uint8Array.from([
        ...utf8('{"label":"#1","location":"'),
        0xff,
        ...utf8('"}'),
      ]),
    ],
  ] satisfies [string, BodyInit | null][])(
    'answers 400 to %s',
    async (_name, body) => {
      await refused({ body }, 400)
    },
  )

  it('answers 400 when the upload breaks off', async () => {
    await refused({ body: streamed([utf8('{')], 'error').body }, 400)
  })

  it('accepts 4096 bytes and stops an upload that passes them', async () => {
    const json = JSON.stringify({ label: '#1', location: 'B2' })
    const full = utf8(json.padEnd(4096, ' '))
    const { dependencies } = fakes()
    await expect(
      spoolFinderScan(event({ body: full }), FARM, dependencies),
    ).resolves.toMatchObject({ ok: true })

    const over = streamed([full, utf8(' ')])
    await refused({ body: over.body }, 413)
    expect(over.cancelled).toHaveBeenCalledOnce()
  })

  it('gives up on a stalled upload and cancels it', async () => {
    vi.useFakeTimers()
    const stalled = streamed([utf8('{"label":')])
    const result = refused({ body: stalled.body }, 408)

    await vi.advanceTimersByTimeAsync(5000)
    await result
    expect(stalled.cancelled).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('spool finder scan refusals', () => {
  type State = ReturnType<typeof fakes>['state']
  const scan = (fields: object) =>
    JSON.stringify({ label: '#1', location: 'B2', ...fields })
  const otherFarmLabel = `${ORIGIN}/api/farms/${OTHER_FARM}/spool-library/labels/spool/1`

  it.each([
    ['no location', '{"label":"#1"}', {}, 422, 'invalid-location', 0],
    [
      'a numeric location',
      scan({ location: 2 }),
      {},
      422,
      'invalid-location',
      0,
    ],
    ['an empty object', '{}', {}, 422, 'invalid-location', 0],
    ['a numeric label', scan({ label: 1 }), {}, 404, 'unknown-label', 0],
    [
      "another farm's label",
      scan({ label: otherFarmLabel }),
      {},
      404,
      'wrong-farm',
      0,
    ],
    ['an archived spool', scan({}), { archived: true }, 409, 'archived', 0],
    ['read access', scan({}), { access: 'read' }, 403, 'denied', 0],
    [
      'a forbidden farm',
      scan({}),
      { scopeFailure: 'forbidden' },
      403,
      'denied',
      0,
    ],
    [
      'unavailable storage',
      scan({}),
      { scopeFailure: 'unavailable' },
      503,
      'unavailable',
      0,
    ],
    [
      'an unreadable spool',
      scan({}),
      { readFailure: 'unavailable' },
      503,
      'unavailable',
      0,
    ],
    [
      'an unconfirmed write',
      scan({}),
      { writeFailure: 'unavailable' },
      502,
      'uncertain',
      1,
    ],
  ] satisfies [string, string, Partial<State>, number, string, number][])(
    'reports %s with its status and reason',
    async (_name, body, setup, status, reason, writes) => {
      const { state, dependencies } = fakes()
      Object.assign(state, setup)

      const error = await spoolFinderScan(
        event({ body }),
        FARM,
        dependencies,
      ).then(
        () => expect.unreachable('the scan must be refused'),
        (caught: { message: string }) => caught,
      )
      expect(error).toMatchObject({ status, data: { reason } })
      expect(error).toHaveProperty('data.message', error.message)
      expect(state.writes).toHaveLength(writes)
    },
  )
})
