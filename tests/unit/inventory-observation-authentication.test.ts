// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import { RtcSessionBindingV2 } from '../../packages/farm-protocol/src/rtc-session-binding.ts'
import {
  EXPANDED_INVENTORY_PURPOSE,
  ExpandedInventoryAttestationClaims,
  authenticateExpandedInventoryObservation,
  type ExpandedInventoryObservationChallenge,
  type ExpandedInventoryObservationLocalState,
  expandedInventoryBindingDigest,
  signExpandedInventoryAttestation,
} from '../../packages/farm-protocol/src/expanded-inventory-attestation.ts'

const hash = 'A'.repeat(43)
async function fixture() {
  // Test-only ephemeral keys. No services, key files, or trust configuration.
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
    connector_fingerprint: 'SHA256:' + hash,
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
  const scope = {
    farmId,
    agentId,
    assignmentId,
    printerKey: 'printer-one',
    serviceId: randomUUID(),
  }
  const claims = ExpandedInventoryAttestationClaims.parse({
    v: 1,
    purpose: EXPANDED_INVENTORY_PURPOSE,
    issuer: 'test-issuer',
    key_id: 'inventory-test-key',
    attestation_id: randomUUID(),
    issued_at: 1000,
    expires_at: 31_000,
    commands_enabled: false,
    farm_role: 'operator',
    account_id: binding.account_id,
    browser_key_id: binding.key_id,
    browser_thumbprint: hash,
    farm_id: farmId,
    agent_id: agentId,
    credential_jti: binding.credential_jti,
    connector_fingerprint: binding.connector_fingerprint,
    transport_id: binding.transport_id,
    binding_digest: await expandedInventoryBindingDigest(binding),
    assignment_id: assignmentId,
    printer_key: 'printer-one',
    service_id: scope.serviceId,
    observation_generation: randomUUID(),
  })
  const challenge = Object.freeze({
    challenge_id: claims.observation_generation,
    binding_digest: claims.binding_digest,
    assignment: Object.freeze({ ...assignments[0]! }),
    service_id: claims.service_id,
    service_epoch: randomUUID(),
    configuration_revision: 1,
    issued_at: 1000,
    expires_at: 11000,
    monotonic_deadline: 10050,
  })
  let consumed = false,
    consumes = 0
  const consumeChallenge = (record: ExpandedInventoryObservationChallenge) => {
    consumes++
    if (record !== challenge || consumed) return false
    consumed = true
    return true
  }
  let state: ExpandedInventoryObservationLocalState | null = {
    context: {
      binding,
      assignments,
      scope,
      service_epoch: challenge.service_epoch,
      configuration_revision: 1,
      valid_until: 31000,
      monotonic_deadline: 30050,
      admitted: true,
      expanded_revalidation_current: true,
      invalidated: false,
    },
    challenge,
    consumeChallenge,
    pin: {
      purpose: EXPANDED_INVENTORY_PURPOSE,
      issuer: claims.issuer,
      key_id: claims.key_id,
      publicKey: keys.publicKey,
    },
  }
  let sample: { wall: number; monotonic: number } | null = {
    wall: 1000,
    monotonic: 50,
  }
  const wire = await signExpandedInventoryAttestation(claims, keys.privateKey)
  return {
    keys,
    claims,
    wire,
    challenge,
    current: () => state,
    consumes: () => consumes,
    setState(value: typeof state) {
      state = value
    },
    setClock(value: typeof sample) {
      sample = value
    },
    clock: { sample: () => sample },
    authenticate: (input: unknown = wire) =>
      authenticateExpandedInventoryObservation(input, () => state, {
        sample: () => sample,
      }),
  }
}
describe('authenticated inventory server observation', () => {
  it('adopts a literal signed role without a DB role reader, only after real purpose crypto', async () => {
    const f = await fixture()
    const claims = { ...f.claims, farm_role: 'owner' as const }
    const signature = base64url(
      new Uint8Array(
        await crypto.subtle.sign(
          'Ed25519',
          f.keys.privateKey,
          new TextEncoder().encode(
            'Open3DFarmManager/expanded-inventory-current-role/v1\0' +
              canonicalize(claims),
          ),
        ),
      ),
    )
    expect(f.consumes()).toBe(0)
    const result = await f.authenticate(canonicalize({ claims, signature }))
    expect(result?.claims.farm_role).toBe('owner')
    expect(result?.claims.commands_enabled).toBe(false)
    expect(result?.claims.observation_generation).toBe(f.challenge.challenge_id)
    expect(result?.isCurrent()).toBe(true)
    expect(f.consumes()).toBe(1)
    expect(Object.isFrozen(result)).toBe(true)
    expect(Object.isFrozen(result?.claims)).toBe(true)
    expect(() =>
      Reflect.construct(result!.constructor, [Symbol(), claims, () => true]),
    ).toThrow()
  })

  it.each(['operator', 'admin', 'owner'] as const)(
    'authenticates eligible %s',
    async (farm_role) => {
      const f = await fixture()
      const wire = await signExpandedInventoryAttestation(
        { ...f.claims, farm_role },
        f.keys.privateKey,
      )
      expect((await f.authenticate(wire))?.claims.farm_role).toBe(farm_role)
    },
  )

  it('refuses forged role/signature before consuming or adopting anything', async () => {
    const f = await fixture()
    const envelope = JSON.parse(f.wire)
    envelope.claims.farm_role = 'owner'
    expect(await f.authenticate(canonicalize(envelope))).toBeNull()
    expect(f.consumes()).toBe(0)
    envelope.signature = 'A'.repeat(86)
    expect(await f.authenticate(canonicalize(envelope))).toBeNull()
    expect(f.consumes()).toBe(0)
  })

  it('refuses a browser-selected key, wrong purpose pin and key metadata', async () => {
    for (const field of ['publicKey', 'purpose', 'issuer', 'key_id']) {
      const f = await fixture(),
        state = f.current()!
      const attacker = await crypto.subtle.generateKey('Ed25519', false, [
        'sign',
        'verify',
      ])
      const pin = {
        ...state.pin,
        [field]:
          field === 'publicKey' ? attacker.publicKey : 'browser-selected',
      }
      f.setState({ ...state, pin })
      expect(await f.authenticate()).toBeNull()
      expect(f.consumes()).toBe(0)
    }
  })

  it.each([
    'account_id',
    'browser_key_id',
    'browser_thumbprint',
    'farm_id',
    'agent_id',
    'credential_jti',
    'connector_fingerprint',
    'transport_id',
    'binding_digest',
    'assignment_id',
    'printer_key',
    'service_id',
    'observation_generation',
  ])('refuses signed %s substitution', async (field) => {
    const f = await fixture()
    const value =
      field === 'account_id' || field === 'printer_key'
        ? 'other'
        : field === 'connector_fingerprint'
          ? 'SHA256:' + 'B'.repeat(42) + 'A'
          : field === 'browser_thumbprint' || field === 'binding_digest'
            ? 'B'.repeat(42) + 'A'
            : randomUUID()
    const wire = await signExpandedInventoryAttestation(
      { ...f.claims, [field]: value },
      f.keys.privateKey,
    )
    expect(await f.authenticate(wire)).toBeNull()
    expect(f.consumes()).toBe(0)
  })

  it('preserves strict canonical bounded parsing and the original aggregate lifetime', async () => {
    const f = await fixture()
    const envelope = JSON.parse(f.wire)
    for (const wire of [
      f.wire + ' ',
      '{"claims":{},"claims":{}}',
      canonicalize({ ...envelope, extra: true }),
      ' '.repeat(2049),
      canonicalize({ ...envelope, claims: { ...f.claims, expires_at: 31001 } }),
      canonicalize({
        ...envelope,
        claims: { ...f.claims, farm_role: 'viewer' },
      }),
    ]) {
      expect(await f.authenticate(wire)).toBeNull()
    }
    expect(f.consumes()).toBe(0)
  })

  it.each([
    'issued_before',
    'issued_future',
    'binding_expiry',
    'local_expiry',
    'local_monotonic',
    'challenge_expiry',
    'challenge_monotonic',
    'wrong_epoch',
    'wrong_revision',
    'wrong_assignment',
  ])('refuses %s', async (kind) => {
    const f = await fixture(),
      state = f.current()!
    let claims = { ...f.claims }
    if (kind === 'issued_before')
      claims = { ...claims, issued_at: 999, expires_at: 30999 }
    if (kind === 'issued_future') claims = { ...claims, issued_at: 1001 }
    if (kind === 'binding_expiry')
      f.setState({
        ...state,
        context: {
          ...state.context,
          binding: { ...state.context.binding, expires_at: 30000 },
        },
      })
    if (kind === 'local_expiry')
      f.setState({
        ...state,
        context: { ...state.context, valid_until: 30000 },
      })
    if (kind === 'local_monotonic')
      f.setState({
        ...state,
        context: { ...state.context, monotonic_deadline: 50 },
      })
    if (kind === 'challenge_expiry') f.setClock({ wall: 11000, monotonic: 50 })
    if (kind === 'challenge_monotonic')
      f.setClock({ wall: 1000, monotonic: 10050 })
    if (kind === 'wrong_epoch')
      f.setState({
        ...state,
        context: { ...state.context, service_epoch: randomUUID() },
      })
    if (kind === 'wrong_revision')
      f.setState({
        ...state,
        context: { ...state.context, configuration_revision: 2 },
      })
    if (kind === 'wrong_assignment')
      f.setState({ ...state, context: { ...state.context, assignments: [] } })
    expect(
      await f.authenticate(
        await signExpandedInventoryAttestation(claims, f.keys.privateKey),
      ),
    ).toBeNull()
    expect(f.consumes()).toBe(0)
  })

  it('atomically permits one parallel activation and rejects duplicate/replacement/reconnect', async () => {
    const f = await fixture()
    const results = await Promise.all([f.authenticate(), f.authenticate()])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(f.consumes()).toBe(1)
    expect(await f.authenticate()).toBeNull()
    const replacement = await signExpandedInventoryAttestation(
      { ...f.claims, attestation_id: randomUUID() },
      f.keys.privateKey,
    )
    expect(await f.authenticate(replacement)).toBeNull()
    const active = results.find(Boolean)!,
      state = f.current()!
    f.setState(null)
    expect(active.isCurrent()).toBe(false)
    f.setState(state)
    expect(active.isCurrent()).toBe(false)
    expect(await f.authenticate()).toBeNull()
  })

  it('requires trusted atomic consumption and burns failed activation', async () => {
    const f = await fixture(),
      state = f.current()!
    f.setState({ ...state, consumeChallenge: () => false })
    expect(await f.authenticate()).toBeNull()
    f.setState(state)
    expect(await f.authenticate()).toBeNull()
  })

  it.each(
    [1, 2, 3].flatMap((boundary) =>
      ['revocation', 'epoch', 'pin', 'challenge', 'clock'].map((loss) => ({
        boundary,
        loss,
      })),
    ),
  )('rechecks $loss after await $boundary', async ({ boundary, loss }) => {
    const f = await fixture()
    const originalDigest = crypto.subtle.digest.bind(crypto.subtle)
    const originalVerify = crypto.subtle.verify.bind(crypto.subtle)
    let count = 0
    const revoke = () => {
      if (++count !== boundary) return
      const state = f.current()!
      if (loss === 'revocation') f.setState(null)
      if (loss === 'epoch')
        f.setState({
          ...state,
          context: { ...state.context, service_epoch: randomUUID() },
        })
      if (loss === 'pin')
        f.setState({ ...state, pin: { ...state.pin, key_id: 'replaced' } })
      if (loss === 'challenge')
        f.setState({
          ...state,
          challenge: Object.freeze({ ...state.challenge }),
        })
      if (loss === 'clock') f.setClock(null)
    }
    const digestSpy = vi
      .spyOn(crypto.subtle, 'digest')
      .mockImplementation(async (...args) => {
        const result = await originalDigest(...args)
        revoke()
        return result
      })
    const verifySpy = vi
      .spyOn(crypto.subtle, 'verify')
      .mockImplementation(async (...args) => {
        const result = await originalVerify(...args)
        revoke()
        return result
      })
    try {
      expect(await f.authenticate()).toBeNull()
      expect(f.consumes()).toBe(0)
    } finally {
      digestSpy.mockRestore()
      verifySpy.mockRestore()
    }
  })

  it.each([
    'epoch',
    'revision',
    'pin',
    'admission',
    'revalidation',
    'rollback_wall',
    'rollback_mono',
    'expiry',
    'uncertain',
  ])('permanently latches %s loss before emission', async (kind) => {
    const f = await fixture(),
      result = (await f.authenticate())!,
      state = f.current()!
    expect(result.isCurrent()).toBe(true)
    if (kind === 'epoch')
      f.setState({
        ...state,
        context: { ...state.context, service_epoch: randomUUID() },
      })
    if (kind === 'revision')
      f.setState({
        ...state,
        context: { ...state.context, configuration_revision: 2 },
      })
    if (kind === 'pin')
      f.setState({ ...state, pin: { ...state.pin, key_id: 'replacement' } })
    if (kind === 'admission' || kind === 'revalidation') f.setState(null)
    if (kind === 'rollback_wall') f.setClock({ wall: 999, monotonic: 50 })
    if (kind === 'rollback_mono') f.setClock({ wall: 1000, monotonic: 49 })
    if (kind === 'expiry') f.setClock({ wall: 31000, monotonic: 30050 })
    if (kind === 'uncertain') f.setClock(null)
    expect(result.isCurrent()).toBe(false)
    f.setState(state)
    f.setClock({ wall: 1000, monotonic: 50 })
    expect(result.isCurrent()).toBe(false)
  })

  it.each([
    'admitted',
    'expanded_revalidation_current',
    'invalidated',
  ] as const)(
    'refuses local %s loss even when the callback remains present',
    async (field) => {
      const f = await fixture()
      Reflect.set(f.current()!.context, field, field === 'invalidated')
      expect(await f.authenticate()).toBeNull()
      expect(f.consumes()).toBe(0)
    },
  )

  it('rejects mutable challenge records and invalidates during atomic activation', async () => {
    const f = await fixture(),
      state = f.current()!
    f.setState({ ...state, challenge: { ...state.challenge } })
    expect(await f.authenticate()).toBeNull()
    expect(f.consumes()).toBe(0)
    f.setState({
      ...state,
      consumeChallenge: () => {
        f.setState(null)
        return true
      },
    })
    expect(await f.authenticate()).toBeNull()
    f.setState(state)
    expect(await f.authenticate()).toBeNull()
  })

  it('uses remaining original lifetime, and consumes the challenge before its own deadline', async () => {
    const f = await fixture()
    f.setClock({ wall: 10000, monotonic: 9050 })
    const result = (await f.authenticate())!
    f.setClock({ wall: 11000, monotonic: 10050 })
    expect(result.isCurrent()).toBe(true)
    f.setClock({ wall: 30999, monotonic: 30050 })
    expect(result.isCurrent()).toBe(false)
  })
})
