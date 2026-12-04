import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto'
import { expect, test } from 'vitest'
import {
  PairingProofCompletion,
  pairingProofPayload,
} from '../../packages/farm-protocol/src/pairing-proof.ts'

function identity() {
  const keys = generateKeyPairSync('ed25519')
  const spki = createPublicKey(keys.privateKey).export({
    format: 'der',
    type: 'spki',
  })
  return {
    ...keys,
    public_key_spki: spki.toString('base64url'),
    fingerprint:
      'SHA256:' + createHash('sha256').update(spki).digest('base64url'),
  }
}

test('a signature binds every valid challenge identity, context and lifetime field', () => {
  const owner = identity()
  const other = identity()
  const challenge = {
    v: 1,
    agent_id: '11111111-1111-4111-8111-111111111111',
    public_key_spki: owner.public_key_spki,
    fingerprint: owner.fingerprint,
    origin: 'https://farm.example',
    audience: 'farm:pairing',
    nonce: Buffer.alloc(32, 1).toString('base64url'),
    issued_at: 100,
    expires_at: 200,
  }
  const signature = sign(null, pairingProofPayload(challenge), owner.privateKey)
  const authentic = (value: unknown) =>
    verify(null, pairingProofPayload(value), owner.publicKey, signature)
  expect(authentic(challenge)).toBe(true)
  for (const patch of [
    { agent_id: '22222222-2222-4222-8222-222222222222' },
    { public_key_spki: other.public_key_spki },
    { fingerprint: other.fingerprint },
    { origin: 'https://other.example' },
    { audience: 'other:pairing' },
    { nonce: Buffer.alloc(32, 2).toString('base64url') },
    { issued_at: 101 },
    { expires_at: 201 },
  ])
    expect(authentic({ ...challenge, ...patch })).toBe(false)

  const completion = {
    device_code: Buffer.alloc(32, 3).toString('base64url'),
    challenge,
    signature: signature.toString('base64url'),
  }
  expect(PairingProofCompletion.safeParse(completion).success).toBe(true)
  expect(
    PairingProofCompletion.safeParse({
      ...completion,
      device_code: completion.device_code + '=',
    }).success,
  ).toBe(false)
  expect(
    PairingProofCompletion.safeParse({
      ...completion,
      challenge: {
        ...challenge,
        agent_id: challenge.agent_id
          .toUpperCase()
          .replace('11111111', 'AAAAAAAA'),
      },
    }).success,
  ).toBe(false)
})
