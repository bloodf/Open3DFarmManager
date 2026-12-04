import { beforeAll, describe, expect, it } from 'vitest'
import {
  API_ENVELOPE_CLOCK_SKEW_MS,
  API_ENVELOPE_ISSUER,
  ApiEnvelopeV1,
  apiEnvelopePayload,
  decodeApiEnvelopeFrame,
  decodeApiEnvelopeResultFrame,
  encodeApiEnvelopeFrame,
  encodeApiEnvelopeResultFrame,
  signApiEnvelope,
  verifyApiEnvelope,
  withoutRefusalMessage,
  type SignedApiEnvelopeV1,
} from '../../packages/farm-protocol/src/api-envelope.ts'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'

const NOW = 1_800_000_000_000
const TTL = 60_000
const id = (digit: string) =>
  `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`
const FARM = id('1')
const AGENT = id('2')
const OTHER = id('9')
const pin = { farmId: FARM, agentId: AGENT, now: NOW }

const claims = {
  v: 1,
  purpose: 'api-envelope',
  issuer: API_ENVELOPE_ISSUER,
  kid: 'api-1',
  app_id: id('3'),
  grant_id: id('4'),
  farm_id: FARM,
  agent_id: AGENT,
  assignment_id: id('5'),
  resource_id: id('6'),
  cmd_id: id('7'),
  nonce: 'A'.repeat(22),
  issued_at: NOW,
  expires_at: NOW + TTL,
  scope: 'control:extended',
  grant_epoch: NOW,
  kind: 'action',
  action: { action: 'set_temperature', args: { heater: 'bed', target_c: 60 } },
} as const

let keys: CryptoKeyPair
let signed: SignedApiEnvelopeV1

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])) as CryptoKeyPair
  signed = await signApiEnvelope(claims, keys.privateKey)
})

const verify = (input: unknown, at: Partial<typeof pin> = {}) =>
  verifyApiEnvelope(input, keys.publicKey, { ...pin, ...at })
const invalid = { ok: false, reason: 'invalid' }

describe('signed binding', () => {
  it('returns exactly the signed claims, without the signature', async () => {
    expect(await verify(signed)).toEqual({ ok: true, envelope: claims })
  })

  // Each replacement is schema-valid, so only the signature can refuse it.
  it.each<[string, Record<string, unknown>]>([
    ['key id', { kid: 'api-2' }],
    ['app', { app_id: OTHER }],
    ['grant', { grant_id: OTHER }],
    ['printer assignment', { assignment_id: OTHER }],
    ['API resource', { resource_id: OTHER }],
    ['command id', { cmd_id: OTHER }],
    ['nonce', { nonce: 'B'.repeat(21) + 'A' }],
    ['issue time', { issued_at: NOW - 1 }],
    ['grant epoch', { grant_epoch: NOW - 1 }],
    ['scope', { scope: 'control:emergency' }],
    ['action', { action: { action: 'emergency_stop', args: {} } }],
    [
      'action argument',
      {
        action: {
          action: 'set_temperature',
          args: { heater: 'bed', target_c: 61 },
        },
      },
    ],
  ])('refuses a changed %s', async (_field, change) => {
    const tampered = { ...signed, ...change }
    const { signature: _signature, ...unsigned } = tampered
    expect(ApiEnvelopeV1.safeParse(unsigned).success).toBe(true)
    expect(await verify(tampered)).toEqual(invalid)
  })

  it.each(['scope', 'grant_epoch'] as const)(
    'refuses a stripped %s claim',
    async (field) => {
      const stripped: Record<string, unknown> = { ...signed }
      delete stripped[field]
      expect(await verify(stripped)).toEqual(invalid)
    },
  )

  it('refuses a changed agent even when the verifier pins the new one', async () => {
    expect(
      await verify({ ...signed, agent_id: OTHER }, { agentId: OTHER }),
    ).toEqual(invalid)
  })

  it('binds every part of a job file', async () => {
    const { action: _action, ...base } = claims
    const job = {
      file_url: 'https://files.example.invalid/part.gcode',
      sha256: 'a'.repeat(64),
      size_bytes: 100,
      display_name: 'part.gcode',
    }
    const envelope = await signApiEnvelope(
      { ...base, kind: 'job', scope: 'jobs:start', job },
      keys.privateKey,
    )
    expect((await verify(envelope)).ok).toBe(true)
    for (const change of [
      { file_url: 'https://files.example.invalid/other.gcode' },
      { sha256: 'b'.repeat(64) },
      { size_bytes: 101 },
      { display_name: 'other.gcode' },
    ])
      expect(await verify({ ...envelope, job: { ...job, ...change } })).toEqual(
        invalid,
      )
  })

  it('requires the envelope domain prefix under the same issuer key', async () => {
    const undomained = Buffer.from(
      await crypto.subtle.sign(
        'Ed25519',
        keys.privateKey,
        new TextEncoder().encode(canonicalize(claims)),
      ),
    ).toString('base64url')
    expect(await verify({ ...claims, signature: undomained })).toEqual(invalid)

    const domained = Buffer.from(
      await crypto.subtle.sign(
        'Ed25519',
        keys.privateKey,
        apiEnvelopePayload(claims),
      ),
    ).toString('base64url')
    expect((await verify({ ...claims, signature: domained })).ok).toBe(true)
  })
})

describe('refusal order and time edges', () => {
  // The Connector reports `expired` back, so a forged envelope must never earn it.
  it.each<[string, Partial<typeof pin>]>([
    ['expired', { now: NOW + TTL }],
    ['future', { now: NOW - API_ENVELOPE_CLOCK_SKEW_MS - 1 }],
    ['foreign', { farmId: OTHER }],
  ])('calls a forged %s envelope only invalid', async (_case, at) => {
    expect(await verify({ ...signed, app_id: OTHER }, at)).toEqual(invalid)
  })

  it('reports a foreign target before its expiry', async () => {
    expect(await verify(signed, { agentId: OTHER, now: NOW + TTL })).toEqual({
      ok: false,
      reason: 'identity',
    })
  })

  it('accepts the last valid millisecond and the full clock skew', async () => {
    expect((await verify(signed, { now: NOW + TTL - 1 })).ok).toBe(true)
    expect(
      (await verify(signed, { now: NOW - API_ENVELOPE_CLOCK_SKEW_MS })).ok,
    ).toBe(true)
  })

  it('refuses a duplicate target key in the wire frame', () => {
    const wire = encodeApiEnvelopeFrame({
      v: 1,
      t: 'api-envelope.command',
      envelope: signed,
    })
    const duplicated = wire.replace(
      `"farm_id":"${FARM}"`,
      `"farm_id":"${OTHER}","farm_id":"${FARM}"`,
    )
    expect(duplicated).not.toBe(wire)
    expect(() => decodeApiEnvelopeFrame(duplicated)).toThrow('duplicate-key')
  })
})

describe('unknown outcome never implies retry', () => {
  const result = {
    v: 1,
    t: 'api-envelope.result',
    cmd_id: claims.cmd_id,
    at: NOW,
  }

  it.each<[string, Record<string, unknown>]>([
    ['an unknown outcome', { outcome: 'outcome-unknown' }],
    ['a retry request', { outcome: 'failed', retry: true }],
    [
      'a retryable refusal',
      { outcome: 'refused', refusal_code: 'not-ready', retryable: true },
    ],
  ])('cannot carry %s in either direction', (_case, extra) => {
    const frame = { ...result, ...extra }
    expect(() => encodeApiEnvelopeResultFrame(frame)).toThrow()
    const wire = canonicalize(frame)
    expect(() => decodeApiEnvelopeResultFrame(wire)).toThrow()
    // The downgrade for older servers must not repair it into a valid result.
    expect(withoutRefusalMessage(wire)).toBe(wire)
  })

  it('removes only the operator message when downgrading a refusal', () => {
    const refusal = {
      ...result,
      outcome: 'refused',
      refusal_code: 'unsupported',
      detail: 'invalid-command',
    }
    const wire = encodeApiEnvelopeResultFrame({
      ...refusal,
      message: 'Comando recusado.',
    })
    expect(decodeApiEnvelopeResultFrame(withoutRefusalMessage(wire))).toEqual(
      refusal,
    )
  })
})
