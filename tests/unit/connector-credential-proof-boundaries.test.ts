import {
  createHash,
  createPublicKey,
  createSecretKey,
  generateKeyPairSync,
  randomBytes,
  verify,
  type KeyObject,
} from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { signCredentialProof } from '../../packages/connector/src/identity/credential-proof.ts'
import { credentialProofPayload } from '../../packages/farm-protocol/src/credential-proof.ts'
import { CONFIGURATION_HARD_MAXIMUMS } from '../../packages/farm-protocol/src/configuration-common.ts'

// Synthetic in-memory keys and identifiers only. No enrollment, storage,
// transport or printer is involved; these tests cover the pure signer boundary.
const uuid = (suffix: string) =>
  `abcdef00-0000-4000-8000-${suffix.padStart(12, '0')}`
const TOKEN = 'synthetic-credential-proof-token'
const UNTRUSTED = 'Credential proof is not current or trusted'
const BAD_INPUT = 'Invalid credential proof input'
const BAD_SKEW = 'Invalid credential proof not-before skew'
const ISSUED = 10_000
const EXPIRES = 40_000

function spkiOf(key: KeyObject) {
  return createPublicKey(key).export({ format: 'der', type: 'spki' })
}

function fixture() {
  const { privateKey } = generateKeyPairSync('ed25519')
  const der = spkiOf(privateKey)
  const challenge = {
    v: 1,
    agent_id: uuid('1'),
    farm_id: uuid('2'),
    jti: uuid('3'),
    connection_id: uuid('4'),
    public_key_spki: der.toString('base64url'),
    fingerprint:
      'SHA256:' + createHash('sha256').update(der).digest('base64url'),
    thumbprint: randomBytes(32).toString('base64url'),
    token_hash: createHash('sha256').update(TOKEN).digest('base64url'),
    origin: 'https://farm.example',
    audience: 'open3dfarmmanager:connector',
    purpose: 'signalling' as const,
    generation: 1,
    nonce: randomBytes(32).toString('base64url'),
    issued_at: ISSUED,
    expires_at: EXPIRES,
  }
  const input = {
    challenge: challenge as unknown,
    privateKey,
    token: TOKEN,
    expectedOrigin: challenge.origin,
    expectedAudience: challenge.audience,
    expectedPurpose: challenge.purpose as 'signalling' | 'telemetry-ingestion',
    expectedConnectionId: challenge.connection_id,
    now: ISSUED,
  }
  return { privateKey, der, challenge, input }
}

function verifies(der: Buffer, challenge: unknown, signature: string): boolean {
  return verify(
    null,
    credentialProofPayload(challenge),
    createPublicKey({ key: der, format: 'der', type: 'spki' }),
    Buffer.from(signature, 'base64url'),
  )
}

describe('credential proof time binding', () => {
  it('accepts the exact issued_at and the last millisecond before expiry', () => {
    const { der, challenge, input } = fixture()
    for (const now of [ISSUED, EXPIRES - 1]) {
      const signature = signCredentialProof({ ...input, now })
      expect(verifies(der, challenge, signature)).toBe(true)
    }
  })

  it('refuses expiry instant, after expiry and before issuance without skew', () => {
    const { input } = fixture()
    for (const now of [EXPIRES, EXPIRES + 1, ISSUED - 1, 0])
      expect(() => signCredentialProof({ ...input, now })).toThrow(UNTRUSTED)
  })

  it('applies not-before skew only to issuance and never extends expiry', () => {
    const { input } = fixture()
    const skew = CONFIGURATION_HARD_MAXIMUMS.skewMs
    expect(() =>
      signCredentialProof({
        ...input,
        now: ISSUED - skew,
        notBeforeSkewMs: skew,
      }),
    ).not.toThrow()
    expect(() =>
      signCredentialProof({
        ...input,
        now: ISSUED - skew - 1,
        notBeforeSkewMs: skew,
      }),
    ).toThrow(UNTRUSTED)
    expect(() =>
      signCredentialProof({ ...input, now: EXPIRES, notBeforeSkewMs: skew }),
    ).toThrow(UNTRUSTED)
  })

  it.each([
    -1,
    CONFIGURATION_HARD_MAXIMUMS.skewMs + 1,
    0.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ])('refuses malformed not-before skew %s before signing', (skew) => {
    const { input } = fixture()
    expect(() =>
      signCredentialProof({ ...input, notBeforeSkewMs: skew }),
    ).toThrow(BAD_SKEW)
  })

  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    ISSUED + 0.5,
    Number.MAX_SAFE_INTEGER + 1,
  ])('refuses non-safe-integer clock value %s', (now) => {
    const { input } = fixture()
    expect(() => signCredentialProof({ ...input, now })).toThrow(UNTRUSTED)
  })
})

describe('credential proof identity and nonce binding', () => {
  it('binds the signature to the exact nonce, jti, identity and generation', () => {
    const { der, challenge, input } = fixture()
    const signature = signCredentialProof(input)
    expect(signature).toMatch(/^[A-Za-z0-9_-]{85}[AQgw]$/)
    expect(verifies(der, challenge, signature)).toBe(true)
    for (const patch of [
      { nonce: randomBytes(32).toString('base64url') },
      { jti: uuid('9') },
      { agent_id: uuid('8') },
      { farm_id: uuid('7') },
      { thumbprint: randomBytes(32).toString('base64url') },
      { generation: 2 },
      { issued_at: ISSUED + 1 },
      { expires_at: EXPIRES - 1 },
    ])
      expect(verifies(der, { ...challenge, ...patch }, signature)).toBe(false)
  })

  it('produces distinct signatures for distinct nonces on the same key', () => {
    const { challenge, input } = fixture()
    const first = signCredentialProof(input)
    const second = signCredentialProof({
      ...input,
      challenge: { ...challenge, nonce: randomBytes(32).toString('base64url') },
    })
    expect(second).not.toBe(first)
  })

  it('refuses a challenge naming another key or a mismatched fingerprint', () => {
    const { challenge, input } = fixture()
    const otherDer = spkiOf(generateKeyPairSync('ed25519').privateKey)
    const otherSpki = otherDer.toString('base64url')
    const otherFingerprint =
      'SHA256:' + createHash('sha256').update(otherDer).digest('base64url')
    for (const patch of [
      { public_key_spki: otherSpki },
      { fingerprint: otherFingerprint },
      { public_key_spki: otherSpki, fingerprint: otherFingerprint },
    ])
      expect(() =>
        signCredentialProof({
          ...input,
          challenge: { ...challenge, ...patch },
        }),
      ).toThrow(UNTRUSTED)
  })

  it('refuses expectation mismatches including case and trailing variants', () => {
    const { input } = fixture()
    for (const patch of [
      { expectedAudience: 'OPEN3DFARMMANAGER:connector' },
      { expectedAudience: 'open3dfarmmanager:connector ' },
      { expectedConnectionId: uuid('5') },
      { expectedConnectionId: uuid('4').toUpperCase() },
      { expectedOrigin: 'https://farm.example:8443' },
      { expectedPurpose: 'telemetry-ingestion' as const },
      { token: TOKEN + ' ' },
    ])
      expect(() => signCredentialProof({ ...input, ...patch })).toThrow(
        UNTRUSTED,
      )
  })

  it('refuses malformed expected origin and purpose instead of comparing them', () => {
    const { input } = fixture()
    for (const expectedOrigin of [
      'https://farm.example/',
      'http://farm.example',
      'not a url',
    ])
      expect(() => signCredentialProof({ ...input, expectedOrigin })).toThrow()
    expect(() =>
      signCredentialProof({
        ...input,
        expectedPurpose: 'command' as unknown as 'signalling',
      }),
    ).toThrow()
  })
})

describe('credential proof malformed values', () => {
  it.each([
    ['null', null],
    ['string', 'challenge'],
    ['extra field', { extra: true }],
    ['uppercase jti', { jti: uuid('3').toUpperCase() }],
    ['short nonce', { nonce: 'A'.repeat(42) }],
    ['non-canonical nonce tail', { nonce: 'A'.repeat(42) + 'B' }],
    ['version 2', { v: 2 }],
    ['ttl above sixty seconds', { expires_at: ISSUED + 60_001 }],
    ['zero ttl', { expires_at: ISSUED }],
    ['negative issued_at', { issued_at: -1 }],
    ['fractional generation', { generation: 1.5 }],
  ])('refuses malformed challenge: %s', (_label, value) => {
    const { challenge, input } = fixture()
    const malformed =
      value !== null && typeof value === 'object'
        ? { ...challenge, ...value }
        : value
    expect(() =>
      signCredentialProof({ ...input, challenge: malformed }),
    ).toThrow()
  })

  it('accepts the maximum token length and refuses empty, oversized or non-string tokens', () => {
    const { challenge, input } = fixture()
    const longest = 'x'.repeat(8192)
    expect(() =>
      signCredentialProof({
        ...input,
        token: longest,
        challenge: {
          ...challenge,
          token_hash: createHash('sha256').update(longest).digest('base64url'),
        },
      }),
    ).not.toThrow()
    for (const token of ['', 'x'.repeat(8193), 42, null, undefined])
      expect(() =>
        signCredentialProof({ ...input, token: token as string }),
      ).toThrow(BAD_INPUT)
  })

  it('refuses keys that are public, secret or not Ed25519', () => {
    const { input } = fixture()
    const keys = [
      createPublicKey(input.privateKey),
      createSecretKey(randomBytes(32)),
      generateKeyPairSync('ed448').privateKey,
      generateKeyPairSync('x25519').privateKey,
    ]
    for (const privateKey of keys)
      expect(() => signCredentialProof({ ...input, privateKey })).toThrow(
        BAD_INPUT,
      )
  })

  it('never echoes the bearer token in refusal messages', () => {
    const { input } = fixture()
    const secret = 'synthetic-secret-' + randomBytes(8).toString('hex')
    for (const patch of [
      { token: secret },
      { token: secret, now: EXPIRES },
      { token: secret, notBeforeSkewMs: -1 },
    ]) {
      let message = ''
      try {
        signCredentialProof({ ...input, ...patch })
      } catch (error) {
        message = String((error as Error).message)
      }
      expect(message).not.toBe('')
      expect(message).not.toContain(secret)
    }
  })

  it('signs the parsed snapshot and leaves the caller challenge untouched', () => {
    const { der, challenge, input } = fixture()
    const before = JSON.stringify(challenge)
    const signature = signCredentialProof(input)
    expect(JSON.stringify(challenge)).toBe(before)
    expect(verifies(der, JSON.parse(before), signature)).toBe(true)
  })
})
