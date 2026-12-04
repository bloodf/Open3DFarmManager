import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import {
  bootstrapOwner,
  createFarmInvite,
  registerWithInvite,
} from '../../apps/farm/server/services/account-registration.ts'
import {
  SESSION_COOKIE_ATTRIBUTES,
  SESSION_COOKIE_NAME,
} from '../../apps/farm/server/utils/auth/boundary.ts'
import type { AuthRuntime } from '../../apps/farm/server/utils/auth/runtime.ts'
import { MemorySessionRepository } from '../helpers/memory-session-repository.ts'

vi.mock('../../apps/farm/server/utils/auth/password.ts', async (original) => ({
  ...(await original<object>()),
  hashPassword: vi.fn(async () => '$scrypt$synthetic-hash'),
}))
import {
  hashPassword,
  PasswordCapacityError,
} from '../../apps/farm/server/utils/auth/password.ts'

const origin = 'https://farm.example.invalid'
const secret = 'synthetic-bootstrap-secret-0123456789abcdef'
const inviteToken = 'B'.repeat(43)
const farmId = '22222222-2222-4222-8222-222222222222'
const credentials = {
  username: 'conta_sintetica',
  password: 'synthetic-long-password',
}

beforeEach(() => {
  vi.mocked(hashPassword).mockClear()
})

type Body = string | Uint8Array | ReadableStream<Uint8Array>

function event(
  body: Body = JSON.stringify(credentials),
  headers: Record<string, string> = {},
) {
  return {
    req: new Request(origin + '/api/synthetic', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', ...headers },
      body,
      duplex: 'half',
    } as RequestInit),
    res: { status: 200, statusText: 'OK', headers: new Headers() },
  }
}

function fixture() {
  const now = Date.now()
  const session = (id: string) => ({
    id,
    accountId: 'account',
    accountVersion: 0,
    createdAt: now,
    lastSeenAt: now,
    absoluteExpiresAt: now + 60000,
    revokedAt: null,
  })
  const sessions = new MemorySessionRepository(
    [{ id: 'account', sessionVersion: 0, disabled: false }],
    [session('first_session'), session('second_session')],
  )
  const store = {
    bootstrap: vi.fn(async () => true),
    register: vi.fn(async () => true),
    createInvite: vi.fn(
      async (): Promise<Date | null> => new Date('2030-01-01T00:00:00Z'),
    ),
  }
  const credentialStore = {
    consumeLimit: vi.fn(async (_kind: 'a' | 's', _key: string) => true),
    find: vi.fn(async (_username: string) => ({
      accountId: 'account',
      passwordHash: 'unused',
      credentialVersion: '0',
      sessionVersion: '0',
    })),
    issue: vi.fn(async () => 'first_session'),
  }
  const runtime = {
    origin,
    cookie: {
      name: SESSION_COOKIE_NAME,
      password: 'synthetic-cookie-key-never-used-outside-tests',
      maxAge: 60,
      cookie: { ...SESSION_COOKIE_ATTRIBUTES },
    },
    sessions,
    idleTimeoutMs: 60000,
    lifetimeMs: 60000,
    bootstrapTokenDigest: createHash('sha256').update(secret).digest(),
    credentials: credentialStore,
    registration: store,
  } satisfies AuthRuntime
  return { runtime, store, credentialStore, sessions }
}
type Fixture = ReturnType<typeof fixture>

const flows = [
  {
    flow: 'bootstrap',
    run: bootstrapOwner,
    headers: { 'x-bootstrap-token': secret },
    write: (f: Fixture) => f.store.bootstrap,
  },
  {
    flow: 'invite registration',
    run: registerWithInvite,
    headers: { 'x-invite-token': inviteToken },
    write: (f: Fixture) => f.store.register,
  },
]

function expectNoAccountOrSession(
  f: Fixture,
  response: ReturnType<typeof event>['res'],
) {
  expect(f.store.bootstrap).not.toHaveBeenCalled()
  expect(f.store.register).not.toHaveBeenCalled()
  expect(f.credentialStore.find).not.toHaveBeenCalled()
  expect(f.credentialStore.issue).not.toHaveBeenCalled()
  expect(response.headers.getSetCookie()).toHaveLength(0)
}

const encode = (text: string) => new TextEncoder().encode(text)
/** Valid JSON text around one byte that is not valid UTF-8. */
const invalidUtf8 = (before: string, after: string) =>
  Uint8Array.from([...encode(before), 0xff, ...encode(after)])

describe.each(flows)('$flow boundaries', ({ run, headers, write }) => {
  const valid = JSON.stringify(credentials)
  const withFields = (fields: object) =>
    JSON.stringify({ ...credentials, ...fields })

  test.each<[string, Body, number, Record<string, string>?]>([
    ['non-JSON content type', valid, 415, { 'content-type': 'text/plain' }],
    ['encoded body', valid, 415, { 'content-encoding': 'gzip' }],
    ['oversized body', valid + ' '.repeat(4097), 413],
    ['truncated JSON', valid.slice(0, -1), 400],
    ['client-chosen account id', withFields({ accountId: 'account' }), 400],
    ['duplicate username key', '{"username":"outra",' + valid.slice(1), 400],
    ['case variant username', withFields({ username: 'Conta' }), 400],
    ['padded username', withFields({ username: ' conta_sintetica ' }), 400],
    [
      'NUL in password',
      withFields({ password: 'synthetic\0password-long' }),
      400,
    ],
    [
      'password over 1024 bytes',
      withFields({ password: 'é'.repeat(513) }),
      400,
    ],
    [
      'invalid UTF-8',
      invalidUtf8('{"username":"conta","password":"synthetic-long-', '"}'),
      400,
    ],
  ])('%s creates nothing', async (_name, body, status, extra) => {
    const f = fixture()
    const request = event(body, { ...headers, ...extra })
    await expect(run(request, f.runtime)).rejects.toMatchObject({ status })
    expect(hashPassword).not.toHaveBeenCalled()
    expectNoAccountOrSession(f, request.res)
  })

  test('the password minimum counts code points', async () => {
    const f = fixture()
    const password = (length: number) =>
      JSON.stringify({ ...credentials, password: '🔒'.repeat(length) })
    const short = event(password(11), headers)
    await expect(run(short, f.runtime)).rejects.toMatchObject({ status: 400 })
    expect(hashPassword).not.toHaveBeenCalled()
    expectNoAccountOrSession(f, short.res)
    await expect(run(event(password(12), headers), f.runtime)).resolves.toEqual(
      { accountId: 'account' },
    )
    expect(write(f)).toHaveBeenCalledOnce()
  })

  test('disabled registration answers 404 before spending anything', async () => {
    const f = fixture()
    const runtime: AuthRuntime = { ...f.runtime }
    delete runtime.registration
    const request = event(undefined, headers)
    await expect(run(request, runtime)).rejects.toMatchObject({ status: 404 })
    expect(f.credentialStore.consumeLimit).not.toHaveBeenCalled()
    expect(request.req.bodyUsed).toBe(false)
    expectNoAccountOrSession(f, request.res)
  })

  test('foreign origin is refused before rate limits and body', async () => {
    const f = fixture()
    const request = event(undefined, {
      ...headers,
      origin: 'https://other.example.invalid',
    })
    await expect(run(request, f.runtime)).rejects.toMatchObject({ status: 403 })
    expect(f.credentialStore.consumeLimit).not.toHaveBeenCalled()
    expect(request.req.bodyUsed).toBe(false)
    expectNoAccountOrSession(f, request.res)
  })

  test.each([
    ['source limit reached', [false], 429],
    ['account limit reached', [true, false], 429],
    ['limiter unavailable', [new Error('down')], 503],
  ])('%s creates nothing', async (_name, answers, status) => {
    const f = fixture()
    for (const answer of answers)
      f.credentialStore.consumeLimit.mockImplementationOnce(async () => {
        if (answer instanceof Error) throw answer
        return answer
      })
    const request = event(undefined, headers)
    await expect(run(request, f.runtime)).rejects.toMatchObject({ status })
    expect(hashPassword).not.toHaveBeenCalled()
    expectNoAccountOrSession(f, request.res)
  })

  test.each([
    ['hash capacity exhausted', new PasswordCapacityError('full'), 429],
    ['hash failure', new Error('synthetic'), 503],
  ])('%s never reaches storage', async (_name, error, status) => {
    const f = fixture()
    vi.mocked(hashPassword).mockRejectedValueOnce(error)
    const request = event(undefined, headers)
    await expect(run(request, f.runtime)).rejects.toMatchObject({ status })
    expectNoAccountOrSession(f, request.res)
  })

  test.each([
    ['refused identity', async () => false, 400],
    [
      'failed write',
      async (): Promise<boolean> => {
        throw new Error('synthetic storage detail')
      },
      503,
    ],
  ])(
    '%s is tried once and leaves the existing session alone',
    async (_name, outcome, status) => {
      const f = fixture()
      const first = event(undefined, headers)
      await run(first, f.runtime)
      const cookie = first.res.headers.getSetCookie()[0]!.split(';')[0]!
      f.credentialStore.find.mockClear()
      f.credentialStore.issue.mockClear()
      const revoke = vi.spyOn(f.sessions, 'revokeSession')
      write(f).mockClear()
      write(f).mockImplementationOnce(outcome)

      const request = event(undefined, { ...headers, cookie })
      const error = await run(request, f.runtime).catch((caught) => caught)
      expect(error.status).toBe(status)
      expect(error.message).not.toContain('synthetic storage detail')
      expect(write(f)).toHaveBeenCalledOnce()
      // An existing username must never be looked up and signed in.
      expect(f.credentialStore.find).not.toHaveBeenCalled()
      expect(f.credentialStore.issue).not.toHaveBeenCalled()
      expect(revoke).not.toHaveBeenCalled()
      expect(request.res.headers.getSetCookie()).toHaveLength(0)
    },
  )

  test('success replaces a previous session instead of reusing it', async () => {
    const f = fixture()
    const first = event(undefined, headers)
    await run(first, f.runtime)
    const cookie = first.res.headers.getSetCookie()[0]!.split(';')[0]!
    const revoke = vi.spyOn(f.sessions, 'revokeSession')
    f.credentialStore.issue.mockResolvedValueOnce('second_session')

    const request = event(undefined, { ...headers, cookie })
    await run(request, f.runtime)
    expect(revoke).toHaveBeenCalledWith('first_session', expect.any(Number))
    expect(request.res.headers.getSetCookie().at(-1)).not.toContain(cookie)
    expect(request.res.headers.get('referrer-policy')).toBe('no-referrer')
  })

  test.each([
    ['missing', async () => undefined],
    [
      'unreadable',
      async () => {
        throw new Error('down')
      },
    ],
  ])(
    'a %s credential after creation issues no session',
    async (_name, find) => {
      const f = fixture()
      f.credentialStore.find.mockImplementationOnce(find as never)
      const request = event(undefined, headers)
      await expect(run(request, f.runtime)).rejects.toMatchObject({
        status: 503,
      })
      expect(write(f)).toHaveBeenCalledOnce()
      expect(f.credentialStore.issue).not.toHaveBeenCalled()
      expect(request.res.headers.getSetCookie()).toHaveLength(0)
    },
  )
})

describe('forbidden invite tokens', () => {
  test.each<[string, string | undefined]>([
    ['missing', undefined],
    ['empty', ''],
    ['too short', 'B'.repeat(42)],
    ['too long', 'B'.repeat(44)],
    ['outside base64url', 'B'.repeat(42) + '+'],
    ['two joined header values', `${inviteToken}, ${inviteToken}`],
  ])(
    '%s token spends no hash capacity and writes nothing',
    async (_name, token) => {
      const f = fixture()
      const request = event(
        undefined,
        token === undefined ? {} : { 'x-invite-token': token },
      )
      await expect(
        registerWithInvite(request, f.runtime),
      ).rejects.toMatchObject({ status: 400 })
      expect(hashPassword).not.toHaveBeenCalled()
      // Refused attempts still count against both rate limits.
      expect(f.credentialStore.consumeLimit).toHaveBeenCalledTimes(2)
      expectNoAccountOrSession(f, request.res)
    },
  )

  test('a bootstrap secret does not work as an invite or the reverse', async () => {
    const f = fixture()
    const asInvite = event(undefined, { 'x-bootstrap-token': secret })
    const asBootstrap = event(undefined, { 'x-invite-token': inviteToken })
    await expect(registerWithInvite(asInvite, f.runtime)).rejects.toMatchObject(
      { status: 400 },
    )
    await expect(bootstrapOwner(asBootstrap, f.runtime)).rejects.toMatchObject({
      status: 400,
    })
    expect(hashPassword).not.toHaveBeenCalled()
    expectNoAccountOrSession(f, asInvite.res)
    expectNoAccountOrSession(f, asBootstrap.res)
  })
})

describe('farm invite creation boundaries', () => {
  async function signedIn() {
    const f = fixture()
    const request = event(undefined, { 'x-bootstrap-token': secret })
    await bootstrapOwner(request, f.runtime)
    const cookie = request.res.headers.getSetCookie()[0]!.split(';')[0]!
    f.credentialStore.consumeLimit.mockClear()
    return { ...f, cookie }
  }
  const viewer = '{"role":"viewer"}'
  /** No content-length, as with a chunked upload. */
  const chunked = (text: string) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encode(text))
        controller.close()
      },
    })

  test.each<[string, () => Body, number]>([
    ['duplicate role key', () => '{"role":"viewer","role":"admin"}', 400],
    [
      'duplicate email key',
      () => '{"role":"viewer","email":"a@b.test","email":"c@d.test"}',
      400,
    ],
    [
      'invalid UTF-8',
      () => invalidUtf8('{"role":"viewer","email":"a', '@b.test"}'),
      400,
    ],
    ['NUL in email', () => '{"role":"viewer","email":"a\\u0000@b.test"}', 400],
    [
      'control character in email domain',
      () => '{"role":"viewer","email":"a@b\\u007f.test"}',
      400,
    ],
    [
      'lone surrogate in email',
      () => '{"role":"viewer","email":"a\\ud800@b.test"}',
      400,
    ],
    [
      'email over 254 characters',
      () => `{"role":"viewer","email":"${'a'.repeat(250)}@b.co"}`,
      400,
    ],
    ['client-chosen farm', () => '{"role":"viewer","farmId":"other"}', 400],
    ['array body', () => '["viewer"]', 400],
    ['null body', () => 'null', 400],
    ['empty body', () => '', 400],
    ['buffered oversize', () => viewer + ' '.repeat(1024), 413],
    ['chunked oversize', () => chunked(viewer + ' '.repeat(1024)), 413],
    [
      'oversize in bytes but not in characters',
      () => chunked(`{"role":"viewer","email":"${'é'.repeat(600)}@b.co"}`),
      413,
    ],
  ])('%s mints no invite', async (_name, body, status) => {
    const f = await signedIn()
    await expect(
      createFarmInvite(event(body(), { cookie: f.cookie }), f.runtime, farmId),
    ).rejects.toMatchObject({ status })
    expect(f.store.createInvite).not.toHaveBeenCalled()
  })

  test('an endless body is cancelled once it passes the limit', async () => {
    const f = await signedIn()
    let pulls = 0
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        // Finite backstop so an unbounded reader fails instead of hanging.
        if (++pulls > 100) controller.close()
        else controller.enqueue(new Uint8Array(512).fill(32))
      },
      cancel,
    })
    await expect(
      createFarmInvite(event(body, { cookie: f.cookie }), f.runtime, farmId),
    ).rejects.toMatchObject({ status: 413 })
    expect(pulls).toBeLessThan(10)
    expect(cancel).toHaveBeenCalled()
    expect(f.store.createInvite).not.toHaveBeenCalled()
  })

  test('a body of exactly 1024 bytes is accepted', async () => {
    const f = await signedIn()
    const body = viewer + ' '.repeat(1024 - viewer.length)
    await expect(
      createFarmInvite(
        event(chunked(body), { cookie: f.cookie }),
        f.runtime,
        farmId,
      ),
    ).resolves.toMatchObject({ role: 'viewer' })
    expect(f.store.createInvite).toHaveBeenCalledOnce()
  })

  test.each([
    ['non-JSON content type', { 'content-type': 'text/plain' }, 415],
    ['encoded body', { 'content-encoding': 'gzip' }, 415],
    ['declared oversize', { 'content-length': '1025' }, 413],
    ['foreign origin', { origin: 'https://other.example.invalid' }, 403],
  ])('%s mints no invite', async (_name, headers, status) => {
    const f = await signedIn()
    await expect(
      createFarmInvite(
        event(viewer, { cookie: f.cookie, ...headers }),
        f.runtime,
        farmId,
      ),
    ).rejects.toMatchObject({ status })
    expect(f.store.createInvite).not.toHaveBeenCalled()
  })

  test.each(['', 'not-a-farm', farmId + '0'])(
    'farm id %j never reaches storage',
    async (id) => {
      const f = await signedIn()
      await expect(
        createFarmInvite(event(viewer, { cookie: f.cookie }), f.runtime, id),
      ).rejects.toMatchObject({ status: 400 })
      expect(f.store.createInvite).not.toHaveBeenCalled()
    },
  )

  test('the account limit is applied before the body is read', async () => {
    const f = await signedIn()
    f.credentialStore.consumeLimit.mockResolvedValueOnce(false)
    const request = event(viewer, { cookie: f.cookie })
    await expect(
      createFarmInvite(request, f.runtime, farmId),
    ).rejects.toMatchObject({ status: 429 })
    expect(f.credentialStore.consumeLimit).toHaveBeenCalledWith(
      'a',
      'invite:account',
    )
    expect(request.req.bodyUsed).toBe(false)
    expect(f.store.createInvite).not.toHaveBeenCalled()
  })

  test('a failed write returns no token and is not retried', async () => {
    const f = await signedIn()
    f.store.createInvite.mockRejectedValueOnce(new Error('synthetic detail'))
    const error = await createFarmInvite(
      event(viewer, { cookie: f.cookie }),
      f.runtime,
      farmId,
    ).catch((caught) => caught)
    expect(error.status).toBe(503)
    expect(error.message).not.toContain('synthetic detail')
    expect(f.store.createInvite).toHaveBeenCalledOnce()
  })
})
