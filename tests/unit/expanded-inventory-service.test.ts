// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import { RtcSessionBindingV2 } from '../../packages/farm-protocol/src/rtc-session-binding.ts'
import { expandedInventoryBindingDigest } from '../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import {
  decodeExpandedInventoryServiceChallenge,
  encodeExpandedInventoryServiceChallenge,
  decodeExpandedInventoryServiceProof,
  signExpandedInventoryServiceProof,
  verifyExpandedInventoryServiceProof,
  type ExpandedInventoryServiceContext,
} from '../../packages/farm-protocol/src/expanded-inventory-service.ts'
const hash = 'A'.repeat(43)
async function fixture() {
  const keys = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const farmId = randomUUID(),
    agentId = randomUUID(),
    assignmentId = randomUUID()
  const assignments = [{ assignmentId, agentId, printerKey: 'printer-one' }]
  const set = await assignmentSetDigest({ farmId, agentId }, assignments)
  const binding = RtcSessionBindingV2.parse({
    v: 2,
    purpose: 'read-only-rtc',
    transport_id: randomUUID(),
    farm_id: farmId,
    agent_id: agentId,
    account_id: 'account-one',
    key_id: randomUUID(),
    browser_public_key: { kty: 'EC', crv: 'P-256', x: hash, y: hash },
    browser_thumbprint: hash,
    connector_public_key_spki: base64url(
      new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey)),
    ),
    connector_fingerprint:
      'SHA256:' +
      base64url(
        new Uint8Array(
          await crypto.subtle.digest(
            'SHA-256',
            new Uint8Array(
              await crypto.subtle.exportKey('spki', keys.publicKey),
            ),
          ),
        ),
      ),
    credential_jti: randomUUID(),
    origin: 'https://farm.example',
    audience: 'https://farm.example',
    browser_nonce: hash,
    connector_nonce: hash,
    issued_at: 1000,
    expires_at: 31_000,
    commands_enabled: false,
    offer_sha256: hash,
    answer_sha256: hash,
    browser_dtls: Array(32).fill('AB').join(':'),
    connector_dtls: Array(32).fill('CD').join(':'),
    assignment_count: set.count,
    assignment_digest: set.digest,
  })
  const challenge = {
    v: 1 as const,
    purpose: 'expanded-inventory-current-service' as const,
    binding_digest: await expandedInventoryBindingDigest(binding),
    transport_id: binding.transport_id,
    farm_id: farmId,
    agent_id: agentId,
    credential_jti: binding.credential_jti,
    connector_fingerprint: binding.connector_fingerprint,
    assignment_id: assignmentId,
    printer_key: 'printer-one',
    challenge_id: randomUUID(),
    nonce: base64url(crypto.getRandomValues(new Uint8Array(32))),
    issued_at: 1000,
    expires_at: 11000,
  }
  const statement = {
    ...challenge,
    current_service_id: randomUUID(),
    service_epoch: randomUUID(),
    configuration_revision: 1,
  }
  let context: ExpandedInventoryServiceContext | null = {
    binding,
    assignments,
    challenge,
    enrolled_connector_public_key_spki: binding.connector_public_key_spki,
  }
  let sample: { wall: number; monotonic: number } | null = {
    wall: 1000,
    monotonic: 50,
  }
  const current = () => context
  const clock = { sample: () => sample }
  const wire = await signExpandedInventoryServiceProof(
    statement,
    keys.privateKey,
  )
  return {
    keys,
    binding,
    challenge,
    statement,
    wire,
    current,
    clock,
    setContext(c: typeof context) {
      context = c
    },
    setClock(c: typeof sample) {
      sample = c
    },
  }
}
describe('inactive Connector current service challenge', () => {
  it('round trips the exact request and literal domain-separated signed echo', async () => {
    const f = await fixture()
    expect(
      decodeExpandedInventoryServiceChallenge(
        encodeExpandedInventoryServiceChallenge(f.challenge),
      ),
    ).toEqual(f.challenge)
    const signature = base64url(
      new Uint8Array(
        await crypto.subtle.sign(
          'Ed25519',
          f.keys.privateKey,
          new TextEncoder().encode(
            'Open3DFarmManager/expanded-inventory-current-service/v1\0' +
              canonicalize(f.statement),
          ),
        ),
      ),
    )
    expect(f.wire).toBe(canonicalize({ statement: f.statement, signature }))
    expect(decodeExpandedInventoryServiceProof(f.wire).statement).toEqual(
      f.statement,
    )
    const proof = await verifyExpandedInventoryServiceProof(
      f.wire,
      f.current,
      f.clock,
    )
    expect(proof?.statement).toEqual(f.statement)
    expect(proof?.isCurrent()).toBe(true)
    f.setContext(null) // caller consumption/removal prevents replay
    expect(proof?.isCurrent()).toBe(false)
    expect(
      await verifyExpandedInventoryServiceProof(f.wire, f.current, f.clock),
    ).toBeNull()
  })
  it('rejects changed echoes including replayed nonce, binding, assignment and time', async () => {
    const f = await fixture()
    for (const change of [
      { nonce: hash },
      { challenge_id: randomUUID() },
      { binding_digest: hash },
      { transport_id: randomUUID() },
      { farm_id: randomUUID() },
      { agent_id: randomUUID() },
      { credential_jti: randomUUID() },
      { connector_fingerprint: 'SHA256:' + hash },
      { assignment_id: randomUUID() },
      { printer_key: 'other' },
      { issued_at: 1001 },
      { expires_at: 10999 },
    ]) {
      const wire = await signExpandedInventoryServiceProof(
        { ...f.statement, ...change },
        f.keys.privateKey,
      )
      expect(
        await verifyExpandedInventoryServiceProof(wire, f.current, f.clock),
      ).toBeNull()
    }
  })
  it('rejects expired or future challenges even with matching signed echoes', async () => {
    const f = await fixture(),
      initial = f.current()!
    for (const issued_at of [0, 1001, 30_000]) {
      const challenge = {
        ...f.challenge,
        issued_at,
        expires_at: issued_at + 10_000,
      }
      f.setContext({ ...initial, challenge })
      const wire = await signExpandedInventoryServiceProof(
        { ...f.statement, ...challenge },
        f.keys.privateKey,
      )
      expect(
        await verifyExpandedInventoryServiceProof(wire, f.current, f.clock),
      ).toBeNull()
    }
    f.setContext(initial)
    f.setClock({ wall: 11000, monotonic: 50 })
    expect(
      await verifyExpandedInventoryServiceProof(f.wire, f.current, f.clock),
    ).toBeNull()
    await expect(
      signExpandedInventoryServiceProof(
        { ...f.statement, printer_key: '\u0001'.repeat(129) },
        f.keys.privateKey,
      ),
    ).rejects.toThrow()
  })

  it('rejects wrong enrollment key and wrong signing domain', async () => {
    const f = await fixture(),
      other = await crypto.subtle.generateKey('Ed25519', false, [
        'sign',
        'verify',
      ])
    expect(
      await verifyExpandedInventoryServiceProof(
        await signExpandedInventoryServiceProof(f.statement, other.privateKey),
        f.current,
        f.clock,
      ),
    ).toBeNull()
    for (const domain of [
      'expanded-inventory-current-role',
      'api-command',
      'credential-proof',
    ]) {
      const signature = base64url(
        new Uint8Array(
          await crypto.subtle.sign(
            'Ed25519',
            f.keys.privateKey,
            new TextEncoder().encode(
              'Open3DFarmManager/' +
                domain +
                '/v1\0' +
                canonicalize(f.statement),
            ),
          ),
        ),
      )
      expect(
        await verifyExpandedInventoryServiceProof(
          canonicalize({ statement: f.statement, signature }),
          f.current,
          f.clock,
        ),
      ).toBeNull()
    }
  })
  it('bounds raw input, canonical JSON and strict values before crypto', async () => {
    const f = await fixture()
    for (const wire of [
      ' '.repeat(2049),
      'é'.repeat(1025),
      '{',
      'null',
      ' ' + f.wire,
      f.wire.replace('"v":1', '"v":1,"v":1'),
      canonicalize({
        ...decodeExpandedInventoryServiceProof(f.wire),
        support: true,
      }),
    ]) {
      expect(() => decodeExpandedInventoryServiceProof(wire)).toThrow()
      expect(
        await verifyExpandedInventoryServiceProof(wire, f.current, f.clock),
      ).toBeNull()
    }
    for (const change of [
      { purpose: 'expanded-inventory-current-role' },
      { nonce: 'A'.repeat(42) },
      { expires_at: 11001 },
      { expires_at: 1000 },
      { configuration_revision: 0 },
      { service_epoch: 1 },
      { authorizationobservation_generation: randomUUID() },
    ]) {
      await expect(
        signExpandedInventoryServiceProof(
          { ...f.statement, ...change },
          f.keys.privateKey,
        ),
      ).rejects.toThrow()
    }
    expect(() =>
      decodeExpandedInventoryServiceChallenge(' ' + canonicalize(f.challenge)),
    ).toThrow()
  })
  it('checks original binding expiry, enrollment and assignment commitments', async () => {
    const f = await fixture(),
      initial = f.current()!
    for (const change of [
      { binding: { ...f.binding, expires_at: 10000 } },
      { binding: { ...f.binding, v: 1 } },
      {
        assignments: [
          { ...initial.assignments[0], assignmentId: randomUUID() },
        ],
      },
      { binding: { ...f.binding, assignment_digest: hash } },
      { enrolled_connector_public_key_spki: base64url(new Uint8Array(44)) },
    ]) {
      f.setContext({ ...initial, ...change } as ExpandedInventoryServiceContext)
      expect(
        await verifyExpandedInventoryServiceProof(f.wire, f.current, f.clock),
      ).toBeNull()
    }
  })
  it('revokes on expiry, clock rollback, uncertainty and post-await context change', async () => {
    for (const sample of [
      { wall: 11000, monotonic: 50 },
      { wall: 1000, monotonic: 10050 },
      { wall: 999, monotonic: 51 },
      { wall: 1001, monotonic: 49 },
      null,
    ]) {
      const f = await fixture(),
        proof = await verifyExpandedInventoryServiceProof(
          f.wire,
          f.current,
          f.clock,
        )
      f.setClock(sample)
      expect(proof?.isCurrent()).toBe(false)
      f.setClock({ wall: 1000, monotonic: 50 })
      expect(proof?.isCurrent()).toBe(false)
    }
    const f = await fixture()
    const pending = verifyExpandedInventoryServiceProof(
      f.wire,
      f.current,
      f.clock,
    )
    f.setContext(null)
    expect(await pending).toBeNull()
  })
})
