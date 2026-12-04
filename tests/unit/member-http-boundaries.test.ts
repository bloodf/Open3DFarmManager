import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { establishSession } from '../../apps/farm/server/services/authenticated-session.ts'
import { membersRoute } from '../../apps/farm/server/services/members-http.ts'
import {
  changeMemberRole,
  listInvites,
  listMembers,
  removeMember,
  revokeInvite,
  type MembersDeps,
} from '../../apps/farm/server/services/members.ts'
import { SESSION_COOKIE_NAME } from '../../apps/farm/server/utils/auth/boundary.ts'
import type { AuthRuntime } from '../../apps/farm/server/utils/auth/runtime.ts'

// Only runtime composition is replaced: the route binding, sealed cookie,
// session check, rate-limit wrapper and member service all run for real.
const composition = vi.hoisted(() => ({ runtime: (): unknown => undefined }))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: () => composition.runtime(),
}))

const origin = 'https://farm.example.invalid'
const farmId = '11111111-1111-4111-8111-111111111111'
const otherFarmId = '22222222-2222-4222-8222-222222222222'
const inviteId = '33333333-3333-4333-8333-333333333333'
const actor = 'synthetic-actor'
const target = 'synthetic-target'
const forged = 'synthetic-forged-owner'
const unavailableMessage = 'Gestão de membros indisponível. Tente novamente.'

const store = {
  listMembers: vi.fn(),
  changeRole: vi.fn(),
  removeMember: vi.fn(),
  listInvites: vi.fn(),
  revokeInvite: vi.fn(),
}
const consumeLimit = vi.fn()
const authorizeAndTouch = vi.fn()
let runtime: AuthRuntime
let cookie = ''
let logged: string[] = []

const makeRuntime = (): AuthRuntime => ({
  origin,
  cookie: {
    name: SESSION_COOKIE_NAME,
    password: 'synthetic-member-boundary-secret-32-chars',
    cookie: { secure: true, httpOnly: true, sameSite: 'lax', path: '/' },
  },
  sessions: {
    authorizeAndTouch,
    revokeSession: vi.fn(async () => {}),
  } as unknown as AuthRuntime['sessions'],
  credentials: {
    consumeLimit,
    find: vi.fn(),
    issue: vi.fn(async () => 'synthetic-session-record'),
  },
  members: store,
  idleTimeoutMs: 1_800_000,
  lifetimeMs: 28_800_000,
})

beforeEach(async () => {
  vi.resetAllMocks()
  runtime = makeRuntime()
  composition.runtime = () => runtime
  consumeLimit.mockResolvedValue(true)
  authorizeAndTouch.mockResolvedValue({ ok: true, accountId: actor })
  store.listMembers.mockResolvedValue([])
  store.listInvites.mockResolvedValue([])
  store.changeRole.mockResolvedValue('ok')
  store.removeMember.mockResolvedValue('ok')
  store.revokeInvite.mockResolvedValue('ok')
  logged = []
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    logged.push(String(chunk))
    return true
  })
  const login = {
    req: new Request(origin + '/api/auth/login', { method: 'POST' }),
    res: { status: 200, statusText: 'OK', headers: new Headers() },
  }
  await establishSession(login, runtime, {
    accountId: actor,
  } as Parameters<typeof establishSession>[2])
  cookie = login.res.headers
    .getSetCookie()
    .map((value) => value.split(';')[0]!)
    .filter((value) => value.length > SESSION_COOKIE_NAME.length + 1)
    .at(-1)!
})
afterEach(() => {
  vi.restoreAllMocks()
})

interface Call {
  method?: string
  headers?: Record<string, string | null>
  body?: string | undefined
  params?: Record<string, string>
  query?: string
}
function event(call: Call = {}) {
  const method = call.method ?? 'POST'
  const headers = new Headers()
  const values: Record<string, string | null> = {
    cookie,
    ...(method === 'POST'
      ? { origin, 'content-type': 'application/json' }
      : {}),
    ...call.headers,
  }
  for (const [name, value] of Object.entries(values))
    if (value !== null) headers.set(name, value)
  return {
    req: new Request(origin + '/api/farms/x/members' + (call.query ?? ''), {
      method,
      headers,
      ...(call.body === undefined ? {} : { body: call.body }),
    }),
    res: { status: 200, statusText: 'OK', headers: new Headers() },
    context: {
      params: call.params ?? { farmId, accountId: target, inviteId },
    },
  }
}
type Event = ReturnType<typeof event>
const route = <T>(
  input: Event,
  run: Parameters<typeof membersRoute<T>>[1],
): Promise<T> =>
  membersRoute(input as unknown as Parameters<typeof membersRoute>[0], run)

// The same bindings the API route files make.
const operations = {
  changeRole: (input: Event) =>
    route(input, (deps, request, param) =>
      changeMemberRole(deps, request, param('farmId'), param('accountId')),
    ),
  remove: (input: Event) =>
    route(input, (deps, request, param) =>
      removeMember(deps, request, param('farmId'), param('accountId')),
    ),
  revoke: (input: Event) =>
    route(input, (deps, request, param) =>
      revokeInvite(deps, request, param('farmId'), param('inviteId')),
    ),
  members: (input: Event) =>
    route(input, (deps, request, param) =>
      listMembers(deps, request, param('farmId')),
    ),
  invites: (input: Event) =>
    route(input, (deps, request, param) =>
      listInvites(deps, request, param('farmId')),
    ),
}
const writes = ['changeRole', 'remove', 'revoke'] as const
const reads = ['members', 'invites'] as const
const role = (value: unknown = 'operator') => JSON.stringify({ role: value })

function expectNoStoreAccess() {
  for (const method of Object.values(store))
    expect(method).not.toHaveBeenCalled()
}
async function expectRefusal(promise: Promise<unknown>, status: number) {
  await expect(promise).rejects.toMatchObject({ status })
}

describe('authorised requests', () => {
  test('a role change uses the session actor and the route resources', async () => {
    const input = event({ body: role('admin') })
    await expect(operations.changeRole(input)).resolves.toEqual({
      accountId: target,
      role: 'admin',
    })
    expect(store.changeRole.mock.calls).toEqual([
      [actor, farmId, target, 'admin'],
    ])
    expect(authorizeAndTouch).toHaveBeenCalledWith(
      'synthetic-session-record',
      expect.any(Number),
      { idleTimeoutMs: 1_800_000 },
    )
    expect(consumeLimit.mock.calls).toEqual([['a', 'members:' + actor]])
    expect(input.res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(input.res.headers.get('cache-control')).toBe('no-store')
  })

  test('removal and invite revocation keep their results', async () => {
    const before = Date.now()
    await expect(operations.remove(event())).resolves.toEqual({
      message: 'Membro removido. As sessões dele foram encerradas.',
    })
    expect(store.removeMember.mock.calls).toEqual([
      [actor, farmId, target, expect.any(Number)],
    ])
    expect(store.removeMember.mock.calls[0]![3]).toBeGreaterThanOrEqual(before)
    await expect(operations.revoke(event())).resolves.toEqual({
      message: 'Convite revogado.',
    })
    expect(store.revokeInvite.mock.calls).toEqual([[actor, farmId, inviteId]])
  })

  test('reads need no Origin and spend no mutation budget', async () => {
    const members = [{ accountId: actor, username: 'ana', role: 'owner' }]
    store.listMembers.mockResolvedValue(members)
    const input = event({ method: 'GET' })
    await expect(operations.members(input)).resolves.toEqual({ members })
    await expect(
      operations.invites(event({ method: 'GET', headers: { origin } })),
    ).resolves.toEqual({ invites: [] })
    expect(store.listMembers.mock.calls).toEqual([[actor, farmId]])
    expect(store.listInvites.mock.calls).toEqual([[actor, farmId]])
    expect(consumeLimit).not.toHaveBeenCalled()
    expect(input.res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(input.res.headers.get('cache-control')).toBe('no-store')
  })
})

describe('forged actor and farm fields', () => {
  const claims = {
    'x-account-id': forged,
    'x-actor-id': forged,
    'x-farm-id': otherFarmId,
    authorization: 'Bearer synthetic-forged-token',
  }
  const query = `?actorId=${forged}&accountId=${forged}&farmId=${otherFarmId}`

  test.each(writes)('%s ignores header and query claims', async (name) => {
    await operations[name](event({ headers: claims, query, body: role() }))
    const method = {
      changeRole: store.changeRole,
      remove: store.removeMember,
      revoke: store.revokeInvite,
    }[name]
    expect(method).toHaveBeenCalledTimes(1)
    expect(method.mock.calls[0]!.slice(0, 3)).toEqual([
      actor,
      farmId,
      name === 'revoke' ? inviteId : target,
    ])
    expect(consumeLimit.mock.calls).toEqual([['a', 'members:' + actor]])
  })

  test.each(['actorId', 'farmId', 'accountId'])(
    'a role body carrying %s is refused whole',
    async (field) => {
      const body = JSON.stringify({ role: 'admin', [field]: forged })
      await expectRefusal(operations.changeRole(event({ body })), 400)
      expectNoStoreAccess()
    },
  )

  test.each([...writes, ...reads])(
    '%s requires a sealed session, not a claimed identity',
    async (name) => {
      const method = reads.includes(name as 'members') ? 'GET' : 'POST'
      for (const value of [
        null,
        `${SESSION_COOKIE_NAME}=`,
        `${SESSION_COOKIE_NAME}=synthetic-unsealed-value`,
        `other=${forged}`,
      ])
        await expectRefusal(
          operations[name](
            event({
              method,
              headers: { ...claims, cookie: value },
              body: method === 'POST' ? role() : undefined,
            }),
          ),
          401,
        )
      expectNoStoreAccess()
      expect(authorizeAndTouch).not.toHaveBeenCalled()
      expect(consumeLimit).not.toHaveBeenCalled()
    },
  )

  test.each([
    ['revoked', 401],
    ['storage-unavailable', 503],
  ])('a %s session mutates nothing', async (reason, status) => {
    authorizeAndTouch.mockResolvedValue({ ok: false, reason })
    for (const name of writes)
      await expectRefusal(
        operations[name](event({ body: role() })),
        status as number,
      )
    expectNoStoreAccess()
    expect(consumeLimit).not.toHaveBeenCalled()
  })
})

describe('request boundary', () => {
  test.each([null, 'null', 'https://attacker.example.invalid', origin + '.x'])(
    'mutations refuse Origin %s before authenticating',
    async (value) => {
      for (const name of writes)
        await expectRefusal(
          operations[name](event({ headers: { origin: value }, body: role() })),
          403,
        )
      expect(authorizeAndTouch).not.toHaveBeenCalled()
      expect(consumeLimit).not.toHaveBeenCalled()
      expectNoStoreAccess()
    },
  )

  test('reads refuse a foreign Origin', async () => {
    for (const name of reads)
      await expectRefusal(
        operations[name](
          event({
            method: 'GET',
            headers: { origin: 'https://attacker.example.invalid' },
          }),
        ),
        403,
      )
    expect(authorizeAndTouch).not.toHaveBeenCalled()
    expectNoStoreAccess()
  })

  test.each([
    ['a spent budget', false, 429],
    ['an unavailable limiter', new Error('synthetic limiter failure'), 503],
  ])('%s blocks every mutation', async (_, outcome, status) => {
    if (outcome instanceof Error) consumeLimit.mockRejectedValue(outcome)
    else consumeLimit.mockResolvedValue(outcome)
    for (const name of writes)
      await expectRefusal(operations[name](event({ body: role() })), status)
    expectNoStoreAccess()
  })

  test.each([
    ['ownership', role('owner')],
    ['an unknown role', role('superuser')],
    ['a differently cased role', role('Admin')],
    ['a role list', role(['admin'])],
    ['a numeric role', role(1)],
    ['a null role', role(null)],
    ['another key', JSON.stringify({ rol: 'admin' })],
    ['an array body', '["admin"]'],
    ['a string body', '"admin"'],
    ['a null body', 'null'],
    ['an empty object', '{}'],
    ['truncated JSON', '{"role":"admin"'],
    ['no body', ''],
    ['an oversized body', role() + ' '.repeat(256)],
  ])('%s is a 400 with no mutation', async (_, body) => {
    await expect(operations.changeRole(event({ body }))).rejects.toMatchObject({
      status: 400,
      message: 'Função inválida.',
    })
    expectNoStoreAccess()
  })

  test.each([
    { 'content-type': 'text/plain' },
    { 'content-type': 'application/x-www-form-urlencoded' },
    { 'content-encoding': 'gzip' },
  ])('headers %o are a 415 with no mutation', async (headers) => {
    await expectRefusal(
      operations.changeRole(event({ headers, body: role() })),
      415,
    )
    expectNoStoreAccess()
  })

  test.each([
    ['missing', {}],
    ['empty', { farmId: '', accountId: '', inviteId: '' }],
    [
      'malformed',
      {
        farmId: farmId + "' OR 1=1",
        accountId: target,
        inviteId,
      },
    ],
    [
      'encoded or traversing',
      { farmId, accountId: '..%2F' + forged, inviteId: '%2e%2e' },
    ],
    [
      'oversized',
      { farmId, accountId: 'a'.repeat(129), inviteId: inviteId + '0' },
    ],
  ])('%s route parameters never reach the store', async (_, params) => {
    for (const name of writes)
      await expectRefusal(
        operations[name](event({ params, body: role() })),
        404,
      )
    expectNoStoreAccess()
  })
})

describe('membership and store outcomes', () => {
  test('the store owner decision is surfaced as an indistinct 404', async () => {
    store.changeRole.mockResolvedValue('not-found')
    store.removeMember.mockResolvedValue('not-found')
    store.revokeInvite.mockResolvedValue('not-found')
    store.listMembers.mockResolvedValue(null)
    store.listInvites.mockResolvedValue(null)
    for (const name of [...writes, ...reads])
      await expect(
        operations[name](
          reads.includes(name as 'members')
            ? event({ method: 'GET' })
            : event({ body: role() }),
        ),
      ).rejects.toMatchObject({
        status: 404,
        message: 'Recurso não encontrado.',
      })
    // One refused decision each: no retry after a refusal.
    for (const method of Object.values(store))
      expect(method).toHaveBeenCalledTimes(1)
    expect(logged).toEqual([])
  })

  test('last-owner and consumed invitations are conflicts', async () => {
    store.changeRole.mockResolvedValue('last-owner')
    store.removeMember.mockResolvedValue('last-owner')
    store.revokeInvite.mockResolvedValue('consumed')
    for (const name of writes)
      await expectRefusal(operations[name](event({ body: role() })), 409)
  })

  test('without a member store the API is absent', async () => {
    delete runtime.members
    for (const name of writes)
      await expectRefusal(operations[name](event({ body: role() })), 404)
    expect(authorizeAndTouch).not.toHaveBeenCalled()
    expect(consumeLimit).not.toHaveBeenCalled()
  })

  test('an unexpected failure is a generic 503, logged and not retried', async () => {
    store.changeRole.mockRejectedValue(
      new Error('password=synthetic-secret host=synthetic-db'),
    )
    const input = event({ body: role() })
    const error = await operations.changeRole(input).catch((e: unknown) => e)
    expect(error).toMatchObject({ status: 503, message: unavailableMessage })
    expect(
      JSON.stringify(error, Object.getOwnPropertyNames(error as object)),
    ).not.toMatch(/synthetic-(secret|db)/)
    expect(store.changeRole).toHaveBeenCalledTimes(1)
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain('members-api-failed')
    expect(logged[0]).not.toContain('synthetic-secret')
    expect(input.res.headers.get('referrer-policy')).toBe('no-referrer')
  })

  test('a non-Error rejection is also a generic 503', async () => {
    store.removeMember.mockRejectedValue({ status: 200, detail: 'synthetic' })
    await expect(operations.remove(event())).rejects.toMatchObject({
      status: 503,
      message: unavailableMessage,
    })
  })

  test.each(['status', 'statusCode'])(
    'an error already carrying %s passes through unlogged',
    async (key) => {
      const failure = Object.assign(new Error('synthetic'), { [key]: 418 })
      await expect(
        route(event(), async () => {
          throw failure
        }),
      ).rejects.toBe(failure)
      expect(logged).toEqual([])
    },
  )

  test('a disabled auth runtime refuses before running the operation', async () => {
    const failure = Object.assign(new Error('Recurso indisponível.'), {
      status: 404,
    })
    composition.runtime = () => {
      throw failure
    }
    const run = vi.fn<(deps: MembersDeps) => Promise<void>>()
    await expect(route(event(), run)).rejects.toBe(failure)
    expect(run).not.toHaveBeenCalled()
  })
})
