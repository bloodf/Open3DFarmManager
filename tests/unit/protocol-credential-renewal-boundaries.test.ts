/**
 * Pure protocol boundary: what a renewal signature binds, and which malformed
 * requests never become parsed values or signable bytes. Synthetic identities
 * and in-process throwaway keys only; no credential is issued or changed.
 */
import { generateKeyPairSync, sign, verify } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import {
  RenewalChallenge,
  RenewalCompletion,
  RenewalIntent,
  RenewalRequest,
  renewalIntentPayload,
  renewalProofPayload,
} from '../../packages/farm-protocol/src/credential-renewal.ts'

const ROOT = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
const PREVIOUS = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'
const CHILD = 'cccccccc-3333-4333-8333-cccccccccccc'
const AGENT = 'dddddddd-4444-4444-8444-dddddddddddd'
const FARM = 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee'
const OTHER = 'ffffffff-6666-4666-8666-ffffffffffff'
const DIGEST = 'A'.repeat(43)
const OTHER_DIGEST = 'B'.repeat(42) + 'A'
const SIGNATURE = 'A'.repeat(86)

const keys = generateKeyPairSync('ed25519')
const spki = (key = keys.publicKey) =>
  key.export({ type: 'spki', format: 'der' }).toString('base64url')

const root = { kind: 'root', rootJti: ROOT, jti: ROOT, agentId: AGENT } as const
const successor = {
  kind: 'successor',
  rootJti: ROOT,
  jti: PREVIOUS,
  agentId: AGENT,
} as const
const intent = {
  v: 1,
  identity: successor,
  farmId: FARM,
  origin: 'https://farm.example',
  audience: 'renewal-proof',
} as const
const reservation = {
  childJti: CHILD,
  ordinal: 2,
  kid: 'fixture',
  issuer: 'https://issuer.example',
  audience: 'connector',
  issuedAt: 1000,
  expiresAt: 1300,
  tokenHash: DIGEST,
  codec: 1,
} as const
const challenge = {
  v: 1,
  mode: 'issue',
  identity: successor,
  farmId: FARM,
  origin: intent.origin,
  audience: intent.audience,
  publicKeySpki: spki(),
  fingerprint: 'SHA256:' + DIGEST,
  thumbprint: DIGEST,
  reservation,
  nonce: DIGEST,
  attempt: 1,
  issuedAt: 1_000_000,
  expiresAt: 1_030_000,
} as const

const issue = {
  mode: 'issue',
  identity: successor,
  farmId: FARM,
  token: 'synthetic-token',
} as const
const readback = {
  mode: 'readback',
  intent,
  identitySignature: SIGNATURE,
} as const
const completion = { request: issue, challenge, signature: SIGNATURE }

const changedPredecessors = {
  'another agent': { ...successor, agentId: OTHER },
  'another root': { ...successor, rootJti: OTHER },
  'another predecessor': { ...successor, jti: OTHER },
  'the root predecessor': root,
}
const changedContext = {
  farm: { farmId: OTHER },
  origin: { origin: 'https://other.example' },
  audience: { audience: 'other-audience' },
}

/** Object keys reversed at every depth. */
function reordered(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, item]) => [key, reordered(item)]),
  )
}

describe('what a renewal signature binds', () => {
  test('a readback intent signature covers the predecessor and its context', () => {
    const signature = sign(null, renewalIntentPayload(intent), keys.privateKey)
    const accepts = (value: unknown) =>
      verify(null, renewalIntentPayload(value), keys.publicKey, signature)
    expect(accepts(intent)).toBe(true)
    for (const [name, identity] of Object.entries(changedPredecessors))
      expect(accepts({ ...intent, identity }), name).toBe(false)
    for (const [name, patch] of Object.entries(changedContext))
      expect(accepts({ ...intent, ...patch }), name).toBe(false)
  })

  test('a proof signature covers the old identity, the new one and the key', () => {
    const signature = sign(
      null,
      renewalProofPayload(challenge),
      keys.privateKey,
    )
    const accepts = (value: unknown) =>
      verify(null, renewalProofPayload(value), keys.publicKey, signature)
    expect(accepts(challenge)).toBe(true)
    for (const [name, identity] of Object.entries(changedPredecessors))
      expect(accepts({ ...challenge, identity }), name).toBe(false)
    for (const [name, patch] of Object.entries({
      ...changedContext,
      key: {
        publicKeySpki: spki(generateKeyPairSync('ed25519').publicKey),
      },
      fingerprint: { fingerprint: 'SHA256:' + OTHER_DIGEST },
      thumbprint: { thumbprint: OTHER_DIGEST },
      nonce: { nonce: OTHER_DIGEST },
      attempt: { attempt: 2 },
      'challenge expiry': { expiresAt: challenge.expiresAt - 1 },
    }))
      expect(accepts({ ...challenge, ...patch }), name).toBe(false)
    for (const [name, patch] of Object.entries({
      childJti: { childJti: OTHER },
      ordinal: { ordinal: 3 },
      kid: { kid: 'other-kid' },
      issuer: { issuer: 'https://other.example' },
      audience: { audience: 'other-audience' },
      issuedAt: { issuedAt: 1001 },
      expiresAt: { expiresAt: 1299 },
      tokenHash: { tokenHash: OTHER_DIGEST },
    }))
      expect(
        accepts({ ...challenge, reservation: { ...reservation, ...patch } }),
        'reservation ' + name,
      ).toBe(false)
  })

  test('property order does not change the signed bytes', () => {
    expect(renewalIntentPayload(reordered(intent))).toEqual(
      renewalIntentPayload(intent),
    )
    expect(renewalProofPayload(reordered(challenge))).toEqual(
      renewalProofPayload(challenge),
    )
  })
})

describe('malformed renewal input', () => {
  test('a well-formed successor predecessor is accepted in every envelope', () => {
    expect(RenewalRequest.parse(issue)).toEqual(issue)
    expect(RenewalRequest.parse(readback)).toEqual(readback)
    expect(RenewalChallenge.parse(challenge)).toEqual(challenge)
    expect(RenewalCompletion.parse(completion)).toEqual(completion)
  })

  test.each([
    ['a successor naming the root as itself', { ...successor, jti: ROOT }],
    ['a root naming another predecessor', { ...root, jti: PREVIOUS }],
    ['an unknown kind', { ...successor, kind: 'child' }],
    ['no kind', { rootJti: ROOT, jti: PREVIOUS, agentId: AGENT }],
    ['no agent', { kind: 'successor', rootJti: ROOT, jti: PREVIOUS }],
    ['an uppercase id', { ...successor, agentId: AGENT.toUpperCase() }],
    ['an extra new identity', { ...successor, childJti: CHILD }],
  ])('%s is refused wherever the identity travels', (_, identity) => {
    const badIntent = { ...intent, identity }
    const badChallenge = { ...challenge, identity }
    for (const [schema, value] of [
      [RenewalRequest, { ...issue, identity }],
      [RenewalRequest, { ...readback, intent: badIntent }],
      [RenewalIntent, badIntent],
      [RenewalChallenge, badChallenge],
      [RenewalCompletion, { ...completion, request: { ...issue, identity } }],
      [RenewalCompletion, { ...completion, challenge: badChallenge }],
    ] as const)
      expect(schema.safeParse(value).success).toBe(false)
    expect(() => renewalIntentPayload(badIntent)).toThrow()
    expect(() => renewalProofPayload(badChallenge)).toThrow()
  })

  test('issue and readback credentials cannot be mixed or omitted', () => {
    for (const value of [
      { ...issue, intent, identitySignature: SIGNATURE },
      { ...issue, identitySignature: SIGNATURE },
      { ...issue, token: undefined },
      { ...issue, token: '' },
      { ...issue, farmId: undefined },
      { ...readback, identity: root },
      { ...readback, farmId: OTHER },
      { ...readback, intent: undefined },
      { ...readback, identitySignature: undefined },
    ])
      expect(RenewalRequest.safeParse(value).success).toBe(false)
  })

  test('a readback signature must be one canonical Ed25519 encoding', () => {
    for (const identitySignature of [
      '',
      SIGNATURE.slice(1),
      SIGNATURE + 'A',
      SIGNATURE + '==',
      // Nonzero unused bits in the final character.
      SIGNATURE.slice(1) + 'B',
      '+' + SIGNATURE.slice(1),
    ])
      expect(
        RenewalRequest.safeParse({ ...readback, identitySignature }).success,
        identitySignature,
      ).toBe(false)
  })

  test('an untrusted or non-canonical origin yields no signable intent', () => {
    for (const origin of [
      'http://farm.example',
      'https://farm.example/',
      'https://farm.example/renew',
      'https://user@farm.example',
      'https://FARM.example',
    ])
      expect(
        () => renewalIntentPayload({ ...intent, origin }),
        origin,
      ).toThrow()
  })

  test('partial or widened input yields no signable bytes', () => {
    for (const value of [
      { ...intent, token: 'synthetic-token' },
      { ...intent, farmId: undefined },
      challenge,
    ])
      expect(() => renewalIntentPayload(value)).toThrow()
    for (const value of [
      { ...challenge, scopes: ['printer:control'] },
      { ...challenge, reservation: undefined },
      { ...challenge, reservation: { ...reservation, childJti: undefined } },
      { ...challenge, reservation: { ...reservation, scopes: [] } },
      intent,
    ])
      expect(() => renewalProofPayload(value)).toThrow()
  })
})
