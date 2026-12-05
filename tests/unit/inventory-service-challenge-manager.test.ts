// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import { RtcSessionBindingV2 } from '../../packages/farm-protocol/src/rtc-session-binding.ts'
import { signExpandedInventoryServiceProof } from '../../packages/farm-protocol/src/expanded-inventory-service.ts'
import {
  createInventoryServiceChallengeManager,
  consumeInventoryServiceProof,
  type InventoryServiceAdmission,
} from '../../apps/farm/server/utils/inventory-service-challenge-manager.ts'
const hash = 'A'.repeat(43)
async function fixture(deadlineMono = 30050) {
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

  const {
    v,
    purpose,
    transport_id,
    browser_nonce,
    connector_nonce,
    issued_at,
    expires_at,
    commands_enabled,
    offer_sha256,
    answer_sha256,
    browser_dtls,
    connector_dtls,
    ...authority
  } = binding
  void [
    v,
    purpose,
    transport_id,
    browser_nonce,
    connector_nonce,
    issued_at,
    expires_at,
    commands_enabled,
    offer_sha256,
    answer_sha256,
    browser_dtls,
    connector_dtls,
  ]
  const admission: InventoryServiceAdmission = {
    binding,
    assignments,
    selectedAssignment: assignments[0]!,
    scope: {
      sessionRecordId: 'session-one',
      farmId,
      agentId,
      keyId: binding.key_id,
    },
    authority: { ...authority, validUntil: 31000 },
    budget: { observedAt: 1000, validUntil: 31000, monotonicDeadline: 30050 },
    anchor: { wall: 1000, monotonic: 50 },
    deadline: 31000,
    deadlineMono,
  }
  let context: InventoryServiceAdmission | null = admission
  const sample = { wall: 1000, monotonic: 50 }
  const manager = createInventoryServiceChallengeManager({
    current: () => context,
    clock: { sample: () => sample },
    supportHint: 'expanded-inventory-current-service-v1',
  })
  async function wire(
    challenge: NonNullable<Awaited<ReturnType<typeof manager.challenge>>>,
    overrides = {},
  ) {
    return signExpandedInventoryServiceProof(
      {
        ...challenge,
        current_service_id: randomUUID(),
        service_epoch: randomUUID(),
        configuration_revision: 1,
        ...overrides,
      },
      keys.privateKey,
    )
  }
  return {
    manager,
    admission,
    sample,
    wire,
    setContext(c: typeof context) {
      context = c
    },
  }
}
describe('inactive inventory service challenge manager', () => {
  it('defaults to disabled and refuses missing context', async () => {
    const f = await fixture()
    expect(
      await createInventoryServiceChallengeManager({
        current: () => f.admission,
        clock: { sample: () => f.sample },
      }).challenge(),
    ).toBeNull()
    f.setContext(null)
    expect(await f.manager.challenge()).toBeNull()
  })
  it('issues an exact bounded challenge and an immutable single-use opaque proof', async () => {
    const f = await fixture(),
      c = await f.manager.challenge()
    expect(c).not.toBeNull()
    expect(c!.expires_at).toBe(11000)
    expect(Buffer.from(c!.nonce, 'base64url')).toHaveLength(32)
    expect(await f.manager.challenge()).toBeNull()
    const wire = await f.wire(c!)
    const token = await f.manager.verify(wire)
    expect(token?.isCurrent()).toBe(true)
    expect(Object.isFrozen(token?.statement)).toBe(true)
    expect(consumeInventoryServiceProof({ ...token! })).toBeNull()
    expect(consumeInventoryServiceProof(token!)?.challenge_id).toBe(
      c!.challenge_id,
    )
    expect(consumeInventoryServiceProof(token!)).toBeNull()
    expect(await f.manager.verify(wire)).toBeNull()
  })
  it.each(['signature', 'echo', 'oversize', 'late'])(
    'burns a challenge on %s failure',
    async (kind) => {
      const f = await fixture(),
        c = (await f.manager.challenge())!
      const valid = await f.wire(c)
      let invalid = valid
      if (kind === 'signature') {
        const value = JSON.parse(valid)
        value.signature = 'A'.repeat(86)
        invalid = canonicalize(value)
      }
      if (kind === 'echo')
        invalid = await f.wire(c, { credential_jti: randomUUID() })
      if (kind === 'oversize') invalid = ' '.repeat(2049)
      if (kind === 'late') {
        f.sample.wall = 11000
        f.sample.monotonic = 10050
      }
      expect(await f.manager.verify(invalid)).toBeNull()
      expect(await f.manager.verify(valid)).toBeNull()
    },
  )
  it('rejects concurrent and reentrant verification without restoring pending state', async () => {
    const f = await fixture(),
      c = (await f.manager.challenge())!,
      wire = await f.wire(c)
    const first = f.manager.verify(wire)
    expect(await f.manager.verify(wire)).toBeNull()
    expect(await f.manager.challenge()).toBeNull()
    expect(await first).not.toBeNull()
    expect(await f.manager.verify(wire)).toBeNull()
  })
  it('limits the context lifetime to four challenges', async () => {
    const f = await fixture()
    for (let i = 0; i < 4; i++) {
      expect(await f.manager.challenge()).not.toBeNull()
      expect(await f.manager.verify('bad')).toBeNull()
    }
    expect(await f.manager.challenge()).toBeNull()
  })
  it('latches revocation across ABA and reconnect', async () => {
    const f = await fixture(),
      c = (await f.manager.challenge())!
    const token = (await f.manager.verify(await f.wire(c)))!
    f.setContext(null)
    expect(token.isCurrent()).toBe(false)
    f.setContext(f.admission)
    expect(token.isCurrent()).toBe(false)
    expect(consumeInventoryServiceProof(token)).toBeNull()
    expect(await f.manager.challenge()).toBeNull()
  })
  it('rechecks live admission after crypto and close', async () => {
    const f = await fixture(),
      c = (await f.manager.challenge())!,
      wire = await f.wire(c)
    const result = f.manager.verify(wire)
    f.manager.close()
    expect(await result).toBeNull()
    expect(await f.manager.challenge()).toBeNull()
  })
  it('honors the original monotonic deadline without wall-clock grace', async () => {
    const f = await fixture()
    f.sample.monotonic = 30050
    expect(await f.manager.challenge()).toBeNull()
  })
  it.each([
    'farm_id',
    'agent_id',
    'transport_id',
    'assignment_id',
    'challenge_id',
    'credential_jti',
    'nonce',
    'binding_digest',
    'connector_fingerprint',
    'printer_key',
  ])('requires exact %s echo', async (field) => {
    const f = await fixture(),
      c = (await f.manager.challenge())!
    const replacement =
      field === 'printer_key'
        ? 'other-printer'
        : field === 'nonce' || field === 'binding_digest'
          ? 'B' + 'A'.repeat(42)
          : field === 'connector_fingerprint'
            ? 'SHA256:' + 'A'.repeat(43)
            : randomUUID()
    expect(
      await f.manager.verify(await f.wire(c, { [field]: replacement })),
    ).toBeNull()
    expect(await f.manager.verify(await f.wire(c))).toBeNull()
  })
  it('rejects changed principal, key, assignment and replaced transport context', async () => {
    for (const mutate of [
      (c: InventoryServiceAdmission) => {
        c.binding.account_id = 'another-account'
      },
      (c: InventoryServiceAdmission) => {
        c.authority.connector_public_key_spki = 'A'.repeat(59)
      },
      (c: InventoryServiceAdmission) => {
        c.assignments[0]!.printerKey = 'another-printer'
      },
    ]) {
      const f = await fixture(),
        challenge = (await f.manager.challenge())!,
        wire = await f.wire(challenge)
      mutate(f.admission)
      expect(await f.manager.verify(wire)).toBeNull()
    }
    const f = await fixture(),
      challenge = (await f.manager.challenge())!,
      wire = await f.wire(challenge)
    f.setContext({ ...f.admission })
    expect(await f.manager.verify(wire)).toBeNull()
    f.setContext(f.admission)
    expect(await f.manager.verify(wire)).toBeNull()
  })
  it('burns a proof that expires while real cryptography is pending', async () => {
    const f = await fixture(),
      c = (await f.manager.challenge())!,
      wire = await f.wire(c)
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const spy = vi
      .spyOn(crypto.subtle, 'digest')
      .mockImplementation(async (...args) => {
        await gate
        return digest(...args)
      })
    try {
      const result = f.manager.verify(wire)
      f.sample.wall = 11000
      f.sample.monotonic = 10050
      release()
      expect(await result).toBeNull()
      f.sample.wall = 1000
      f.sample.monotonic = 50
      expect(await f.manager.verify(wire)).toBeNull()
      expect(await f.manager.challenge()).toBeNull()
    } finally {
      release()
      spy.mockRestore()
    }
  })
  it('expires at the original monotonic challenge deadline when wall time lags', async () => {
    const f = await fixture(),
      c = (await f.manager.challenge())!,
      wire = await f.wire(c)
    f.sample.wall = 10900
    f.sample.monotonic = 10050
    expect(await f.manager.verify(wire)).toBeNull()
  })
  it('clamps to the original context deadline and rejects clock rollback permanently', async () => {
    const f = await fixture()
    f.admission.deadlineMono = 5050
    // Admission facts cannot be changed after manager construction.
    expect(await f.manager.challenge()).toBeNull()
    const g = await fixture(),
      c = (await g.manager.challenge())!
    const proof = (await g.manager.verify(await g.wire(c)))!
    g.sample.wall = 999
    expect(proof.isCurrent()).toBe(false)
    g.sample.wall = 1000
    expect(proof.isCurrent()).toBe(false)
  })
  it('clamps expiry to the admitted monotonic deadline', async () => {
    const f = await fixture(5050)
    expect((await f.manager.challenge())?.expires_at).toBe(6000)
  })
  it('rejects a proof signed by a different real enrollment key', async () => {
    const f = await fixture(),
      c = (await f.manager.challenge())!
    const keys = await crypto.subtle.generateKey('Ed25519', false, [
      'sign',
      'verify',
    ])
    const wire = await signExpandedInventoryServiceProof(
      {
        ...c,
        current_service_id: randomUUID(),
        service_epoch: randomUUID(),
        configuration_revision: 1,
      },
      keys.privateKey,
    )
    expect(await f.manager.verify(wire)).toBeNull()
    expect(await f.manager.verify(await f.wire(c))).toBeNull()
  })
})
