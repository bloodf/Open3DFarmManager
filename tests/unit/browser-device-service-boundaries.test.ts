/**
 * Unit boundary of the browser-device HTTP service. The sealed cookie and the
 * session decision are real; session and registry storage are in-process doubles.
 * Device ownership, approval, revocation and expiry are decided inside the
 * registry transaction and are not proven here.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { establishSession } from '../../apps/farm/server/services/authenticated-session.ts'
import {
  browserDeviceRequest,
  type BrowserDeviceHttpRuntime,
  type BrowserDeviceOperation,
} from '../../apps/farm/server/services/browser-devices.ts'
import {
  SESSION_COOKIE_ATTRIBUTES,
  SESSION_COOKIE_NAME,
} from '../../apps/farm/server/utils/auth/boundary.ts'
import { MemorySessionRepository } from '../helpers/memory-session-repository.ts'

const ORIGIN = 'https://farm.example.invalid'
const NOW = Date.UTC(2026, 0, 15, 12)
const IDLE_MS = 60_000
const ABSOLUTE_MS = 600_000
const FARM = '11111111-1111-4111-8111-111111111111'
const KEY = '22222222-2222-4222-8222-222222222222'
const CHALLENGE = '33333333-3333-4333-8333-333333333333'
const COORDINATE = 'A'.repeat(43)
const LIMITS = {
  pendingLifetimeMs: 86_400_000,
  proofLifetimeMs: 60_000,
  maxChallengesPerKey: 3,
}

const publicKey = { kty: 'EC', crv: 'P-256', x: COORDINATE, y: COORDINATE }
const challengeBody = { farm_id: FARM, public_key: publicKey }
const proofBody = { challenge_id: CHALLENGE, signature: 'A'.repeat(86) }
const decisionBody = {
  farm_id: FARM,
  key_id: KEY,
  expected_thumbprint: COORDINATE,
}
const bodies: Record<BrowserDeviceOperation, object | undefined> = {
  list: undefined,
  challenges: challengeBody,
  'recovery-challenges': challengeBody,
  proofs: proofBody,
  approve: decisionBody,
  revoke: decisionBody,
}
const operations = Object.keys(bodies) as BrowserDeviceOperation[]
const mutations = operations.filter((operation) => operation !== 'list')
const deviceMutations = ['proofs', 'approve', 'revoke'] as const

type RegistryMethod = keyof BrowserDeviceHttpRuntime['registry']
const method: Record<BrowserDeviceOperation, RegistryMethod> = {
  list: 'list',
  challenges: 'issueChallenge',
  'recovery-challenges': 'issueChallenge',
  proofs: 'completeProof',
  approve: 'approve',
  revoke: 'revoke',
}

/** Storage-shaped record, including columns that must not cross HTTP. */
function record(status: string, extra: object = {}) {
  return {
    key_id: KEY,
    farm_id: FARM,
    account_id: 'other_account',
    public_key: publicKey,
    thumbprint: COORDINATE,
    status,
    proof_at: NOW,
    ...extra,
  }
}

async function fixture() {
  const sessions = new MemorySessionRepository(
    [{ id: 'account', sessionVersion: 0, disabled: false }],
    [
      {
        id: 'session_one',
        accountId: 'account',
        accountVersion: 0,
        createdAt: NOW,
        lastSeenAt: NOW,
        absoluteExpiresAt: NOW + ABSOLUTE_MS,
        revokedAt: null,
      },
    ],
  )
  const calls: { method: RegistryMethod; input: unknown }[] = []
  const answers: Partial<Record<RegistryMethod, () => unknown>> = {}
  const answer = async (name: RegistryMethod, input: unknown) => {
    calls.push({ method: name, input })
    return (answers[name]?.() ?? { ok: false, reason: 'denied' }) as never
  }
  const limiter = vi.fn(async (_kind: 'a' | 's', _key: string) => true)
  let issued = 'session_one'
  const runtime: BrowserDeviceHttpRuntime = {
    auth: {
      origin: ORIGIN,
      cookie: {
        name: SESSION_COOKIE_NAME,
        password: 'synthetic-cookie-key-never-used-outside-tests',
        // Outlives both session limits, so the server record decides expiry.
        maxAge: 3600,
        cookie: { ...SESSION_COOKIE_ATTRIBUTES },
      },
      sessions,
      idleTimeoutMs: IDLE_MS,
      lifetimeMs: ABSOLUTE_MS,
      credentials: {
        consumeLimit: limiter,
        find: async () => null,
        issue: async () => issued,
      },
    },
    registry: {
      list: (input) => answer('list', input),
      issueChallenge: (input) => answer('issueChallenge', input),
      completeProof: (input) => answer('completeProof', input),
      approve: (input) => answer('approve', input),
      revoke: (input) => answer('revoke', input),
    },
    admission: { active: 0 },
  }
  async function sealedCookie(sessionId: string): Promise<string> {
    issued = sessionId
    const event = {
      req: new Request(ORIGIN + '/api/auth/login', { method: 'POST' }),
      res: { status: 200, statusText: 'OK', headers: new Headers() },
    }
    await establishSession(event, runtime.auth, {
      accountId: 'account',
      passwordHash: 'unused',
      credentialVersion: '0',
      sessionVersion: '0',
    })
    const value = event.res.headers.getSetCookie().at(-1)?.split(';')[0]
    if (!value) throw new Error('Missing sealed fixture cookie')
    return value
  }
  const cookie = await sealedCookie('session_one')
  function call(
    operation: BrowserDeviceOperation,
    options: {
      body?: object | undefined
      headers?: Record<string, string>
      query?: string
    } = {},
  ) {
    const list = operation === 'list'
    const path = list
      ? `/api/browser-devices?farm_id=${FARM}`
      : `/api/browser-devices/${operation}${options.query ?? ''}`
    const body = 'body' in options ? options.body : bodies[operation]
    const event = {
      req: new Request(ORIGIN + path, {
        method: list ? 'GET' : 'POST',
        headers: {
          cookie,
          ...(list
            ? {}
            : { origin: ORIGIN, 'content-type': 'application/json' }),
          ...options.headers,
        },
        ...(list ? {} : { body: JSON.stringify(body) }),
      }),
      res: { status: 200, statusText: 'OK', headers: new Headers() },
    }
    return Object.assign(browserDeviceRequest(event, runtime, operation), {
      event,
    })
  }
  return {
    runtime,
    sessions,
    calls,
    answers,
    limiter,
    cookie,
    sealedCookie,
    call,
  }
}

async function refusal(promise: Promise<unknown>) {
  return promise.then(
    () => {
      throw new Error('Expected a refusal')
    },
    (error: { status: number; message: string }) => error,
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('session evidence is required before any device operation', () => {
  type Fixture = Awaited<ReturnType<typeof fixture>>
  const invalidSessions: [string, number, (f: Fixture) => unknown][] = [
    ['revoked', 401, (f) => f.sessions.revokeSession('session_one', NOW)],
    [
      'revoked for the whole account',
      401,
      (f) => f.sessions.revokeAccountSessions('account'),
    ],
    ['idle-expired', 401, () => vi.setSystemTime(NOW + IDLE_MS)],
    ['absolutely expired', 401, () => vi.setSystemTime(NOW + ABSOLUTE_MS)],
    [
      'unverifiable because session storage is down',
      503,
      (f) => f.sessions.setAvailableForTest(false),
    ],
  ]

  test.each(invalidSessions)(
    'a session %s keeps no device permission (%i)',
    async (_name, status, invalidate) => {
      const f = await fixture()
      await invalidate(f)
      for (const operation of operations)
        expect(await refusal(f.call(operation))).toMatchObject({ status })
      expect(f.calls).toEqual([])
      expect(f.limiter).not.toHaveBeenCalled()
      expect(f.runtime.admission.active).toBe(0)
    },
  )

  test('missing, tampered and unknown-record cookies never reach the registry', async () => {
    const f = await fixture()
    const unknown = await f.sealedCookie('session_absent')
    for (const cookie of [
      '',
      `${SESSION_COOKIE_NAME}=`,
      f.cookie.slice(0, -8) + 'tampered',
      unknown,
    ])
      for (const operation of operations)
        expect(
          await refusal(f.call(operation, { headers: { cookie } })),
        ).toMatchObject({
          status: 401,
          message: 'Entre na sua conta para continuar.',
        })
    expect(f.calls).toEqual([])
    expect(f.limiter).not.toHaveBeenCalled()
  })

  test('the registry receives only the sealed session reference and server policy', async () => {
    const f = await fixture()
    for (const operation of operations)
      await refusal(
        f.call(operation, {
          headers: {
            'x-account-id': 'other_account',
            'x-session-id': 'session_other',
          },
        }),
      )
    expect(f.calls.map((call) => call.method)).toEqual(
      operations.map((operation) => method[operation]),
    )
    for (const { input } of f.calls) {
      expect(Object.keys(input as object).sort()).toEqual([
        'policy',
        'request',
        'sessionRecordId',
      ])
      expect(input).toMatchObject({
        sessionRecordId: 'session_one',
        policy: { idleTimeoutMs: IDLE_MS },
      })
    }
  })
})

describe('caller input cannot assert device authority', () => {
  test('bodies naming an identity, status or role are refused unprocessed', async () => {
    const f = await fixture()
    for (const operation of mutations)
      for (const extra of [
        { account_id: 'other_account' },
        { status: 'approved' },
        { role: 'owner' },
        { sessionRecordId: 'session_other' },
      ])
        expect(
          await refusal(
            f.call(operation, { body: { ...bodies[operation], ...extra } }),
          ),
        ).toMatchObject({ status: 400 })
    expect(f.calls).toEqual([])
  })

  test('a decision without the full expected binding is refused', async () => {
    const f = await fixture()
    for (const operation of ['approve', 'revoke'] as const)
      for (const missing of Object.keys(decisionBody))
        expect(
          await refusal(
            f.call(operation, {
              body: { ...decisionBody, [missing]: undefined },
            }),
          ),
        ).toMatchObject({ status: 400 })
    expect(f.calls).toEqual([])
  })

  test('mutations without the trusted origin or with query data change nothing', async () => {
    const f = await fixture()
    for (const operation of mutations) {
      for (const origin of ['', 'null', 'https://other.example.invalid'])
        expect(
          await refusal(f.call(operation, { headers: { origin } })),
        ).toMatchObject({ status: 403 })
      expect(
        await refusal(f.call(operation, { query: `?key_id=${KEY}` })),
      ).toMatchObject({ status: 400 })
    }
    expect(f.calls).toEqual([])
    expect(f.limiter).not.toHaveBeenCalled()
  })

  test('an exhausted or unreadable budget stops before the registry', async () => {
    const f = await fixture()
    for (const operation of operations) {
      f.limiter.mockResolvedValueOnce(false)
      expect(await refusal(f.call(operation))).toMatchObject({ status: 429 })
      f.limiter.mockRejectedValueOnce(new Error('private limiter detail'))
      expect(await refusal(f.call(operation))).toMatchObject({
        status: 503,
        message: 'Serviço de dispositivos indisponível. Tente novamente.',
      })
    }
    expect(f.calls).toEqual([])
    expect(f.runtime.admission.active).toBe(0)
  })
})

describe('registry refusals stay refusals', () => {
  test.each([
    ['denied', 403],
    ['invalid-input', 400],
    ['capacity', 409],
    ['storage-unavailable', 503],
    ['unrecognised-reason', 503],
  ])(
    '%s answers %i once, with no retry or fallback',
    async (reason, status) => {
      const f = await fixture()
      for (const operation of operations) {
        f.calls.length = 0
        // Evidence riding on a failure must not be projected to the caller.
        f.answers[method[operation]] = () => ({
          ok: false,
          reason,
          device: record('approved'),
        })
        const error = await refusal(f.call(operation))
        expect(error.status).toBe(status)
        expect(error.message).not.toContain('other_account')
        expect(f.calls.map((call) => call.method)).toEqual([method[operation]])
      }
      expect(f.runtime.admission.active).toBe(0)
    },
  )

  test('a thrown registry error is generic and attempted only once', async () => {
    const f = await fixture()
    for (const operation of operations) {
      f.calls.length = 0
      f.answers[method[operation]] = () => {
        throw new Error('private database detail for session_one')
      }
      expect(await refusal(f.call(operation))).toMatchObject({
        status: 503,
        message: 'Serviço de dispositivos indisponível. Tente novamente.',
      })
      expect(f.calls).toHaveLength(1)
    }
    expect(f.runtime.admission.active).toBe(0)
  })
})

describe('only well-formed registry evidence is projected', () => {
  test.each([
    ['proofs', 'pending'],
    ['proofs', 'approved'],
    ['approve', 'approved'],
    ['revoke', 'revoked'],
  ] as const)(
    '%s reports the registry status %s without upgrading it',
    async (operation, status) => {
      const f = await fixture()
      f.answers[method[operation]] = () => ({
        ok: true,
        device: record(status, { proof_session_id: 'session_other' }),
      })
      const request = f.call(operation)
      expect(await request).toEqual({
        device: {
          keyId: KEY,
          accountId: 'other_account',
          thumbprint: COORDINATE,
          status,
          proofAt: NOW,
        },
        limits: LIMITS,
      })
      expect(request.event.res.headers.get('cache-control')).toBe('no-store')
    },
  )

  test.each([
    ['no status', { status: undefined }],
    ['an unknown status', { status: 'trusted' }],
    ['no owning account', { account_id: undefined }],
    ['no key', { key_id: undefined }],
    ['a malformed thumbprint', { thumbprint: 'short' }],
    ['no proof field', { proof_at: undefined }],
  ])('a record with %s is never reported as a device', async (_name, patch) => {
    const f = await fixture()
    for (const operation of deviceMutations) {
      f.answers[method[operation]] = () => ({
        ok: true,
        device: record('approved', patch),
      })
      expect(await refusal(f.call(operation))).toMatchObject({ status: 503 })
    }
  })

  test('listings keep revoked state and reject unexpected device columns', async () => {
    const f = await fixture()
    const device = {
      keyId: KEY,
      accountId: 'account',
      thumbprint: COORDINATE,
      status: 'revoked',
      proofAt: null,
      createdAt: NOW,
      pendingExpiresAt: null,
    }
    const page = {
      currentAccountId: 'account',
      currentRole: 'viewer',
      devices: [device],
      nextAfter: null,
      limits: LIMITS,
    }
    f.answers.list = () => ({ ok: true, ...page })
    expect(await f.call('list')).toEqual(page)
    for (const invalid of [
      { ...page, devices: [{ ...device, public_key: publicKey }] },
      { ...page, devices: [{ ...device, status: 'trusted' }] },
      { ...page, currentRole: 'superuser' },
      { ...page, currentAccountId: undefined },
    ]) {
      f.answers.list = () => ({ ok: true, ...invalid })
      expect(await refusal(f.call('list'))).toMatchObject({ status: 503 })
    }
  })

  test('an earlier success grants nothing after the session is revoked', async () => {
    const f = await fixture()
    f.answers.approve = () => ({ ok: true, device: record('approved') })
    expect(await f.call('approve')).toMatchObject({
      device: { status: 'approved' },
    })
    await f.sessions.revokeSession('session_one', NOW)
    expect(await refusal(f.call('approve'))).toMatchObject({ status: 401 })
    expect(f.calls).toHaveLength(1)
  })
})
