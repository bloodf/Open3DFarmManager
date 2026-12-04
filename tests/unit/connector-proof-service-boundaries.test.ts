import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  ConnectorProofChallenges,
  type ConnectorProofBinding,
} from '../../apps/farm/server/services/connector-proof.ts'

// Synthetic identities and in-memory keys only. The registry is process-local, so
// nothing here is evidence about storage, transport or multi-process behaviour.
const uuid = (suffix: string) =>
  `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`
const UNAVAILABLE = 'Connector proof challenge unavailable'
const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

const fingerprintOf = (spki: string) =>
  'SHA256:' +
  createHash('sha256')
    .update(Buffer.from(spki, 'base64url'))
    .digest('base64url')

function connector(id: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const publicKeySpki = publicKey
    .export({ format: 'der', type: 'spki' })
    .toString('base64url')
  const binding: ConnectorProofBinding = {
    farmId: uuid(`f${id}`),
    agentId: uuid(`a${id}`),
    connectionId: uuid(`c${id}`),
    publicKeySpki,
    fingerprint: fingerprintOf(publicKeySpki),
    revoked: false,
  }
  const prove = (nonce: string) =>
    sign(
      null,
      Buffer.concat([
        Buffer.from('Open3DFarmManager/connector-proof/v1\0'),
        Buffer.from(nonce, 'base64url'),
      ]),
      privateKey,
    ).toString('base64url')
  return { binding, prove }
}

/** Different text, same decoded bytes: only the unused trailing bits change. */
function alias(canonical: string) {
  const result =
    canonical.slice(0, -1) + ALPHABET[ALPHABET.indexOf(canonical.at(-1)!) + 1]
  expect(result).not.toBe(canonical)
  expect(Buffer.from(result, 'base64url')).toEqual(
    Buffer.from(canonical, 'base64url'),
  )
  return result
}

describe('Connector proof replay and cross-context use', () => {
  it('does not carry a signature over to another or a later challenge', () => {
    const own = connector('1')
    const server = new ConnectorProofChallenges()
    const first = server.issue(own.binding, 1000, 5000)
    const second = server.issue(own.binding, 1000, 5000)
    expect(second.nonce).not.toBe(first.nonce)
    const firstProof = own.prove(first.nonce)

    expect(server.complete(second.nonce, firstProof, own.binding, 1001)).toBe(
      false,
    )
    // The attempted challenge is spent; the one actually signed is untouched.
    expect(
      server.complete(second.nonce, own.prove(second.nonce), own.binding, 1001),
    ).toBe(false)
    expect(server.complete(first.nonce, firstProof, own.binding, 1001)).toBe(
      true,
    )

    const later = server.issue(own.binding, 1002, 5000)
    expect(server.complete(later.nonce, firstProof, own.binding, 1003)).toBe(
      false,
    )
  })

  it('does not let one enrolled Connector answer for another', () => {
    const victim = connector('1')
    const intruder = connector('2')
    const server = new ConnectorProofChallenges()
    const target = server.issue(victim.binding, 1000, 5000)
    const own = server.issue(intruder.binding, 1000, 5000)

    // A fully self-consistent identity is still the wrong one for this nonce.
    expect(
      server.complete(
        target.nonce,
        intruder.prove(target.nonce),
        intruder.binding,
        1001,
      ),
    ).toBe(false)
    expect(
      server.complete(
        own.nonce,
        intruder.prove(own.nonce),
        intruder.binding,
        1001,
      ),
    ).toBe(true)
  })

  it('discards only the closed connection', () => {
    const closed = connector('1')
    const open = connector('2')
    const server = new ConnectorProofChallenges(2)
    const gone = server.issue(closed.binding, 1000, 5000)
    const kept = server.issue(open.binding, 1000, 5000)

    server.discardConnection(uuid('dead'))
    expect(() => server.issue(closed.binding, 1000, 5000)).toThrow(UNAVAILABLE)
    server.discardConnection(closed.binding.connectionId)

    expect(
      server.complete(
        gone.nonce,
        closed.prove(gone.nonce),
        closed.binding,
        1001,
      ),
    ).toBe(false)
    expect(
      server.complete(kept.nonce, open.prove(kept.nonce), open.binding, 1001),
    ).toBe(true)
    expect(server.issue(closed.binding, 1001, 5000).expiresAt).toBe(6001)
  })
})

describe('Connector proof malformed input', () => {
  it('leaves a pending challenge intact when the nonce is not the issued one', () => {
    const own = connector('1')
    const server = new ConnectorProofChallenges()
    const { nonce } = server.issue(own.binding, 1000, 5000)
    const proof = own.prove(nonce)

    for (const wrong of [
      '',
      nonce.slice(0, -1),
      `${nonce}=`,
      alias(nonce),
      'A'.repeat(43),
      undefined,
      null,
      [nonce],
    ])
      expect(
        server.complete(wrong as string, proof, own.binding, 1001),
        String(wrong),
      ).toBe(false)

    expect(server.complete(nonce, proof, own.binding, 1001)).toBe(true)
  })

  it('refuses non-canonical or mistyped signatures and spends the attempt', () => {
    const own = connector('1')
    for (const mutate of [
      (proof: string) => alias(proof),
      (proof: string) => `${proof}==`,
      (proof: string) => `${proof}A`,
      (proof: string) => proof.slice(0, -1),
      (proof: string) => `${proof.slice(0, -1)}+`,
      (proof: string) => [proof],
      (proof: string) => Buffer.from(proof, 'base64url'),
      () => undefined,
    ]) {
      const server = new ConnectorProofChallenges()
      const { nonce } = server.issue(own.binding, 1000, 5000)
      const proof = own.prove(nonce)

      expect(
        server.complete(nonce, mutate(proof) as string, own.binding, 1001),
        String(mutate),
      ).toBe(false)
      expect(server.complete(nonce, proof, own.binding, 1001)).toBe(false)
    }
  })

  it('refuses a binding that is not well formed, at issue and at completion', () => {
    const own = connector('1')
    const x25519 = generateKeyPairSync('x25519')
      .publicKey.export({ format: 'der', type: 'spki' })
      .toString('base64url')
    // Same encoded length as Ed25519, so only the key type tells them apart.
    expect(x25519).toHaveLength(own.binding.publicKeySpki.length)
    const patched = (patch: Record<string, unknown>) => ({
      ...own.binding,
      ...patch,
    })
    const invalid: unknown[] = [
      undefined,
      null,
      patched({ farmId: undefined }),
      patched({ farmId: '' }),
      patched({ farmId: own.binding.farmId.toUpperCase() }),
      patched({ agentId: `${own.binding.agentId}\n` }),
      patched({ agentId: [own.binding.agentId] }),
      patched({ connectionId: 'connection' }),
      patched({ revoked: undefined }),
      patched({ revoked: 'false' }),
      patched({ revoked: 0 }),
      patched({ publicKeySpki: x25519, fingerprint: fingerprintOf(x25519) }),
      patched({ publicKeySpki: alias(own.binding.publicKeySpki) }),
      patched({ fingerprint: connector('2').binding.fingerprint }),
    ]
    const server = new ConnectorProofChallenges(1)
    for (const binding of invalid)
      expect(() =>
        server.issue(binding as ConnectorProofBinding, 1000, 5000),
      ).toThrow(new Error(UNAVAILABLE))
    // No refused issue occupied the single slot.
    expect(server.issue(own.binding, 1000, 5000).expiresAt).toBe(6000)

    for (const binding of invalid) {
      const attempt = new ConnectorProofChallenges()
      const { nonce } = attempt.issue(own.binding, 1000, 5000)
      const proof = own.prove(nonce)
      expect(
        attempt.complete(nonce, proof, binding as ConnectorProofBinding, 1001),
      ).toBe(false)
      expect(attempt.complete(nonce, proof, own.binding, 1001)).toBe(false)
    }
  })
})

describe('Connector proof time and capacity limits', () => {
  it('accepts the last millisecond and refuses the expiry instant', () => {
    const own = connector('1')
    const server = new ConnectorProofChallenges()
    const early = server.issue(own.binding, 1000, 60_000)
    const late = server.issue(own.binding, 1000, 60_000)
    expect(early.expiresAt).toBe(61_000)
    // Altering the returned object cannot extend the server-held deadline.
    late.expiresAt = 120_000

    expect(
      server.complete(early.nonce, own.prove(early.nonce), own.binding, 60_999),
    ).toBe(true)
    expect(
      server.complete(late.nonce, own.prove(late.nonce), own.binding, 61_000),
    ).toBe(false)
  })

  it('refuses an unusable clock without spending or expiring a challenge', () => {
    const own = connector('1')
    const server = new ConnectorProofChallenges()
    const { nonce } = server.issue(own.binding, 1000, 5000)
    const proof = own.prove(nonce)

    for (const now of [
      999,
      -1,
      1000.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER - 59_999,
      '1001',
      undefined,
    ]) {
      expect(
        server.complete(nonce, proof, own.binding, now as number),
        String(now),
      ).toBe(false)
      expect(() => server.issue(own.binding, now as number, 5000)).toThrow(
        UNAVAILABLE,
      )
    }

    expect(server.complete(nonce, proof, own.binding, 1000)).toBe(true)
  })

  it('does not revive an expired challenge when the clock moves back', () => {
    const own = connector('1')
    const server = new ConnectorProofChallenges()
    const { nonce } = server.issue(own.binding, 1000, 5000)
    const proof = own.prove(nonce)
    server.issue(own.binding, 6000, 5000)

    expect(server.complete(nonce, proof, own.binding, 5999)).toBe(false)
    expect(server.complete(nonce, proof, own.binding, 6000)).toBe(false)
  })

  it('bounds the configured and default capacity and frees spent slots', () => {
    for (const capacity of [0, -1, 1.5, 1001, Number.NaN, Infinity, '10'])
      expect(() => new ConnectorProofChallenges(capacity as number)).toThrow(
        'Invalid challenge capacity',
      )

    const own = connector('1')
    const server = new ConnectorProofChallenges()
    const first = server.issue(own.binding, 1000, 5000)
    for (let index = 1; index < 1000; index++)
      server.issue(own.binding, 1000, 5000)
    expect(() => server.issue(own.binding, 1000, 5000)).toThrow(UNAVAILABLE)

    // A failed attempt releases exactly one slot.
    expect(server.complete(first.nonce, 'invalid', own.binding, 1001)).toBe(
      false,
    )
    expect(server.issue(own.binding, 1001, 5000).expiresAt).toBe(6001)
    expect(() => server.issue(own.binding, 1001, 5000)).toThrow(UNAVAILABLE)
  })
})
