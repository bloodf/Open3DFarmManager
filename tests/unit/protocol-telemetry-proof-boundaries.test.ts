import { generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import {
  TELEMETRY_OPERATION_PATH,
  TelemetryProofChallenge,
  TelemetryProofCompletion,
  telemetryProofPayload,
} from '../../packages/farm-protocol/src/telemetry-proof.ts'

// Synthetic in-process keys and identifiers only; nothing here is a credential.
function key() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const spki = publicKey
    .export({ format: 'der', type: 'spki' })
    .toString('base64url')
  return { publicKey, privateKey, spki }
}
const enrolled = key()
const other = key()
const digest = () => randomBytes(32).toString('base64url')
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const challenge = TelemetryProofChallenge.parse({
  v: 2,
  agent_id: id(1),
  farm_id: id(2),
  jti: id(3),
  connection_id: id(4),
  public_key_spki: enrolled.spki,
  fingerprint: 'SHA256:' + digest(),
  thumbprint: digest(),
  token_hash: digest(),
  origin: 'https://farm.example',
  audience: 'synthetic-audience',
  purpose: 'telemetry-ingestion',
  generation: 1,
  nonce: digest(),
  issued_at: 1000,
  expires_at: 31000,
  method: 'POST',
  path: TELEMETRY_OPERATION_PATH,
  body_sha256: digest(),
  body_bytes: 128,
})
const signature = sign(
  null,
  telemetryProofPayload(challenge),
  enrolled.privateKey,
)
const verifies = (input: unknown, bytes = signature, signer = enrolled) =>
  verify(null, telemetryProofPayload(input), signer.publicKey, bytes)

describe('telemetry proof signature binding', () => {
  // Each replacement is itself a valid challenge, so only the signed bytes can
  // tell it apart from the one the Connector signed.
  const replacements = {
    agent_id: id(5),
    farm_id: id(5),
    jti: id(5),
    connection_id: id(5),
    public_key_spki: other.spki,
    fingerprint: 'SHA256:' + digest(),
    thumbprint: digest(),
    token_hash: digest(),
    origin: 'https://other.example',
    audience: 'synthetic-other-audience',
    generation: 2,
    nonce: digest(),
    issued_at: 1001,
    expires_at: 30999,
    body_sha256: digest(),
    body_bytes: 129,
  }

  test('every variable challenge field has a tampering case', () => {
    const fixed = ['v', 'purpose', 'method', 'path']
    expect([...fixed, ...Object.keys(replacements)].sort()).toEqual(
      Object.keys(challenge).sort(),
    )
    expect(verifies(challenge)).toBe(true)
  })

  test.each(Object.entries(replacements))(
    'a changed %s does not verify',
    (field, value) => {
      expect(verifies({ ...challenge, [field]: value })).toBe(false)
    },
  )

  test('a changed signature byte or another key does not verify', () => {
    for (let index = 0; index < signature.length; index++) {
      const tampered = Buffer.from(signature)
      tampered.writeUInt8(tampered.readUInt8(index) ^ 1, index)
      expect(verifies(challenge, tampered)).toBe(false)
    }
    expect(verifies(challenge, signature, other)).toBe(false)
    const foreign = sign(
      null,
      telemetryProofPayload(challenge),
      other.privateKey,
    )
    expect(verifies(challenge, foreign)).toBe(false)
  })

  test('key order and a JSON round trip keep the signature valid', () => {
    const reordered = Object.fromEntries(Object.entries(challenge).reverse())
    expect(verifies(reordered)).toBe(true)
    expect(verifies(JSON.parse(JSON.stringify(reordered)))).toBe(true)
  })
})

describe('telemetry proof validity window', () => {
  // Spreading the credential challenge shape does not carry its refinement, so
  // the telemetry challenge has to enforce the window itself.
  test.each([1, 60000])('a %i ms window is signable', (length) => {
    const input = { ...challenge, expires_at: challenge.issued_at + length }
    expect(TelemetryProofChallenge.safeParse(input).success).toBe(true)
    expect(() => telemetryProofPayload(input)).not.toThrow()
  })

  test.each([-1, 0, 60001])(
    'a %i ms window is refused before any bytes are produced',
    (length) => {
      const input = { ...challenge, expires_at: challenge.issued_at + length }
      expect(TelemetryProofChallenge.safeParse(input).success).toBe(false)
      expect(() => telemetryProofPayload(input)).toThrow()
    },
  )
})

describe('telemetry proof completion', () => {
  const completion = {
    token: 'synthetic-token',
    agentId: challenge.agent_id,
    farmId: challenge.farm_id,
    connectionId: challenge.connection_id,
    challenge,
    signature: signature.toString('base64url'),
  }
  const accepts = (patch: Record<string, unknown>) =>
    TelemetryProofCompletion.safeParse({ ...completion, ...patch }).success

  test('a signed completion survives parsing unchanged', () => {
    const parsed = TelemetryProofCompletion.parse(completion)
    expect(parsed).toEqual(completion)
    expect(
      verifies(parsed.challenge, Buffer.from(parsed.signature, 'base64url')),
    ).toBe(true)
  })

  test('a second spelling of the same signature bytes is refused', () => {
    // The last base64url character of 64 bytes has four unused bits. A decoder
    // ignores them, so only the schema keeps one spelling per signature.
    const alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    const last = alphabet.indexOf(completion.signature.slice(-1))
    const alias = completion.signature.slice(0, -1) + alphabet[last + 1]
    expect(Buffer.from(alias, 'base64url')).toEqual(signature)
    expect(accepts({ signature: alias })).toBe(false)
    expect(accepts({ signature: completion.signature + '==' })).toBe(false)
    expect(accepts({ signature: completion.signature.slice(0, -1) })).toBe(
      false,
    )
  })

  test('the nested challenge keeps the telemetry refusals', () => {
    const { method, path, body_sha256, body_bytes, ...generic } = challenge
    for (const nested of [
      { ...generic, v: 1 },
      { ...challenge, expires_at: challenge.issued_at + 60001 },
      { ...challenge, path: '/api/other' },
      { ...challenge, extra: true },
    ])
      expect(accepts({ challenge: nested })).toBe(false)
  })

  test('unknown or absent envelope fields are refused', () => {
    expect(accepts({ extra: true })).toBe(false)
    for (const field of Object.keys(completion))
      expect(accepts({ [field]: undefined })).toBe(false)
  })
})
