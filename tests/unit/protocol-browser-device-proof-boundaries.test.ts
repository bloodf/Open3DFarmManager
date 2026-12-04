// Boundary coverage for the browser device proof protocol (#576, #668).
// Pure in-process WebCrypto with synthetic, ephemeral keys only: no database,
// HTTP, listener, browser, simulator or hardware, and no device is registered.
import { describe, expect, test } from 'vitest'
import {
  BROWSER_DEVICE_PROOF_TTL_MS,
  BrowserDeviceCompletionRequest,
  BrowserDeviceDecisionRequest,
  BrowserDeviceIssueRequest,
  BrowserDeviceProofChallenge,
  BrowserDeviceRecord,
  BrowserDeviceSnapshotRequest,
  browserDeviceProofPayload,
  commandBrowserIdentity,
  signBrowserDeviceProof,
  validateBrowserDevicePublicKey,
  verifyBrowserDeviceProof,
} from '../../packages/farm-protocol/src/browser-device-proof.ts'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'

// Hex letters are deliberate so that uppercase variants differ from canonical.
const FARM = 'a1b2c3d4-1111-4111-8111-111111111111'
const KEY_ID = 'b1b2c3d4-2222-4222-8222-222222222222'
const SESSION = 'c1b2c3d4-3333-4333-8333-333333333333'
const CHALLENGE_ID = 'e1b2c3d4-5555-4555-8555-555555555555'
const DOMAIN = 'Open3DFarmManager/browser-device-proof/v1\0'

async function deviceKey() {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    pair.publicKey,
  )
  return { pair, ...(await validateBrowserDevicePublicKey({ kty, crv, x, y })) }
}

function challengeFor(
  thumbprint: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    v: 1,
    purpose: 'enroll',
    challenge_id: CHALLENGE_ID,
    farm_id: FARM,
    key_id: KEY_ID,
    account_id: 'owner_account',
    session_id: SESSION,
    thumbprint,
    origin: 'https://farm.example',
    audience: 'open3dfarmmanager:browser-device',
    nonce: 'A'.repeat(43),
    issued_at: 100,
    expires_at: 60100,
    ...overrides,
  }
}

/** Signs the domain-separated bytes directly, bypassing challenge parsing. */
async function rawSign(privateKey: CryptoKey, challenge: unknown) {
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(DOMAIN + canonicalize(challenge)),
  )
  return base64url(new Uint8Array(signature))
}

describe('device proof signing key', () => {
  test('only a nonextractable P-256 ECDSA private key may sign', async () => {
    const { pair, thumbprint } = await deviceKey()
    const challenge = challengeFor(thumbprint)
    const extractable = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    )
    const p384 = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-384' },
      false,
      ['sign', 'verify'],
    )
    const hmac = await crypto.subtle.generateKey(
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    for (const key of [
      extractable.privateKey,
      pair.publicKey,
      p384.privateKey,
      hmac,
    ])
      await expect(signBrowserDeviceProof(challenge, key)).rejects.toThrow(
        'Expected a nonextractable P-256 private key',
      )
    expect(await signBrowserDeviceProof(challenge, pair.privateKey)).toMatch(
      /^[A-Za-z0-9_-]{86}$/,
    )
  })

  test('signing refuses a malformed challenge before producing a signature', async () => {
    const { pair, thumbprint } = await deviceKey()
    for (const challenge of [
      challengeFor(thumbprint, { session_id: SESSION.toUpperCase() }),
      challengeFor(thumbprint, { account_id: '' }),
      challengeFor(thumbprint, { expires_at: 60101 }),
      challengeFor(thumbprint, { key_id: undefined }),
      null,
    ])
      await expect(
        signBrowserDeviceProof(challenge, pair.privateKey),
      ).rejects.toThrow()
  })
})

describe('device, session and challenge binding', () => {
  test('a cryptographically valid signature is refused when the challenge names another device thumbprint', async () => {
    const enrolled = await deviceKey()
    const attacker = await deviceKey()
    const challenge = challengeFor(enrolled.thumbprint)
    const signature = await signBrowserDeviceProof(
      challenge,
      attacker.pair.privateKey,
    )
    // The signature itself verifies under the attacker key...
    expect(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        attacker.pair.publicKey,
        new Uint8Array(Buffer.from(signature, 'base64url')),
        browserDeviceProofPayload(challenge),
      ),
    ).toBe(true)
    // ...but the proof binds the presented key to the challenge thumbprint.
    expect(
      await verifyBrowserDeviceProof(challenge, attacker.publicKey, signature),
    ).toBe(false)
    expect(
      await verifyBrowserDeviceProof(challenge, enrolled.publicKey, signature),
    ).toBe(false)
  })

  test('a proof for one session, challenge or key cannot be replayed onto another binding', async () => {
    const { pair, publicKey, thumbprint } = await deviceKey()
    const challenge = challengeFor(thumbprint)
    const signature = await signBrowserDeviceProof(challenge, pair.privateKey)
    expect(
      await verifyBrowserDeviceProof(challenge, publicKey, signature),
    ).toBe(true)
    // Swapping two identities that share a type must not verify either.
    for (const patch of [
      { session_id: CHALLENGE_ID, challenge_id: SESSION },
      { key_id: FARM, farm_id: KEY_ID },
      { session_id: KEY_ID, key_id: SESSION },
    ])
      expect(
        await verifyBrowserDeviceProof(
          { ...challenge, ...patch },
          publicKey,
          signature,
        ),
      ).toBe(false)
  })

  test('verification enforces challenge shape even over correctly signed non-canonical identities', async () => {
    const { pair, publicKey, thumbprint } = await deviceKey()
    for (const challenge of [
      challengeFor(thumbprint, { session_id: SESSION.toUpperCase() }),
      challengeFor(thumbprint, { challenge_id: CHALLENGE_ID.toUpperCase() }),
      challengeFor(thumbprint, { farm_id: `{${FARM}}` }),
      challengeFor(thumbprint, { key_id: KEY_ID.replaceAll('-', '') }),
      challengeFor(thumbprint, { account_id: 'owner account' }),
      challengeFor(thumbprint, { account_id: 'a'.repeat(129) }),
      challengeFor(thumbprint, {
        expires_at: 100 + BROWSER_DEVICE_PROOF_TTL_MS + 1,
      }),
      challengeFor(thumbprint, { issued_at: -1, expires_at: 1 }),
      challengeFor(thumbprint, { issued_at: 100.5 }),
      challengeFor(thumbprint, { v: 2 }),
      challengeFor(thumbprint, { purpose: 'approve' }),
      challengeFor(thumbprint, { origin: 'http://farm.example' }),
      challengeFor(thumbprint, { public_key: publicKey }),
    ]) {
      const signature = await rawSign(pair.privateKey, challenge)
      expect(
        await verifyBrowserDeviceProof(challenge, publicKey, signature),
      ).toBe(false)
    }
    // The raw signer is equivalent to the real signer on a valid challenge.
    const valid = challengeFor(thumbprint, {
      account_id: 'a'.repeat(128),
      expires_at: 100 + BROWSER_DEVICE_PROOF_TTL_MS,
    })
    expect(
      await verifyBrowserDeviceProof(
        valid,
        publicKey,
        await rawSign(pair.privateKey, valid),
      ),
    ).toBe(true)
  })

  test('malformed keys, signatures and challenges are refused without throwing', async () => {
    const { pair, publicKey, thumbprint } = await deviceKey()
    const challenge = challengeFor(thumbprint)
    const signature = await signBrowserDeviceProof(challenge, pair.privateKey)
    const bytes = Buffer.from(signature, 'base64url')
    const badSignatures: unknown[] = [
      '',
      signature.slice(0, -1),
      base64url(new Uint8Array(bytes.subarray(0, 63))),
      base64url(new Uint8Array(Buffer.concat([bytes, Buffer.from([0])]))),
      Buffer.from(bytes).toString('base64'),
      base64url(new Uint8Array(64)),
      null,
      64,
    ]
    for (const bad of badSignatures)
      expect(
        await verifyBrowserDeviceProof(challenge, publicKey, bad as string),
      ).toBe(false)
    for (const key of [
      null,
      { ...publicKey, alg: 'ES256' },
      { ...publicKey, ext: true },
      { ...publicKey, key_ops: ['verify'] },
      { ...publicKey, kid: 'device' },
      { ...publicKey, d: 'A'.repeat(43) },
      { ...publicKey, kty: 'OKP' },
    ])
      expect(await verifyBrowserDeviceProof(challenge, key, signature)).toBe(
        false,
      )
    for (const bad of [null, [], 'challenge', {}])
      expect(await verifyBrowserDeviceProof(bad, publicKey, signature)).toBe(
        false,
      )
  })

  test('the thumbprint is independent of JWK member order but not of key material', async () => {
    const a = await deviceKey()
    const b = await deviceKey()
    const reordered = Object.fromEntries(Object.entries(a.publicKey).reverse())
    expect((await validateBrowserDevicePublicKey(reordered)).thumbprint).toBe(
      a.thumbprint,
    )
    expect(a.thumbprint).not.toBe(b.thumbprint)
    for (const mixed of [
      { ...a.publicKey, x: b.publicKey.x },
      { ...a.publicKey, y: b.publicKey.y },
      { ...a.publicKey, x: a.publicKey.y, y: a.publicKey.x },
    ])
      await expect(validateBrowserDevicePublicKey(mixed)).rejects.toThrow()
  })
})

describe('malformed identity refusal at command and request boundaries', () => {
  test('command identity accepts only canonical lowercase uuid account and transport session', () => {
    for (const input of [
      { accountId: FARM.toUpperCase(), transportSessionId: SESSION },
      { accountId: FARM, transportSessionId: SESSION.toUpperCase() },
      { accountId: `{${FARM}}`, transportSessionId: SESSION },
      { accountId: FARM, transportSessionId: `urn:uuid:${SESSION}` },
      { accountId: FARM, transportSessionId: ` ${SESSION}` },
      { accountId: '', transportSessionId: SESSION },
      { accountId: FARM, transportSessionId: '' },
    ])
      expect(commandBrowserIdentity(input)).toEqual({
        ok: false,
        reason: 'incompatible-identity',
      })
    expect(
      commandBrowserIdentity({ accountId: FARM, transportSessionId: SESSION }),
    ).toEqual({ ok: true, user_id: FARM, session_id: SESSION })
  })

  test('issue requests refuse private or extended keys and foreign purposes', async () => {
    const { publicKey } = await deviceKey()
    const base = { farm_id: FARM, public_key: publicKey, purpose: 'recover' }
    expect(BrowserDeviceIssueRequest.safeParse(base).success).toBe(true)
    for (const patch of [
      { public_key: { ...publicKey, d: 'A'.repeat(43) } },
      { public_key: { ...publicKey, alg: 'ES256' } },
      { farm_id: FARM.toUpperCase() },
      { purpose: 'approve' },
      { account_id: 'owner_account' },
      { session_id: SESSION },
    ])
      expect(
        BrowserDeviceIssueRequest.safeParse({ ...base, ...patch }).success,
      ).toBe(false)
  })

  test('completion requests carry only a challenge id and a bounded signature', () => {
    const base = { challenge_id: CHALLENGE_ID, signature: 'A'.repeat(86) }
    expect(BrowserDeviceCompletionRequest.safeParse(base).success).toBe(true)
    expect(
      BrowserDeviceCompletionRequest.safeParse({
        ...base,
        signature: 'A'.repeat(128),
      }).success,
    ).toBe(true)
    for (const patch of [
      { signature: 'A'.repeat(129) },
      { signature: 86 },
      { challenge_id: CHALLENGE_ID.toUpperCase() },
      { session_id: SESSION },
      { thumbprint: 'A'.repeat(43) },
      { public_key: { kty: 'EC' } },
    ])
      expect(
        BrowserDeviceCompletionRequest.safeParse({ ...base, ...patch }).success,
      ).toBe(false)
  })

  test('decision and snapshot requests refuse malformed device and session identities', async () => {
    const { thumbprint } = await deviceKey()
    const decision = {
      farm_id: FARM,
      key_id: KEY_ID,
      expected_thumbprint: thumbprint,
    }
    expect(BrowserDeviceDecisionRequest.safeParse(decision).success).toBe(true)
    for (const patch of [
      { key_id: KEY_ID.toUpperCase() },
      { expected_thumbprint: thumbprint.slice(0, 42) },
      { expected_thumbprint: `${thumbprint}=` },
      { expected_thumbprint: 'A'.repeat(42) + 'B' },
      { status: 'approved' },
    ])
      expect(
        BrowserDeviceDecisionRequest.safeParse({ ...decision, ...patch })
          .success,
      ).toBe(false)
    const snapshot = {
      farm_id: FARM,
      key_id: KEY_ID,
      proof_session_id: SESSION,
    }
    expect(BrowserDeviceSnapshotRequest.safeParse(snapshot).success).toBe(true)
    for (const patch of [
      { proof_session_id: SESSION.toUpperCase() },
      { proof_session_id: 'session_legacy' },
      { proof_session_id: undefined },
      { farm_id: KEY_ID.replaceAll('-', '') },
    ])
      expect(
        BrowserDeviceSnapshotRequest.safeParse({ ...snapshot, ...patch })
          .success,
      ).toBe(false)
  })

  test('a device record never carries private key material or a non-canonical identity', async () => {
    const { publicKey, thumbprint } = await deviceKey()
    const record = {
      key_id: KEY_ID,
      farm_id: FARM,
      account_id: 'owner_account',
      public_key: publicKey,
      thumbprint,
      status: 'pending',
      proof_at: null,
    }
    expect(BrowserDeviceRecord.safeParse(record).success).toBe(true)
    for (const patch of [
      { public_key: { ...publicKey, d: 'A'.repeat(43) } },
      { key_id: KEY_ID.toUpperCase() },
      { status: 'trusted' },
      { proof_at: -1 },
      { account_id: 'owner@account' },
    ])
      expect(
        BrowserDeviceRecord.safeParse({ ...record, ...patch }).success,
      ).toBe(false)
  })
})
