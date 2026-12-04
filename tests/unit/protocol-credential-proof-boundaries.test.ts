/**
 * Credential proof wire boundaries. Synthetic in-process keys only. The
 * schemas are structural: matching a challenge to the caller's identity,
 * token and clock belongs to the signer and the acceptor, not to this file.
 */
import { generateKeyPairSync, sign, verify } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import {
  CredentialProofChallenge,
  CredentialProofCompletion,
  CredentialProofRequest,
  credentialProofPayload,
} from '../../packages/farm-protocol/src/credential-proof.ts'
import {
  TelemetryProofChallenge,
  telemetryProofPayload,
} from '../../packages/farm-protocol/src/telemetry-proof.ts'

const AGENT = '1a2b3c4d-0000-4000-8000-00000000000a'
const FARM = '1a2b3c4d-0000-4000-8000-00000000000b'
const JTI = '1a2b3c4d-0000-4000-8000-00000000000c'
const CONNECTION = '1a2b3c4d-0000-4000-8000-00000000000d'

const digest = (byte: number) => Buffer.alloc(32, byte).toString('base64url')

function key() {
  const pair = generateKeyPairSync('ed25519')
  return {
    ...pair,
    spki: pair.publicKey
      .export({ format: 'der', type: 'spki' })
      .toString('base64url'),
  }
}
const own = key()
const foreign = key()

const challenge: CredentialProofChallenge = {
  v: 1,
  agent_id: AGENT,
  farm_id: FARM,
  jti: JTI,
  connection_id: CONNECTION,
  public_key_spki: own.spki,
  fingerprint: 'SHA256:' + digest(1),
  thumbprint: digest(2),
  token_hash: digest(3),
  origin: 'https://farm.example',
  audience: 'synthetic-audience',
  purpose: 'signalling',
  generation: 1,
  nonce: digest(4),
  issued_at: 1_000_000,
  expires_at: 1_030_000,
}

const signed = (bytes: Uint8Array, privateKey: KeyObject) =>
  sign(null, bytes, privateKey)
const signature = signed(credentialProofPayload(challenge), own.privateKey)
const verifies = (input: unknown, publicKey = own.publicKey) =>
  verify(null, credentialProofPayload(input), publicKey, signature)

const completion = {
  token: 'synthetic-token',
  agentId: AGENT,
  farmId: FARM,
  connectionId: CONNECTION,
  challenge,
  signature: signature.toString('base64url'),
}

/** A challenge the schema refuses must also never become signable bytes. */
function refused(patch: Record<string, unknown>) {
  const input = { ...challenge, ...patch }
  expect(CredentialProofChallenge.safeParse(input).success).toBe(false)
  expect(() => credentialProofPayload(input)).toThrow()
  expect(
    CredentialProofCompletion.safeParse({ ...completion, challenge: input })
      .success,
  ).toBe(false)
}

describe('credential proof lifetime', () => {
  test('allows at most sixty seconds, wherever the window starts', () => {
    for (const issued_at of [0, 1_000_000, Number.MAX_SAFE_INTEGER - 60_000]) {
      const longest = {
        ...challenge,
        issued_at,
        expires_at: issued_at + 60_000,
      }
      expect(CredentialProofChallenge.parse(longest)).toEqual(longest)
      expect(
        CredentialProofChallenge.safeParse({
          ...longest,
          expires_at: issued_at + 1,
        }).success,
      ).toBe(true)
    }
    refused({ expires_at: challenge.issued_at + 60_001 })
    refused({ expires_at: challenge.issued_at })
    refused({ expires_at: challenge.issued_at - 1 })
  })

  test('refuses times that are not non-negative safe integers', () => {
    refused({ issued_at: -1, expires_at: 1000 })
    refused({ issued_at: 999_999.5 })
    refused({ expires_at: 1_030_000.5 })
    refused({
      issued_at: Number.MAX_SAFE_INTEGER,
      expires_at: Number.MAX_SAFE_INTEGER + 1,
    })
    refused({ issued_at: String(challenge.issued_at) })
  })
})

describe('credential proof signature binding', () => {
  test('verifies independently of member order', () => {
    expect(
      verifies(Object.fromEntries(Object.entries(challenge).reverse())),
    ).toBe(true)
  })

  test.each<[string, Partial<CredentialProofChallenge>]>([
    ['another public key', { public_key_spki: foreign.spki }],
    ['another fingerprint', { fingerprint: 'SHA256:' + digest(9) }],
    ['another thumbprint', { thumbprint: digest(9) }],
    ['an earlier issue time', { issued_at: challenge.issued_at - 1 }],
    ['a later issue time', { issued_at: challenge.issued_at + 1 }],
    ['an extended expiry', { expires_at: challenge.expires_at + 1 }],
    ['a shortened expiry', { expires_at: challenge.expires_at - 1 }],
  ])('does not carry over to %s', (_, patch) => {
    const altered = { ...challenge, ...patch }
    // Still a well-formed challenge: only the signature can reject it.
    expect(CredentialProofChallenge.safeParse(altered).success).toBe(true)
    expect(verifies(altered)).toBe(false)
  })

  test('does not verify under another identity key', () => {
    expect(verifies(challenge)).toBe(true)
    expect(verifies(challenge, foreign.publicKey)).toBe(false)
  })

  test('cannot be upgraded to, or downgraded from, a telemetry operation proof', () => {
    const telemetry = TelemetryProofChallenge.parse({
      ...challenge,
      v: 2,
      purpose: 'telemetry-ingestion',
      method: 'POST',
      path: '/api/connector/telemetry',
      body_sha256: digest(5),
      body_bytes: 1,
    })
    refused(telemetry)
    expect(() => telemetryProofPayload(challenge)).toThrow()

    // A generic telemetry-purpose proof must not authorise a request body.
    const generic = credentialProofPayload({
      ...challenge,
      purpose: 'telemetry-ingestion',
    })
    expect(
      verify(
        null,
        telemetryProofPayload(telemetry),
        own.publicKey,
        signed(generic, own.privateKey),
      ),
    ).toBe(false)
    expect(
      verify(
        null,
        generic,
        own.publicKey,
        signed(telemetryProofPayload(telemetry), own.privateKey),
      ),
    ).toBe(false)
  })
})

describe('credential proof request and completion', () => {
  test('accepts the exact request and completion it was built from', () => {
    const { challenge: _, signature: __, ...request } = completion
    expect(CredentialProofRequest.parse(request)).toEqual(request)
    expect(CredentialProofCompletion.parse(completion)).toEqual(completion)
    // A completion is never silently reduced to a new challenge request.
    expect(CredentialProofRequest.safeParse(completion).success).toBe(false)
    expect(CredentialProofCompletion.safeParse(request).success).toBe(false)
  })

  test('refuses aliased or missing identities in the request and challenge', () => {
    for (const field of ['agentId', 'farmId', 'connectionId'] as const)
      for (const value of [completion[field].toUpperCase(), '', undefined])
        expect(
          CredentialProofCompletion.safeParse({
            ...completion,
            [field]: value,
          }).success,
        ).toBe(false)
    for (const field of [
      'agent_id',
      'farm_id',
      'jti',
      'connection_id',
    ] as const) {
      refused({ [field]: challenge[field].toUpperCase() })
      refused({ [field]: undefined })
    }
  })

  test('bounds the token and refuses undeclared authority', () => {
    for (const [token, success] of [
      ['t', true],
      ['t'.repeat(8192), true],
      ['', false],
      ['t'.repeat(8193), false],
    ] as const)
      expect(
        CredentialProofCompletion.safeParse({ ...completion, token }).success,
      ).toBe(success)
    expect(
      CredentialProofCompletion.safeParse({ ...completion, scope: 'command' })
        .success,
    ).toBe(false)
  })

  test('accepts only a canonical 64-byte signature encoding', () => {
    const canonical = completion.signature
    // Same decoded bytes, different text: the unused low bits are set.
    const alias =
      canonical.slice(0, -1) +
      String.fromCharCode(canonical.charCodeAt(canonical.length - 1) + 1)
    expect(Buffer.from(alias, 'base64url')).toEqual(signature)
    for (const value of [
      alias,
      canonical + '==',
      signature.toString('base64'),
      canonical.slice(0, -1),
      canonical + 'A',
    ])
      expect(
        CredentialProofCompletion.safeParse({
          ...completion,
          signature: value,
        }).success,
      ).toBe(false)
  })
})
