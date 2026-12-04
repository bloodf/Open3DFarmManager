/**
 * Boundaries of the Connector library proof statement: its own lifetime
 * window, one accepted spelling per value, and which claims a signature covers.
 * Server clock, credential and replay checks live with the download tests.
 * Keys are synthetic and generated in process.
 */
import { generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import {
  CONNECTOR_LIBRARY_PROOF_TTL_MS,
  CONNECTOR_LIBRARY_SIGNATURE,
  ConnectorLibraryProof,
  connectorLibraryProofPayload,
} from '../../packages/farm-protocol/src/connector-library-proof.ts'

const ISSUED = 1_800_000_000_000

/** 32 bytes as canonical unpadded base64url. */
const bytes32 = (fill: number) => Buffer.alloc(32, fill).toString('base64url')

const claims: ConnectorLibraryProof = {
  v: 1,
  purpose: 'connector-library',
  agent_id: 'aaaaaaaa-1111-4111-8111-111111111111',
  farm_id: 'bbbbbbbb-2222-4222-8222-222222222222',
  token_hash: bytes32(1),
  nonce: bytes32(2),
  issued_at: ISSUED,
  expires_at: ISSUED + 30_000,
}

const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/** Another spelling of the same bytes: only an unused trailing bit differs. */
function alias(canonical: string): string {
  const last = ALPHABET.indexOf(canonical.at(-1)!)
  const other = canonical.slice(0, -1) + ALPHABET[last + 1]
  expect(Buffer.from(other, 'base64url')).toEqual(
    Buffer.from(canonical, 'base64url'),
  )
  return other
}

function expectRefused(input: Record<string, unknown>) {
  expect(ConnectorLibraryProof.safeParse(input).success).toBe(false)
  expect(() => connectorLibraryProofPayload(input)).toThrow()
}

describe('Connector library proof lifetime', () => {
  test.each([1, CONNECTOR_LIBRARY_PROOF_TTL_MS])(
    'a proof living %i ms can be signed',
    (lifetime) => {
      const proof = { ...claims, expires_at: ISSUED + lifetime }
      expect(ConnectorLibraryProof.parse(proof)).toEqual(proof)
    },
  )

  test.each([-1, 0, CONNECTOR_LIBRARY_PROOF_TTL_MS + 1])(
    'a proof living %i ms cannot be signed',
    (lifetime) => {
      expectRefused({ ...claims, expires_at: ISSUED + lifetime })
    },
  )
})

describe('Connector library proof spelling', () => {
  test.each(['token_hash', 'nonce'] as const)(
    '%s has one spelling for the same bytes',
    (field) => {
      expectRefused({ ...claims, [field]: alias(claims[field]) })
      expectRefused({ ...claims, [field]: `${claims[field]}=` })
      expectRefused({ ...claims, [field]: `${claims[field]}\n` })
    },
  )

  test.each(['agent_id', 'farm_id'] as const)(
    '%s is not accepted in another letter case',
    (field) => {
      expectRefused({ ...claims, [field]: claims[field].toUpperCase() })
    },
  )

  test('a signature has one spelling for the same bytes', () => {
    const { privateKey } = generateKeyPairSync('ed25519')
    const signature = sign(
      null,
      connectorLibraryProofPayload(claims),
      privateKey,
    ).toString('base64url')
    expect(CONNECTOR_LIBRARY_SIGNATURE.test(signature)).toBe(true)
    for (const other of [
      alias(signature),
      `${signature}==`,
      `${signature}\n`,
      signature.slice(1),
    ])
      expect(CONNECTOR_LIBRARY_SIGNATURE.test(other)).toBe(false)
  })

  test('an extra claim is refused instead of being left unsigned', () => {
    expectRefused({ ...claims, extra: 'unsigned' })
  })
})

describe('Connector library proof signature coverage', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const signature = sign(null, connectorLibraryProofPayload(claims), privateKey)
  const verifies = (input: unknown) =>
    verify(null, connectorLibraryProofPayload(input), publicKey, signature)

  test('the order claims arrive in does not change the signed bytes', () => {
    const reordered = Object.fromEntries(Object.entries(claims).reverse())
    expect(Object.keys(reordered)).not.toEqual(Object.keys(claims))
    expect(verifies(reordered)).toBe(true)
  })

  test.each<[string, Partial<ConnectorLibraryProof>]>([
    ['agent_id', { agent_id: randomUUID() }],
    ['farm_id', { farm_id: randomUUID() }],
    ['token_hash', { token_hash: bytes32(3) }],
    ['nonce', { nonce: bytes32(4) }],
    ['issued_at', { issued_at: ISSUED + 1 }],
    ['expires_at', { expires_at: ISSUED + 30_001 }],
  ])('changing %s alone invalidates the signature', (_field, change) => {
    const tampered = { ...claims, ...change }
    expect(ConnectorLibraryProof.safeParse(tampered).success).toBe(true)
    expect(verifies(tampered)).toBe(false)
  })

  test('a signature over the bare claims is not a library proof', () => {
    const payload = Buffer.from(connectorLibraryProofPayload(claims))
    const bare = payload.subarray(payload.indexOf(0) + 1)
    expect(JSON.parse(bare.toString())).toEqual(claims)
    expect(verify(null, payload, publicKey, sign(null, bare, privateKey))).toBe(
      false,
    )
  })
})
