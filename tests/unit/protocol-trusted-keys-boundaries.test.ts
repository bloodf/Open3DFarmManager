import { beforeAll, describe, expect, it } from 'vitest'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import {
  decodeTrustedKeySetFrame,
  encodeTrustedKeySetFrame,
  signTrustedKeySet,
  verifyTrustedKeySet,
  type TrustedBrowserKey,
  type TrustedIssuerKey,
} from '../../packages/farm-protocol/src/trusted-keys.ts'

const ISSUER = 'open3dfarm:trusted-key-issuer'
const OTHER_ISSUER = 'open3dfarm:other-issuer'

async function issuerKey(kid: string, issuer = ISSUER) {
  const pair = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const entry: TrustedIssuerKey = {
    issuer,
    kid,
    public_key_spki: base64url(
      new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey)),
    ),
  }
  return { pair, entry }
}

async function browserKey(
  keyId: string,
  accountId: string,
): Promise<TrustedBrowserKey> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    pair.publicKey,
  )
  const key = await validateBrowserDevicePublicKey({ kty, crv, x, y })
  return {
    key_id: keyId,
    account_id: accountId,
    thumbprint: key.thumbprint,
    public_key: key.publicKey,
  }
}

type IssuerFixture = Awaited<ReturnType<typeof issuerKey>>
let signer: IssuerFixture
let next: IssuerFixture
let first: TrustedBrowserKey
let second: TrustedBrowserKey

beforeAll(async () => {
  signer = await issuerKey('issuer-1')
  next = await issuerKey('issuer-2', OTHER_ISSUER)
  first = await browserKey('11111111-1111-4111-8111-111111111111', 'account_a')
  second = await browserKey('33333333-3333-4333-8333-333333333333', 'account_b')
})

const claims = (overrides: Record<string, unknown> = {}) => ({
  v: 1,
  purpose: 'trusted-key-set',
  farm_id: '22222222-2222-4222-8222-222222222222',
  version: 1,
  issued_at: 1_800_000_000_000,
  issuer: signer.entry.issuer,
  kid: signer.entry.kid,
  issuer_keys: [signer.entry, next.entry],
  browser_keys: [first, second],
  ...overrides,
})

/**
 * Signs whatever it is given, bypassing every sender-side check. It stands for
 * a faulty publisher holding the genuine key, so a refusal below cannot come
 * from a bad signature.
 */
async function signRaw(value: object, key = signer.pair.privateKey) {
  const signature = await crypto.subtle.sign(
    { name: 'Ed25519' },
    key,
    new TextEncoder().encode(
      'Open3DFarmManager/trusted-key-set/v1\0' + canonicalize(value),
    ),
  )
  return { ...value, signature: base64url(new Uint8Array(signature)) }
}
const frameWire = (keySet: object) =>
  canonicalize({ v: 1, t: 'trusted-keys.set', key_set: keySet })
const without = (field: string) =>
  Object.fromEntries(
    Object.entries(claims()).filter(([name]) => name !== field),
  )

describe('trusted key set refusal boundaries', () => {
  it('accepts the unmodified control signed outside the sender checks', async () => {
    const signed = await signRaw(claims())
    expect(await verifyTrustedKeySet(signed, signer.pair.publicKey)).toBe(true)
    expect(decodeTrustedKeySetFrame(frameWire(signed)).key_set).toEqual(signed)
  })

  const invalid: [string, () => object][] = [
    ['no signer issuer', () => without('issuer')],
    ['no signer kid', () => without('kid')],
    ['no issuer keyring', () => without('issuer_keys')],
    ['an empty issuer keyring', () => claims({ issuer_keys: [] })],
    // Absence is not "no change": revocation needs an explicit list.
    ['no browser key list', () => without('browser_keys')],
    ['a listed kid under another issuer', () => claims({ kid: 'issuer-2' })],
    [
      'a listed issuer with another kid',
      () => claims({ issuer: OTHER_ISSUER }),
    ],
    [
      'its own signer removed from the keyring',
      () => claims({ issuer_keys: [next.entry] }),
    ],
    [
      'one kid claimed by two issuers',
      () =>
        claims({
          issuer_keys: [signer.entry, { ...next.entry, kid: 'issuer-1' }],
        }),
    ],
    [
      'issuer keys out of canonical order',
      () => claims({ issuer_keys: [next.entry, signer.entry] }),
    ],
    [
      'one key id granted twice with different contents',
      () =>
        claims({
          browser_keys: [first, { ...second, key_id: first.key_id }],
        }),
    ],
    [
      // Revoking one id must not leave the same device key granted by another.
      'one account device key under two key ids',
      () =>
        claims({
          browser_keys: [first, { ...first, key_id: second.key_id }],
        }),
    ],
  ]

  it.each(invalid)(
    'refuses a set with %s, even under a genuine signature',
    async (_name, build) => {
      const value = build()
      const signed = await signRaw(value)
      expect(await verifyTrustedKeySet(signed, signer.pair.publicKey)).toBe(
        false,
      )
      expect(() => decodeTrustedKeySetFrame(frameWire(signed))).toThrow()
      expect(() =>
        encodeTrustedKeySetFrame(JSON.parse(frameWire(signed))),
      ).toThrow()
      await expect(
        signTrustedKeySet(value, signer.pair.privateKey),
      ).rejects.toThrow()
    },
  )

  it('refuses a genuinely signed grant whose thumbprint names another key', async () => {
    const signed = await signRaw(
      claims({
        browser_keys: [{ ...first, thumbprint: second.thumbprint }],
      }),
    )
    expect(await verifyTrustedKeySet(signed, signer.pair.publicKey)).toBe(false)
  })

  it('scopes device key uniqueness to the account', async () => {
    const shared = { ...first, key_id: second.key_id, account_id: 'account_b' }
    const signed = await signTrustedKeySet(
      claims({ browser_keys: [first, shared] }),
      signer.pair.privateKey,
    )
    expect(await verifyTrustedKeySet(signed, signer.pair.publicKey)).toBe(true)
  })
})

describe('trusted key set signer pinning', () => {
  it('never falls back to the key embedded under the signer identity', async () => {
    const rogue = await issuerKey(signer.entry.kid)
    const signed = await signTrustedKeySet(
      claims({ issuer_keys: [rogue.entry] }),
      rogue.pair.privateKey,
    )
    expect(await verifyTrustedKeySet(signed, signer.pair.publicKey)).toBe(false)
    // The same bytes pass only when the caller itself pins that key.
    expect(await verifyTrustedKeySet(signed, rogue.pair.publicKey)).toBe(true)
  })

  it('refuses missing or malformed signatures and unusable pinned keys', async () => {
    const signed = await signRaw(claims())
    for (const signature of [undefined, '', 'A'.repeat(86), 'A'.repeat(85)])
      expect(
        await verifyTrustedKeySet(
          { ...signed, signature },
          signer.pair.publicKey,
        ),
      ).toBe(false)
    const ecdsa = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    )
    for (const key of [signer.pair.privateKey, ecdsa.publicKey])
      expect(await verifyTrustedKeySet(signed, key)).toBe(false)
  })
})

describe('trusted key set revocation', () => {
  it('cannot restore a revoked browser key under either signature', async () => {
    const before = await signTrustedKeySet(claims(), signer.pair.privateKey)
    const after = await signTrustedKeySet(
      claims({ version: 2, browser_keys: [second] }),
      signer.pair.privateKey,
    )
    for (const forged of [
      { ...after, browser_keys: [first, second] },
      { ...after, signature: before.signature },
      { ...before, version: after.version },
    ])
      expect(await verifyTrustedKeySet(forged, signer.pair.publicKey)).toBe(
        false,
      )
    expect(await verifyTrustedKeySet(after, signer.pair.publicKey)).toBe(true)
  })

  it('carries revocation of every browser key as an explicit empty list', async () => {
    const signed = await signTrustedKeySet(
      claims({ version: 3, browser_keys: [] }),
      signer.pair.privateKey,
    )
    const wire = encodeTrustedKeySetFrame({
      v: 1,
      t: 'trusted-keys.set',
      key_set: signed,
    })
    const received = decodeTrustedKeySetFrame(wire).key_set
    expect(received.browser_keys).toEqual([])
    expect(await verifyTrustedKeySet(received, signer.pair.publicKey)).toBe(
      true,
    )
  })
})
