import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { useSession } from 'nuxt/server'
import {
  authenticatedSession,
  establishSession,
  login,
  logout,
  sealedSessionRecordId,
} from '../../apps/farm/server/services/authenticated-session.ts'
import {
  SESSION_COOKIE_ATTRIBUTES,
  SESSION_COOKIE_NAME,
} from '../../apps/farm/server/utils/auth/boundary.ts'
import { hashPassword } from '../../apps/farm/server/utils/auth/password.ts'
import type { AuthRuntime } from '../../apps/farm/server/utils/auth/runtime.ts'
import type { SessionRecord } from '../../apps/farm/server/utils/auth/session-contract.ts'
import { MemorySessionRepository } from '../helpers/memory-session-repository.ts'

// Unit doubles only: cookie sealing is real, storage is in process.
const origin = 'https://farm.example.invalid'
const cookieConfig = {
  name: SESSION_COOKIE_NAME,
  password: 'synthetic-boundary-key-used-only-by-this-test',
  maxAge: 60,
  cookie: { ...SESSION_COOKIE_ATTRIBUTES },
} satisfies AuthRuntime['cookie']
const snapshot = {
  accountId: 'account',
  passwordHash: 'unused-synthetic-hash',
  credentialVersion: '0',
  sessionVersion: '0',
}

function event(
  headers: Record<string, string> = {},
  method = 'GET',
  body?: string,
) {
  return {
    req: new Request(`${origin}/api/auth`, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
    }),
    res: { status: 200, statusText: 'OK', headers: new Headers() },
  }
}
const withCookie = (cookie?: string) =>
  event(cookie === undefined ? {} : { cookie })
const post = (cookie?: string) =>
  event({ origin, ...(cookie === undefined ? {} : { cookie }) }, 'POST')

/** Seals arbitrary data with the real session adapter and returns `name=value`. */
async function seal(
  data: Record<string, unknown>,
  config: AuthRuntime['cookie'] = cookieConfig,
) {
  const e = event()
  await (await useSession(e, config)).update(data)
  return e.res.headers.getSetCookie().at(-1)!.split(';')[0]!
}
const valueOf = (pair: string) => pair.slice(pair.indexOf('=') + 1)
const tamper = (pair: string) => {
  const at = Math.floor((pair.indexOf('=') + pair.length) / 2)
  return pair.slice(0, at) + (pair[at] === 'A' ? 'B' : 'A') + pair.slice(at + 1)
}

function record(
  id: string,
  overrides: Partial<SessionRecord> = {},
): SessionRecord {
  const now = Date.now()
  return {
    id,
    accountId: 'account',
    accountVersion: 0,
    createdAt: now,
    lastSeenAt: now,
    absoluteExpiresAt: now + 120_000,
    revokedAt: null,
    ...overrides,
  }
}

function fixture(
  records: SessionRecord[] = [record('current')],
  account: { disabled?: boolean; sessionVersion?: number } = {},
) {
  const sessions = new MemorySessionRepository(
    [{ id: 'account', disabled: false, sessionVersion: 0, ...account }],
    records,
  )
  const authorize = vi.spyOn(sessions, 'authorizeAndTouch')
  const revoke = vi.spyOn(sessions, 'revokeSession')
  const credentials = {
    consumeLimit: vi.fn<AuthRuntime['credentials']['consumeLimit']>(
      async () => true,
    ),
    find: vi.fn<AuthRuntime['credentials']['find']>(async () => null),
    issue: vi.fn<AuthRuntime['credentials']['issue']>(async () => 'issued'),
  }
  const runtime: AuthRuntime = {
    origin,
    cookie: cookieConfig,
    sessions,
    credentials,
    idleTimeoutMs: 30_000,
    lifetimeMs: 60_000,
  }
  return { runtime, sessions, authorize, revoke, credentials }
}

async function refused(promise: Promise<unknown>, status: number) {
  await expect(promise).rejects.toMatchObject({ status })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('credentials that never yield a session record', () => {
  const cases: [string, () => Promise<string | undefined>][] = [
    ['no Cookie header', async () => undefined],
    ['an empty cookie value', async () => `${SESSION_COOKIE_NAME}=`],
    ['an unsealed value', async () => `${SESSION_COOKIE_NAME}=current`],
    [
      'a tampered seal',
      async () => tamper(await seal({ sessionRecordId: 'current' })),
    ],
    [
      'a truncated seal',
      async () => (await seal({ sessionRecordId: 'current' })).slice(0, -12),
    ],
    [
      'a seal made with another secret',
      async () =>
        seal(
          { sessionRecordId: 'current' },
          {
            ...cookieConfig,
            password: 'another-synthetic-product-key-for-this-test',
          },
        ),
    ],
    [
      'a genuine value under another cookie name',
      async () => {
        const value = valueOf(await seal({ sessionRecordId: 'current' }))
        return [
          'open3dfarmmanager-session',
          '__Host-other-product-session',
          `${SESSION_COOKIE_NAME}-copy`,
        ]
          .map((name) => `${name}=${value}`)
          .join('; ')
      },
    ],
    ['a seal without a record id', async () => seal({})],
    [
      'an identity claim instead of a record id',
      async () => seal({ accountId: 'account', userId: 'account' }),
    ],
    ['a numeric record id', async () => seal({ sessionRecordId: 1 })],
    ['a null record id', async () => seal({ sessionRecordId: null })],
    ['an array record id', async () => seal({ sessionRecordId: ['current'] })],
    [
      'an object record id',
      async () => seal({ sessionRecordId: { id: 'current' } }),
    ],
  ]

  test.each(cases)(
    '%s is refused before session storage is read',
    async (_name, make) => {
      const f = fixture()
      const cookie = await make()
      for (const read of [
        (e: ReturnType<typeof event>) => authenticatedSession(e, f.runtime),
        (e: ReturnType<typeof event>) => sealedSessionRecordId(e, f.runtime),
      ]) {
        const e = withCookie(cookie)
        await refused(read(e), 401)
        expect(e.res.headers.get('Cache-Control')).toBe('no-store')
        expect(e.res.headers.get('Pragma')).toBe('no-cache')
        // Any replacement cookie written by the adapter is itself anonymous.
        const replacement = e.res.headers.getSetCookie().at(-1)?.split(';')[0]
        if (replacement)
          await refused(
            authenticatedSession(withCookie(replacement), f.runtime),
            401,
          )
      }
      expect(f.authorize).not.toHaveBeenCalled()
      expect(f.revoke).not.toHaveBeenCalled()
    },
  )

  test('a seal past its lifetime is refused although storage is still live', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const f = fixture()
    const cookie = await seal({ sessionRecordId: 'current' })
    expect(
      await sealedSessionRecordId(withCookie(cookie), f.runtime),
    ).toStrictEqual('current')
    // Beyond the 60 s seal lifetime plus the sealing library's clock skew.
    vi.setSystemTime(Date.now() + 10 * 60_000)
    await refused(authenticatedSession(withCookie(cookie), f.runtime), 401)
    await refused(sealedSessionRecordId(withCookie(cookie), f.runtime), 401)
    expect(f.authorize).not.toHaveBeenCalled()
  })

  test.each(['', ' ', 'has space', '../current', 'a;b', 'é', 'a'.repeat(129)])(
    'malformed sealed record id %j yields no identity',
    async (sessionRecordId) => {
      const f = fixture()
      const cookie = await seal({ sessionRecordId })
      await refused(sealedSessionRecordId(withCookie(cookie), f.runtime), 401)
      expect(f.authorize).not.toHaveBeenCalled()
      // Here the repository contract, not the cookie reader, rejects the format.
      await refused(authenticatedSession(withCookie(cookie), f.runtime), 401)
    },
  )

  test('the longest well-formed record id is returned unchanged', async () => {
    const id = 'a'.repeat(128)
    const f = fixture([record(id)])
    const cookie = await seal({ sessionRecordId: id })
    expect(await sealedSessionRecordId(withCookie(cookie), f.runtime)).toBe(id)
    expect(
      await authenticatedSession(withCookie(cookie), f.runtime),
    ).toStrictEqual({ accountId: 'account' })
  })
})

describe('server-side session state decides identity', () => {
  const stale = () => {
    const now = Date.now()
    return { createdAt: now - 90_000, lastSeenAt: now - 45_000 }
  }
  test.each<[string, () => ReturnType<typeof fixture>]>([
    ['unknown record', () => fixture([])],
    [
      'revoked record',
      () => fixture([record('current', { revokedAt: Date.now() })]),
    ],
    [
      'superseded account version',
      () => fixture(undefined, { sessionVersion: 1 }),
    ],
    ['disabled account', () => fixture(undefined, { disabled: true })],
    ['idle-expired record', () => fixture([record('current', stale())])],
    [
      'absolutely expired record',
      () =>
        fixture([
          record('current', {
            createdAt: Date.now() - 2000,
            lastSeenAt: Date.now() - 1000,
            absoluteExpiresAt: Date.now() - 1,
          }),
        ]),
    ],
  ])('%s is refused with 401', async (_name, make) => {
    const f = make()
    const before = f.sessions.sessionForTest('current')
    const e = withCookie(await seal({ sessionRecordId: 'current' }))
    await refused(authenticatedSession(e, f.runtime), 401)
    expect(f.authorize).toHaveBeenCalledOnce()
    expect(f.sessions.sessionForTest('current')).toStrictEqual(before)
    expect(e.res.headers.get('Cache-Control')).toBe('no-store')
  })

  test('unavailable storage is 503, never an identity', async () => {
    const f = fixture()
    f.sessions.setAvailableForTest(false)
    const cookie = await seal({ sessionRecordId: 'current' })
    await refused(authenticatedSession(withCookie(cookie), f.runtime), 503)
  })

  test('a repository that throws propagates failure instead of falling back', async () => {
    const f = fixture()
    const cookie = await seal({ sessionRecordId: 'current' })
    expect(
      await authenticatedSession(withCookie(cookie), f.runtime),
    ).toStrictEqual({ accountId: 'account' })
    f.authorize.mockRejectedValueOnce(new Error('synthetic outage'))
    await expect(
      authenticatedSession(withCookie(cookie), f.runtime),
    ).rejects.toThrow('synthetic outage')
  })

  test('an earlier success is not remembered for an anonymous request', async () => {
    const f = fixture()
    const cookie = await seal({ sessionRecordId: 'current' })
    await authenticatedSession(withCookie(cookie), f.runtime)
    await refused(authenticatedSession(withCookie(), f.runtime), 401)
    await refused(sealedSessionRecordId(withCookie(), f.runtime), 401)
    expect(f.authorize).toHaveBeenCalledOnce()
  })
})

describe('establishing and ending a session', () => {
  test.each<[string, () => Promise<string | null>, number]>([
    ['declines to issue', async () => null, 401],
    [
      'fails to issue',
      async () => {
        throw new Error('synthetic outage')
      },
      503,
    ],
  ])(
    'storage that %s leaves the previous session and cookies untouched',
    async (_name, issue, status) => {
      const f = fixture()
      f.credentials.issue.mockImplementation(issue)
      const e = post(await seal({ sessionRecordId: 'current' }))
      await refused(establishSession(e, f.runtime, snapshot), status)
      expect(e.res.headers.getSetCookie()).toEqual([])
      expect(f.revoke).not.toHaveBeenCalled()
    },
  )

  test('a new session replaces the presented one and revokes it', async () => {
    const f = fixture([record('current'), record('issued')])
    const previous = await seal({ sessionRecordId: 'current' })
    const e = post(previous)
    expect(await establishSession(e, f.runtime, snapshot)).toStrictEqual({
      accountId: 'account',
    })
    const next = e.res.headers.getSetCookie().at(-1)!.split(';')[0]!
    expect(await sealedSessionRecordId(withCookie(next), f.runtime)).toBe(
      'issued',
    )
    await refused(authenticatedSession(withCookie(previous), f.runtime), 401)
    expect(f.revoke).toHaveBeenCalledExactlyOnceWith(
      'current',
      expect.any(Number),
    )
  })

  test('failing to revoke the old session withdraws the new one', async () => {
    const f = fixture([record('current'), record('issued')])
    f.revoke.mockRejectedValueOnce(new Error('synthetic outage'))
    const e = post(await seal({ sessionRecordId: 'current' }))
    await refused(establishSession(e, f.runtime, snapshot), 503)
    expect(e.res.headers.getSetCookie()).toEqual([])
    expect(f.revoke.mock.calls.map(([id]) => id)).toEqual(['current', 'issued'])
    expect(f.sessions.sessionForTest('issued')?.revokedAt).not.toBeNull()
  })

  test('logout with a cookie from another secret revokes nothing', async () => {
    const f = fixture()
    const cookie = await seal(
      { sessionRecordId: 'current' },
      {
        ...cookieConfig,
        password: 'another-synthetic-product-key-for-this-test',
      },
    )
    expect(await logout(post(cookie), f.runtime)).toStrictEqual({
      loggedOut: true,
    })
    expect(f.revoke).not.toHaveBeenCalled()
    expect(f.sessions.sessionForTest('current')?.revokedAt).toBeNull()
  })

  test('logout without a cookie writes no cookie and touches no storage', async () => {
    const f = fixture()
    const e = post()
    expect(await logout(e, f.runtime)).toStrictEqual({ loggedOut: true })
    expect(e.res.headers.getSetCookie()).toEqual([])
    expect(f.revoke).not.toHaveBeenCalled()
  })
})

describe('login refusals before a session exists', () => {
  let passwordHash: string
  beforeAll(async () => {
    passwordHash = await hashPassword('synthetic-test-password')
  })
  const request = (headers: Record<string, string> = {}) =>
    event(
      { origin, 'content-type': 'application/json', ...headers },
      'POST',
      JSON.stringify({
        username: 'fixture_user',
        password: 'synthetic-test-password',
      }),
    )
  async function expectNoSession(
    f: ReturnType<typeof fixture>,
    status: number,
  ) {
    const e = request()
    await refused(login(e, f.runtime), status)
    expect(f.credentials.issue).not.toHaveBeenCalled()
    expect(e.res.headers.getSetCookie()).toEqual([])
    expect(e.res.headers.get('Cache-Control')).toBe('no-store')
  }

  test.each<['s' | 'a', number]>([
    ['s', 429],
    ['s', 503],
    ['a', 429],
    ['a', 503],
  ])(
    'limit bucket %s answering %i stops before the credential lookup',
    async (bucket, status) => {
      const f = fixture()
      f.credentials.consumeLimit.mockImplementation(async (kind) => {
        if (kind !== bucket) return true
        if (status === 503) throw new Error('synthetic outage')
        return false
      })
      await expectNoSession(f, status)
      expect(f.credentials.find).not.toHaveBeenCalled()
    },
  )

  test('a forwarded header cannot choose the source limit bucket', async () => {
    const f = fixture()
    f.credentials.consumeLimit.mockResolvedValue(false)
    await refused(
      login(request({ 'x-forwarded-for': '192.0.2.7' }), f.runtime),
      429,
    )
    expect(f.credentials.consumeLimit).toHaveBeenCalledExactlyOnceWith(
      's',
      'unknown-source',
    )
  })

  test('a failed credential lookup is 503', async () => {
    const f = fixture()
    f.credentials.find.mockRejectedValue(new Error('synthetic outage'))
    await expectNoSession(f, 503)
  })

  test('exhausted password capacity is 429 even for the right password', async () => {
    const f = fixture()
    let held: Promise<string>[] = []
    f.credentials.find.mockImplementation(async () => {
      // Occupy both derivation slots immediately before verification starts.
      held = [hashPassword('synthetic-a'), hashPassword('synthetic-b')]
      return { ...snapshot, passwordHash }
    })
    try {
      await expectNoSession(f, 429)
    } finally {
      await Promise.all(held)
    }
  })

  test('the dummy hash never authenticates an unknown user', async () => {
    const f = fixture()
    await expectNoSession(f, 401)
    expect(f.credentials.find).toHaveBeenCalledExactlyOnceWith('fixture_user')
  })
})
