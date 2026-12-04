import { describe, expect, it } from 'vitest'
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  createSecretKey,
  generateKeyPairSync,
  verify,
  type KeyObject,
} from 'node:crypto'
import { signLibraryProof } from '../../packages/connector/src/identity/library-proof.ts'
import { ConnectorIdentity } from '../../packages/connector/src/identity/store.ts'
import {
  CONNECTOR_LIBRARY_PROOF_HEADER,
  CONNECTOR_LIBRARY_PROOF_TTL_MS,
  CONNECTOR_LIBRARY_SIGNATURE,
  CONNECTOR_LIBRARY_SIGNATURE_HEADER,
  ConnectorLibraryProof,
} from '../../packages/farm-protocol/src/connector-library-proof.ts'

// #576 / #580: what one library proof binds, and which inputs never get signed.

/** Synthetic Ed25519 key from a fixed seed; it is not a credential anywhere. */
function syntheticKey(fill: number): KeyObject {
  return createPrivateKey({
    key: Buffer.concat([
      Buffer.from('302e020100300506032b657004220420', 'hex'),
      Buffer.alloc(32, fill),
    ]),
    format: 'der',
    type: 'pkcs8',
  })
}

const privateKey = syntheticKey(1)
const publicKey = createPublicKey(privateKey)
const otherPublicKey = createPublicKey(syntheticKey(2))

const base = {
  privateKey,
  token: 'synthetic-token',
  agentId: '11111111-1111-4111-8111-aaaaaaaaaaaa',
  farmId: '22222222-2222-4222-8222-bbbbbbbbbbbb',
  now: 1_700_000_000_000,
}

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('base64url')

/** Rebuilt here, so a change to the signed bytes cannot pass unnoticed. */
function signedBytes(claims: Record<string, unknown>) {
  const sorted = Object.keys(claims)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${JSON.stringify(claims[key])}`)
  return Buffer.from(
    `Open3DFarmManager/connector-library-proof/v1\0{${sorted.join(',')}}`,
  )
}

function decode(headers: Record<string, string>) {
  const encoded = headers[CONNECTOR_LIBRARY_PROOF_HEADER]!
  const signature = headers[CONNECTOR_LIBRARY_SIGNATURE_HEADER]!
  return {
    encoded,
    signature,
    claims: JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as Record<string, unknown>,
  }
}

function verifies(
  claims: Record<string, unknown>,
  signature: string,
  key = publicKey,
) {
  return verify(
    null,
    signedBytes(claims),
    key,
    Buffer.from(signature, 'base64url'),
  )
}

describe('signLibraryProof', () => {
  it('returns exactly the two headers, with the exact claim set', () => {
    const headers = signLibraryProof(base)

    expect(Object.keys(headers).sort()).toEqual([
      CONNECTOR_LIBRARY_PROOF_HEADER,
      CONNECTOR_LIBRARY_SIGNATURE_HEADER,
    ])
    const { claims } = decode(headers)
    expect(claims).toEqual({
      v: 1,
      purpose: 'connector-library',
      agent_id: base.agentId,
      farm_id: base.farmId,
      token_hash: sha256(base.token),
      nonce: expect.any(String),
      issued_at: base.now,
      expires_at: base.now + CONNECTOR_LIBRARY_PROOF_TTL_MS,
    })
    expect(ConnectorLibraryProof.parse(claims)).toEqual(claims)
  })

  it('encodes both headers within the limits the server enforces', () => {
    const { encoded, signature } = decode(
      signLibraryProof({
        ...base,
        token: 't'.repeat(8192),
        now: Number.MAX_SAFE_INTEGER - CONNECTOR_LIBRARY_PROOF_TTL_MS,
      }),
    )

    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(encoded.length).toBeLessThanOrEqual(1024)
    expect(Buffer.from(encoded, 'base64url').toString('base64url')).toBe(
      encoded,
    )
    expect(signature).toMatch(CONNECTOR_LIBRARY_SIGNATURE)
  })

  it('sends the token only as its hash', () => {
    const token = 'synthetic-secret-marker'
    const { encoded, claims, signature } = decode(
      signLibraryProof({ ...base, token }),
    )
    const raw = Buffer.from(encoded, 'base64url').toString('utf8')

    expect(raw).not.toContain(token)
    expect(signature).not.toContain(token)
    expect(claims.token_hash).toBe(sha256(token))
  })

  it('uses a fresh 32-byte nonce for every proof of the same input', () => {
    const proofs = Array.from({ length: 32 }, () =>
      decode(signLibraryProof(base)),
    )
    const nonces = proofs.map(({ claims }) => claims.nonce as string)

    expect(new Set(nonces).size).toBe(proofs.length)
    for (const nonce of nonces)
      expect(Buffer.from(nonce, 'base64url')).toHaveLength(32)
    expect(new Set(proofs.map(({ signature }) => signature)).size).toBe(
      proofs.length,
    )
  })

  it('signs the domain-separated canonical claims with the given key only', () => {
    const { claims, signature } = decode(signLibraryProof(base))

    expect(verifies(claims, signature)).toBe(true)
    expect(verifies(claims, signature, otherPublicKey)).toBe(false)
    // The bare JSON without the domain prefix is not what was signed.
    expect(
      verify(
        null,
        Buffer.from(JSON.stringify(claims)),
        publicKey,
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(false)
  })

  it.each([
    ['agent_id', '33333333-3333-4333-8333-cccccccccccc'],
    ['farm_id', '33333333-3333-4333-8333-cccccccccccc'],
    ['token_hash', sha256('another-token')],
    ['nonce', sha256('another-nonce')],
    ['issued_at', base.now + 1],
    ['expires_at', base.now + CONNECTOR_LIBRARY_PROOF_TTL_MS + 1],
    ['purpose', 'connector-telemetry'],
    ['v', 2],
  ])('covers %s with the signature', (claim, value) => {
    const { claims, signature } = decode(signLibraryProof(base))

    expect(claims[claim]).not.toBe(value)
    expect(verifies({ ...claims, [claim]: value }, signature)).toBe(false)
  })

  it.each([0, base.now, Number.MAX_SAFE_INTEGER - 60_000])(
    'expires exactly one lifetime after now=%s',
    (now) => {
      const { claims } = decode(signLibraryProof({ ...base, now }))

      expect(CONNECTOR_LIBRARY_PROOF_TTL_MS).toBe(60_000)
      expect(claims.issued_at).toBe(now)
      expect(claims.expires_at).toBe(now + 60_000)
    },
  )

  it.each([
    ['negative', -1],
    ['fractional', 1.5],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
    ['unsafe', Number.MAX_SAFE_INTEGER + 1],
    ['a string', '1700000000000'],
    ['missing', undefined],
    ['too late for a safe expiry', Number.MAX_SAFE_INTEGER - 59_999],
  ])('refuses a clock value that is %s', (_label, now) => {
    expect(() => signLibraryProof({ ...base, now: now as number })).toThrow()
  })

  it.each([1, 8192])('accepts a token of length %s', (length) => {
    const token = 't'.repeat(length)

    expect(decode(signLibraryProof({ ...base, token })).claims.token_hash).toBe(
      sha256(token),
    )
  })

  it.each([
    ['empty', ''],
    ['longer than 8192', 't'.repeat(8193)],
    ['missing', undefined],
    ['bytes', Buffer.from('synthetic-token')],
  ])('refuses a token that is %s', (_label, token) => {
    expect(() => signLibraryProof({ ...base, token: token as string })).toThrow(
      'Invalid library proof input',
    )
  })

  it.each(
    (['agentId', 'farmId'] as const).flatMap((field) =>
      [
        '',
        'not-a-uuid',
        base[field].toUpperCase(),
        ` ${base[field]}`,
        `${base[field]}\n`,
      ].map((value) => [field, value] as const),
    ),
  )('refuses a non-canonical %s (%j)', (field, value) => {
    expect(() => signLibraryProof({ ...base, [field]: value })).toThrow()
  })

  it.each([
    ['a public Ed25519 key', publicKey],
    ['a secret key', createSecretKey(Buffer.alloc(32, 3))],
    ['an X25519 private key', generateKeyPairSync('x25519').privateKey],
    ['an Ed448 private key', generateKeyPairSync('ed448').privateKey],
    [
      'an EC private key',
      generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey,
    ],
  ])('refuses %s', (_label, key) => {
    expect(() => signLibraryProof({ ...base, privateKey: key })).toThrow(
      'Invalid library proof input',
    )
  })
})

describe('ConnectorIdentity.signLibraryProof', () => {
  it('signs with the enrolled key even if a caller passes another one', () => {
    const identity = new ConnectorIdentity(privateKey)
    const input = {
      token: base.token,
      agentId: base.agentId,
      farmId: base.farmId,
      now: base.now,
      privateKey: syntheticKey(2),
    }
    const { claims, signature } = decode(identity.signLibraryProof(input))
    const enrolled = createPublicKey({
      key: Buffer.from(identity.publicKeySpki, 'base64url'),
      format: 'der',
      type: 'spki',
    })

    expect(verifies(claims, signature, enrolled)).toBe(true)
    expect(verifies(claims, signature, otherPublicKey)).toBe(false)
  })
})
