import { createHash, randomUUID } from 'node:crypto'
import type { RequestEvent } from 'nuxt/server'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeControlProof } from '../../packages/farm-protocol/src/control-session-binding.ts'
import { encodePauseAdmissionProof } from '../../packages/farm-protocol/src/pause-capability.ts'

// Pure in-process doubles: no sealed cookie crypto, password runtime, storage or listener.
const session = vi.hoisted(() => ({
  authenticatedSession: vi.fn(),
  sealedSessionRecordId: vi.fn(),
}))
vi.mock('nuxt/server', () => ({
  createError: (input: { status: number; message: string }) =>
    Object.assign(new Error(input.message), input),
}))
vi.mock('../../apps/farm/server/services/authenticated-session.ts', () => ({
  authResponse: () => {},
  ...session,
}))

import {
  pauseAuthorityRequest,
  type PauseAuthorityHttpRuntime,
  type PauseAuthorityOperation,
} from '../../apps/farm/server/services/pause-authority-http.ts'

const origin = 'https://farm.example.test'
const digest = 'A'.repeat(43)
const signature = 'A'.repeat(86)
const operations = ['challenges', 'capabilities'] as const
const unavailableMessage =
  'Autorização de pausa indisponível. Não repita automaticamente.'

const consumeLimit = vi.fn()
const issueChallenge = vi.fn()
const issueCapability = vi.fn()
const runtime = {
  auth: { origin, credentials: { consumeLimit } },
  authority: { issueChallenge, issueCapability },
} as unknown as PauseAuthorityHttpRuntime

let bodies: Record<PauseAuthorityOperation, Record<string, string>>
let challenge: Record<string, unknown>
let capability: Record<string, unknown>
let browserProofWire: string

beforeAll(async () => {
  const browser = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )
  const connector = await crypto.subtle.generateKey('Ed25519', true, [
    'sign',
    'verify',
  ])
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    browser.publicKey,
  )
  const spki = Buffer.from(
    await crypto.subtle.exportKey('spki', connector.publicKey),
  )
  const now = 1_700_000_000_000
  const identity = {
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    account_id: 'synthetic-account',
    key_id: randomUUID(),
    assignment_id: randomUUID(),
    transport_id: randomUUID(),
    origin,
    audience: 'test:pause',
  }
  const keys = {
    browser_public_key: { kty, crv, x, y },
    browser_thumbprint: digest,
    connector_fingerprint:
      'SHA256:' + createHash('sha256').update(spki).digest('base64url'),
    credential_jti: randomUUID(),
  }
  const binding = {
    v: 1,
    purpose: 'pause-rtc',
    ...identity,
    ...keys,
    connector_public_key_spki: spki.toString('base64url'),
    browser_nonce: digest,
    connector_nonce: digest,
    issued_at: now,
    expires_at: now + 30000,
    offer_sha256: digest,
    answer_sha256: digest,
    browser_dtls: Array(32).fill('AA').join(':'),
    connector_dtls: Array(32).fill('BB').join(':'),
  }
  challenge = {
    v: 1,
    purpose: 'pause-admission',
    challenge_id: randomUUID(),
    ...identity,
    browser_thumbprint: digest,
    control_binding_sha256: digest,
    admission_nonce: digest,
    issued_at: now,
    expires_at: now + 8000,
  }
  capability = {
    v: 1,
    purpose: 'pause-authority',
    capability_id: randomUUID(),
    kid: 'test-key',
    issuer: 'test:issuer',
    ...identity,
    ...keys,
    issued_at: now,
    expires_at: now + 30000,
    role: 'operator',
    printer_key: 'synthetic-only',
    control_binding_sha256: digest,
    admission_nonce: digest,
    actions: ['pause'],
    signature,
  }
  browserProofWire = encodeControlProof({
    v: 1,
    role: 'browser',
    binding,
    signature,
  })
  bodies = {
    challenges: {
      browserProofWire,
      connectorProofWire: encodeControlProof({
        v: 1,
        role: 'connector',
        binding,
        signature,
      }),
      admissionNonce: digest,
    },
    capabilities: {
      admissionProofWire: encodePauseAdmissionProof({ challenge, signature }),
    },
  }
})

beforeEach(() => {
  session.authenticatedSession
    .mockReset()
    .mockResolvedValue({ accountId: 'synthetic-account' })
  session.sealedSessionRecordId.mockReset().mockResolvedValue('session_one')
  consumeLimit.mockReset().mockResolvedValue(true)
  issueChallenge
    .mockReset()
    .mockImplementation(async () => ({ ok: true, challenge }))
  issueCapability
    .mockReset()
    .mockImplementation(async () => ({ ok: true, capability }))
})

function event(
  operation: PauseAuthorityOperation,
  options: {
    body?: string | null
    headers?: Record<string, string>
    signal?: AbortSignal
  } = {},
) {
  return {
    req: new Request(`${origin}/api/pause-authority/${operation}`, {
      method: 'POST',
      headers: {
        origin,
        'content-type': 'application/json',
        ...options.headers,
      },
      body:
        options.body === undefined
          ? JSON.stringify(bodies[operation])
          : options.body,
      ...(options.signal ? { signal: options.signal } : {}),
    }),
    res: { headers: new Headers() },
  } as unknown as Pick<RequestEvent, 'req' | 'res'>
}
const send = (operation: PauseAuthorityOperation, request = event(operation)) =>
  pauseAuthorityRequest(request, runtime, operation)
const refused = () => Object.assign(new Error('refused'), { status: 401 })
function expectNoDispatch() {
  expect(issueChallenge).not.toHaveBeenCalled()
  expect(issueCapability).not.toHaveBeenCalled()
}

describe('pause authority HTTP refusal boundaries', () => {
  it.each(operations)(
    '%s refuses a non-current actor or exhausted quota before reading the body',
    async (operation) => {
      const cases: [() => void, number, number][] = [
        [
          () => session.authenticatedSession.mockRejectedValueOnce(refused()),
          401,
          0,
        ],
        [
          () => session.sealedSessionRecordId.mockRejectedValueOnce(refused()),
          401,
          0,
        ],
        [() => consumeLimit.mockResolvedValueOnce(false), 429, 1],
        [
          () => consumeLimit.mockRejectedValueOnce(new Error('private detail')),
          503,
          1,
        ],
      ]
      for (const [arrange, status, quotaCalls] of cases) {
        consumeLimit.mockClear()
        arrange()
        const request = event(operation)
        await expect(send(operation, request)).rejects.toMatchObject({
          status,
        })
        expect(consumeLimit).toHaveBeenCalledTimes(quotaCalls)
        expect(request.req.bodyUsed).toBe(false)
      }
      expectNoDispatch()
    },
  )

  it.each(operations)(
    '%s never dispatches a request aborted before or during quota',
    async (operation) => {
      const early = new AbortController()
      early.abort()
      await expect(
        send(operation, event(operation, { signal: early.signal })),
      ).rejects.toMatchObject({ status: 408 })
      expect(consumeLimit).not.toHaveBeenCalled()

      const late = new AbortController()
      consumeLimit.mockImplementationOnce(async () => {
        late.abort()
        return true
      })
      await expect(
        send(operation, event(operation, { signal: late.signal })),
      ).rejects.toMatchObject({ status: 408 })
      expect(consumeLimit).toHaveBeenCalledTimes(1)
      expectNoDispatch()
    },
  )

  it.each(operations)(
    '%s refuses absent or inconsistent declared body lengths without dispatch',
    async (operation) => {
      const size = Buffer.byteLength(JSON.stringify(bodies[operation]))
      for (const [options, status] of [
        [{ body: null }, 400],
        [{ headers: { 'content-length': `0${size}` } }, 400],
        [{ headers: { 'content-length': '9007199254740992' } }, 400],
        [{ headers: { 'content-length': String(size - 1) } }, 400],
        [{ headers: { 'content-length': String(size + 1) } }, 400],
        [{ headers: { 'content-length': '102401' } }, 413],
      ] as const)
        await expect(
          send(operation, event(operation, options)),
        ).rejects.toMatchObject({ status })
      expectNoDispatch()
    },
  )

  it('refuses cross-route envelopes and a connector proof in the browser slot', async () => {
    for (const [operation, body] of [
      ['challenges', bodies.capabilities],
      ['capabilities', bodies.challenges],
      [
        'challenges',
        {
          ...bodies.challenges,
          browserProofWire: bodies.challenges.connectorProofWire,
        },
      ],
      ['capabilities', { admissionProofWire: browserProofWire }],
      [
        'capabilities',
        {
          admissionProofWire: ' ' + bodies.capabilities.admissionProofWire,
        },
      ],
    ] as const)
      await expect(
        send(operation, event(operation, { body: JSON.stringify(body) })),
      ).rejects.toMatchObject({ status: 400 })
    expectNoDispatch()
  })

  it.each(operations)(
    '%s maps each service refusal once, with no retry, and releases its slot',
    async (operation) => {
      const issue =
        operation === 'challenges' ? issueChallenge : issueCapability
      // More refusals than the eight request slots: a leak would turn later statuses into 503.
      for (const [reason, status] of [
        ['invalid-input', 400],
        ['denied', 403],
        ['capacity', 409],
        ['rate-limited', 429],
        ['storage-unavailable', 503],
        ['invalid-input', 400],
        ['denied', 403],
        ['capacity', 409],
        ['rate-limited', 429],
        ['denied', 403],
      ] as const) {
        issue.mockClear().mockResolvedValueOnce({ ok: false, reason })
        await expect(send(operation)).rejects.toMatchObject({ status })
        expect(issue).toHaveBeenCalledTimes(1)
      }
      await expect(send(operation)).resolves.toBeDefined()
    },
  )

  it.each(operations)(
    '%s fails closed on an unrecognised or missing decision',
    async (operation) => {
      const issue =
        operation === 'challenges' ? issueChallenge : issueCapability
      for (const decision of [
        { ok: false, reason: 'revision-changed' },
        { ok: false, reason: 'toString' },
        { ok: false },
        { ok: true },
        undefined,
      ]) {
        issue.mockClear().mockResolvedValueOnce(decision)
        await expect(send(operation)).rejects.toMatchObject({
          status: 503,
          message: unavailableMessage,
        })
        expect(issue).toHaveBeenCalledTimes(1)
      }
    },
  )

  it('withholds success decisions that violate cross-field authority rules', async () => {
    await expect(send('challenges')).resolves.toEqual({ challenge })
    await expect(send('capabilities')).resolves.toEqual({ capability })
    const issuedAt = capability.issued_at as number
    for (const decision of [
      { ...challenge, expires_at: issuedAt + 8001 },
      { ...challenge, expires_at: issuedAt },
      { ...challenge, session_record_id: 'session_one' },
    ]) {
      issueChallenge.mockResolvedValueOnce({ ok: true, challenge: decision })
      await expect(send('challenges')).rejects.toMatchObject({
        status: 503,
        message: unavailableMessage,
      })
    }
    for (const decision of [
      { ...capability, role: 'viewer' },
      { ...capability, actions: ['pause', 'gcode'] },
      { ...capability, actions: ['pause', 'pause'] },
      { ...capability, expires_at: issuedAt + 30001 },
      { ...capability, session_record_id: 'session_one' },
    ]) {
      issueCapability.mockResolvedValueOnce({
        ok: true,
        capability: decision,
      })
      await expect(send('capabilities')).rejects.toMatchObject({
        status: 503,
        message: unavailableMessage,
      })
    }
  })
})
