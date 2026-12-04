import { generateKeyPairSync } from 'node:crypto'
import { beforeEach, describe, expect, test, vi } from 'vitest'

// Unit doubles only: no database, HTTP server, real session or real key custody.
const doubles = vi.hoisted(() => ({
  configuredOrigin: vi.fn(),
  authRuntime: vi.fn(),
  pairingRuntime: vi.fn(),
  useSession: vi.fn(),
  getRequestIP: vi.fn(),
}))
vi.mock('nuxt/server', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useSession: doubles.useSession,
  getRequestIP: doubles.getRequestIP,
}))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: doubles.authRuntime,
}))
vi.mock('../../apps/farm/server/utils/connector-pairing/runtime.ts', () => ({
  pairingConfiguredOrigin: doubles.configuredOrigin,
  connectorPairingRuntime: doubles.pairingRuntime,
}))

import {
  connectorPairing,
  type PairingOperation,
} from '../../apps/farm/server/services/connector-pairing.ts'
import { SESSION_COOKIE_NAME } from '../../apps/farm/server/utils/auth/boundary.ts'
import { PostgresConnectorRevocation } from '../../apps/farm/server/storage/postgres-connector-revocation.ts'
import { PostgresPairing } from '../../apps/farm/server/storage/postgres-pairing.ts'
import { PostgresPairingProof } from '../../apps/farm/server/storage/postgres-pairing-proof.ts'

const origin = 'https://farm.example.invalid'
const sessionRecordId = 'synthetic-session-record'
const farmId = '11111111-1111-4111-8111-111111111111'
const agentId = '22222222-2222-4222-8222-222222222222'
const bytes32 = 'A'.repeat(43)
const fingerprint = 'SHA256:' + bytes32
const publicKey = generateKeyPairSync('ed25519')
  .publicKey.export({ type: 'spki', format: 'der' })
  .toString('base64url')
const issuer = { synthetic: 'issuer' }
const approval = {
  user_code: 'BCDFGHJK',
  farm_id: farmId,
  expected_fingerprint: fingerprint,
}
const completion = {
  device_code: bytes32,
  challenge: {
    v: 1,
    agent_id: agentId,
    public_key_spki: publicKey,
    fingerprint,
    origin,
    audience: 'farm:connector',
    nonce: bytes32,
    issued_at: 1_000,
    expires_at: 61_000,
  },
  signature: 'A'.repeat(86),
}
const bodies: Record<PairingOperation, unknown> = {
  start: { public_key_spki: publicKey, platform: 'linux', version: '1.0.0' },
  challenge: { device_code: bytes32 },
  proof: completion,
  claim: { device_code: bytes32 },
  approve: approval,
  revoke: { expected_fingerprint: fingerprint },
}
const operations = Object.keys(bodies) as PairingOperation[]
const browserOperations: PairingOperation[] = ['approve', 'revoke']
const isBrowser = (operation: PairingOperation) =>
  browserOperations.includes(operation)

const consumeLimit = vi.fn()
const store = {
  start: vi.fn(),
  issue: vi.fn(),
  complete: vi.fn(),
  claim: vi.fn(),
  decide: vi.fn(),
  revoke: vi.fn(),
}
const storeCalls = () =>
  Object.values(store).reduce((n, fn) => n + fn.mock.calls.length, 0)
const method = {
  start: 'start',
  challenge: 'issue',
  proof: 'complete',
  claim: 'claim',
  approve: 'decide',
  revoke: 'revoke',
} as const

beforeEach(() => {
  vi.resetAllMocks()
  doubles.configuredOrigin.mockReturnValue(origin)
  doubles.authRuntime.mockReturnValue({
    origin,
    cookie: {},
    idleTimeoutMs: 60_000,
    credentials: { consumeLimit },
  })
  doubles.useSession.mockResolvedValue({ data: { sessionRecordId } })
  doubles.getRequestIP.mockReturnValue('192.0.2.1')
  consumeLimit.mockResolvedValue(true)
  doubles.pairingRuntime.mockResolvedValue({
    pairing: {
      start: store.start,
      claim: store.claim,
      decide: store.decide,
    },
    proof: { issue: store.issue, complete: store.complete },
    revocation: { revoke: store.revoke },
    issuer,
  })
})

interface Options {
  body?: unknown
  raw?: string
  headers?: Record<string, string>
  method?: string
  search?: string
}
function pairingEvent(operation: PairingOperation, options: Options = {}) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(isBrowser(operation)
      ? { origin, cookie: `${SESSION_COOKIE_NAME}=sealed` }
      : {}),
    ...options.headers,
  }
  const verb = options.method ?? 'POST'
  const req = new Request(
    `${origin}/api/connector-pairing/${operation}${options.search ?? ''}`,
    {
      method: verb,
      headers,
      ...(verb === 'GET'
        ? {}
        : {
            body:
              options.raw ?? JSON.stringify(options.body ?? bodies[operation]),
          }),
    },
  )
  return { req, res: { headers: new Headers() } }
}
function run(
  operation: PairingOperation,
  event = pairingEvent(operation),
  target: { farmId: string; agentId: string } | undefined = {
    farmId,
    agentId,
  },
) {
  return connectorPairing(
    event as never,
    operation,
    operation === 'revoke' ? target : undefined,
  )
}
function expectNothingSpent(event: ReturnType<typeof pairingEvent>) {
  expect(consumeLimit).not.toHaveBeenCalled()
  expect(event.req.bodyUsed).toBe(false)
  expect(doubles.pairingRuntime).not.toHaveBeenCalled()
  expect(storeCalls()).toBe(0)
}

describe('refusals before the enrollment runtime is reached', () => {
  test.each(browserOperations)(
    '%s from a foreign, missing or lookalike origin spends nothing',
    async (operation) => {
      for (const value of [
        '',
        'null',
        'https://evil.example.invalid',
        'https://farm.example.invalid.evil.invalid',
        'http://farm.example.invalid',
      ]) {
        const event = pairingEvent(operation, { headers: { origin: value } })
        await expect(run(operation, event)).rejects.toMatchObject({
          status: 403,
        })
        expectNothingSpent(event)
      }
      expect(doubles.useSession).not.toHaveBeenCalled()
    },
  )

  test.each(browserOperations)(
    '%s without a usable sealed session cookie is unauthorized',
    async (operation) => {
      for (const cookie of [
        'unrelated=1',
        `${SESSION_COOKIE_NAME}=`,
        `x${SESSION_COOKIE_NAME}=sealed`,
      ]) {
        const event = pairingEvent(operation, { headers: { cookie } })
        await expect(run(operation, event)).rejects.toMatchObject({
          status: 401,
        })
        expectNothingSpent(event)
      }
      expect(doubles.useSession).not.toHaveBeenCalled()
    },
  )

  test.each(browserOperations)(
    '%s with a malformed sealed session identity is unauthorized',
    async (operation) => {
      for (const id of [
        undefined,
        '',
        42,
        ['synthetic'],
        'with space',
        "x' OR '1'='1",
        'x'.repeat(129),
      ]) {
        doubles.useSession.mockResolvedValue({
          data: { sessionRecordId: id },
        })
        const event = pairingEvent(operation)
        await expect(run(operation, event)).rejects.toMatchObject({
          status: 401,
        })
        expectNothingSpent(event)
      }
    },
  )

  test.each(['start', 'challenge', 'proof', 'claim'] as const)(
    'machine %s refuses browser credentials',
    async (operation) => {
      for (const headers of [
        { cookie: `${SESSION_COOKIE_NAME}=sealed` },
        { origin },
      ]) {
        const event = pairingEvent(operation, { headers })
        await expect(run(operation, event)).rejects.toMatchObject({
          status: 403,
        })
        expectNothingSpent(event)
      }
    },
  )

  test.each(operations)(
    '%s refuses a non-POST or query-bearing request',
    async (operation) => {
      for (const options of [
        { method: 'GET' },
        { search: `?farm_id=${farmId}` },
      ]) {
        const event = pairingEvent(operation, options)
        await expect(run(operation, event)).rejects.toMatchObject({
          status: 400,
        })
        expectNothingSpent(event)
      }
    },
  )

  test.each(operations)(
    '%s is unavailable when pairing and session origins differ',
    async (operation) => {
      doubles.configuredOrigin.mockReturnValue('https://other.example.invalid')
      const event = pairingEvent(operation)
      await expect(run(operation, event)).rejects.toMatchObject({
        status: 503,
      })
      expectNothingSpent(event)
    },
  )

  test.each(operations)(
    '%s over limit or with an unavailable limiter never reads the body',
    async (operation) => {
      for (const [setup, status] of [
        [() => consumeLimit.mockResolvedValue(false), 429],
        [() => consumeLimit.mockRejectedValue(new Error('synthetic')), 503],
      ] as const) {
        setup()
        const event = pairingEvent(operation)
        await expect(run(operation, event)).rejects.toMatchObject({ status })
        expect(event.req.bodyUsed).toBe(false)
        expect(doubles.pairingRuntime).not.toHaveBeenCalled()
        expect(storeCalls()).toBe(0)
      }
    },
  )

  test('limits are bound to the sealed session or the transport source', async () => {
    store.decide.mockResolvedValue({ ok: true, status: 'approved' })
    await run('approve')
    expect(consumeLimit.mock.calls).toEqual([
      ['s', `pairing-browser:approve:${sessionRecordId}`],
    ])
    expect(doubles.getRequestIP).not.toHaveBeenCalled()

    consumeLimit.mockClear()
    store.issue.mockResolvedValue({ ok: true, challenge: {} })
    const event = pairingEvent('challenge', {
      headers: { 'x-forwarded-for': '198.51.100.9' },
    })
    await run('challenge', event)
    expect(doubles.getRequestIP).toHaveBeenCalledWith(event, {
      xForwardedFor: false,
    })
    expect(consumeLimit.mock.calls).toEqual([
      ['s', 'pairing-global'],
      ['s', 'pairing-source:192.0.2.1'],
    ])
  })

  test.each(operations)(
    '%s with an ambiguous body never loads the runtime',
    async (operation) => {
      for (const raw of ['', '{', '{"device_code":"a","device_code":"b"}']) {
        await expect(
          run(operation, pairingEvent(operation, { raw })),
        ).rejects.toMatchObject({ status: 400 })
      }
      expect(doubles.pairingRuntime).not.toHaveBeenCalled()
      expect(storeCalls()).toBe(0)
    },
  )
})

// The real storage classes own identity validation; only their SQL handle is a double.
describe('malformed identities refuse before any storage transaction', () => {
  const begin = vi.fn()
  beforeEach(() => {
    begin.mockReset().mockRejectedValue(new Error('synthetic storage'))
    const sql = { begin } as never
    const binding = { origin, audience: 'farm:connector' }
    doubles.pairingRuntime.mockResolvedValue({
      pairing: new PostgresPairing(sql, binding),
      proof: new PostgresPairingProof(sql, binding),
      revocation: new PostgresConnectorRevocation(sql),
      issuer,
    })
  })

  test.each(operations)(
    'a well-formed %s request does reach the transaction',
    async (operation) => {
      await expect(run(operation)).rejects.toMatchObject({ status: 503 })
      expect(begin).toHaveBeenCalledTimes(1)
    },
  )

  const { signature: _, ...unsigned } = completion
  const malformed: [PairingOperation, string, unknown][] = [
    ['approve', 'no farm', { ...approval, farm_id: undefined }],
    ['approve', 'non-UUID farm', { ...approval, farm_id: 'farm-1' }],
    [
      'approve',
      'uppercase farm',
      { ...approval, farm_id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' },
    ],
    [
      'approve',
      'no fingerprint',
      { ...approval, expected_fingerprint: undefined },
    ],
    [
      'approve',
      'unformatted fingerprint',
      { ...approval, expected_fingerprint: bytes32 },
    ],
    ['approve', 'formatted user code', { ...approval, user_code: 'BCDF-GHJK' }],
    ['approve', 'claimed account', { ...approval, account_id: agentId }],
    ['approve', 'claimed session', { ...approval, sessionRecordId: 'other' }],
    ['approve', 'claimed decision', { ...approval, decision: 'approve' }],
    ['approve', 'array', [approval]],
    ['proof', 'unsigned', unsigned],
    ['proof', 'empty signature', { ...completion, signature: '' }],
    ['proof', 'bare device code', { device_code: bytes32 }],
    [
      'proof',
      'extended challenge',
      {
        ...completion,
        challenge: { ...completion.challenge, farm_id: farmId },
      },
    ],
    ['claim', 'short device code', { device_code: 'A' }],
    ['claim', 'claimed farm', { device_code: bytes32, farm_id: farmId }],
    ['claim', 'claimed approval', { device_code: bytes32, status: 'approved' }],
    ['challenge', 'user code instead', { user_code: approval.user_code }],
    ['start', 'claimed identity', { ...(bodies.start as object), agentId }],
    [
      'start',
      'non-Ed25519 key',
      { ...(bodies.start as object), public_key_spki: 'A'.repeat(59) },
    ],
  ]
  test.each(malformed)('%s refuses %s', async (operation, _name, body) => {
    await expect(
      run(operation, pairingEvent(operation, { body })),
    ).rejects.toMatchObject({ status: 400 })
    expect(begin).not.toHaveBeenCalled()
  })

  test.each([
    ['a missing target', null],
    ['a malformed farm', { farmId: 'farm-1', agentId }],
    ['a malformed agent', { farmId, agentId: 'agent-1' }],
  ] as const)('revoke refuses %s', async (_name, target) => {
    await expect(
      connectorPairing(
        pairingEvent('revoke') as never,
        'revoke',
        target ?? undefined,
      ),
    ).rejects.toMatchObject({ status: 400 })
    expect(begin).not.toHaveBeenCalled()
  })

  test.each([
    {},
    { expected_fingerprint: 'SHA256:short' },
    { expected_fingerprint: fingerprint, farmId: agentId },
    { expected_fingerprint: fingerprint, sessionRecordId: 'other' },
  ])('revoke refuses body %j', async (body) => {
    await expect(
      run('revoke', pairingEvent('revoke', { body })),
    ).rejects.toMatchObject({ status: 400 })
    expect(begin).not.toHaveBeenCalled()
  })
})

describe('storage decisions', () => {
  test.each(operations)(
    '%s refusal is surfaced once, without retry or fallback',
    async (operation) => {
      for (const [reason, status] of [
        ['denied', 403],
        ['invalid-input', 400],
        ['capacity', 429],
        ['slow-down', 429],
        ['storage-unavailable', 503],
      ] as const) {
        const call = store[method[operation]]
        call.mockReset().mockResolvedValue({ ok: false, reason })
        const event = pairingEvent(operation)
        await expect(run(operation, event)).rejects.toMatchObject({ status })
        expect(call).toHaveBeenCalledTimes(1)
        expect(storeCalls()).toBe(1)
        expect(event.res.headers.get('cache-control')).toBe('no-store')
        expect(event.res.headers.get('referrer-policy')).toBe('no-referrer')
      }
    },
  )

  test('denied and unrecognized storage reasons share one public response', async () => {
    const messages = new Set<string>()
    for (const operation of ['approve', 'proof', 'claim', 'revoke'] as const)
      for (const reason of ['denied', 'unmapped-reason', '']) {
        store[method[operation]].mockResolvedValue({ ok: false, reason })
        const error = await run(operation).then(
          () => {
            throw new Error('Expected refusal')
          },
          (caught: { status: number; message: string }) => caught,
        )
        expect(error.status).toBe(403)
        messages.add(error.message)
      }
    expect([...messages]).toEqual([
      'Não foi possível autorizar esta solicitação.',
    ])
  })

  test('approve takes authority only from the sealed session and configured policy', async () => {
    store.decide.mockResolvedValue({
      ok: true,
      status: 'approved',
      accountId: 'internal',
    })
    await expect(run('approve')).resolves.toStrictEqual({ status: 'approved' })
    expect(store.decide.mock.calls).toStrictEqual([
      [
        {
          request: approval,
          sessionRecordId,
          policy: { idleTimeoutMs: 60_000 },
          decision: 'approve',
        },
      ],
    ])
    expect(storeCalls()).toBe(1)
  })

  test('revoke binds the route target, expected fingerprint and sealed session', async () => {
    store.revoke.mockResolvedValue({
      ok: true,
      status: 'revoked',
      credential: 'synthetic',
      revokedAt: 5,
      accountId: 'internal',
    })
    await expect(run('revoke')).resolves.toStrictEqual({
      status: 'revoked',
      credential: 'synthetic',
      revokedAt: 5,
    })
    expect(store.revoke.mock.calls).toStrictEqual([
      [
        {
          farmId,
          agentId,
          expectedFingerprint: fingerprint,
          sessionRecordId,
          policy: { idleTimeoutMs: 60_000 },
        },
      ],
    ])
    expect(storeCalls()).toBe(1)
  })

  test('machine operations forward the body unchanged and never decide an approval', async () => {
    store.start.mockResolvedValue({
      ok: true,
      response: { synthetic: 'start' },
    })
    store.issue.mockResolvedValue({ ok: true, challenge: { synthetic: 'c' } })
    store.complete.mockResolvedValue({
      ok: true,
      status: 'verified',
      agentId,
      fingerprint,
      internal: 'hidden',
    })
    store.claim.mockResolvedValue({ ok: true, status: 'pending' })

    await expect(run('start')).resolves.toStrictEqual({ synthetic: 'start' })
    await expect(run('challenge')).resolves.toStrictEqual({ synthetic: 'c' })
    await expect(run('proof')).resolves.toStrictEqual({
      status: 'verified',
      agentId,
      fingerprint,
    })
    await expect(run('claim')).resolves.toStrictEqual({ status: 'pending' })

    expect(store.start.mock.calls).toStrictEqual([[bodies.start]])
    expect(store.issue.mock.calls).toStrictEqual([[bodies.challenge]])
    expect(store.complete.mock.calls).toStrictEqual([[bodies.proof]])
    expect(store.claim.mock.calls).toStrictEqual([[bodies.claim, issuer]])
    expect(store.decide).not.toHaveBeenCalled()
    expect(store.revoke).not.toHaveBeenCalled()
    expect(doubles.useSession).not.toHaveBeenCalled()
  })
})
