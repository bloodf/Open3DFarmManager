// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import { RtcSessionBindingV2 } from '../../packages/farm-protocol/src/rtc-session-binding.ts'
import {
  EXPANDED_INVENTORY_PURPOSE,
  ExpandedInventoryAttestationClaims,
  decodeExpandedInventoryAttestation,
  expandedInventoryBindingDigest,
  signExpandedInventoryAttestation,
  verifyExpandedInventoryAttestation,
  type ExpandedInventoryCurrentAuthority,
  type ExpandedInventoryTrustedState,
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
  const authority: ExpandedInventoryCurrentAuthority = {
    binding,
    assignments,
    scope: {
      farmId,
      agentId,
      assignmentId,
      printerKey: 'printer-one',
      serviceId: randomUUID(),
    },
    farm_role: 'operator',
    observation_generation: randomUUID(),
    observed_at: 1000,
    deadlines: {
      session: 31_000,
      browser_key: 31_000,
      membership: 31_000,
      credential: 31_000,
      assignment: 31_000,
      service: 31_000,
      observation: 31_000,
      issuer_pin: 31_000,
    },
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
    service_id: authority.scope.serviceId,
    observation_generation: authority.observation_generation,
  })
  let state: ExpandedInventoryTrustedState | null = {
    authority,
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
    authority,
    claims,
    wire,
    current: () => state,
    setState(value: ExpandedInventoryTrustedState | null) {
      state = value
    },
    setClock(value: typeof sample) {
      sample = value
    },
    clock: { sample: () => sample },
  }
}

describe('inactive expanded inventory purpose attestation', () => {
  it('signs literal claims and verifies each eligible current role with real Ed25519', async () => {
    const f = await fixture()
    for (const farm_role of ['operator', 'admin', 'owner'] as const) {
      const state = f.current()!
      f.setState({ ...state, authority: { ...f.authority, farm_role } })
      const wire = await signExpandedInventoryAttestation(
        { ...f.claims, farm_role },
        f.keys.privateKey,
      )
      const verified = await verifyExpandedInventoryAttestation(
        wire,
        f.current,
        f.clock,
      )
      expect(verified?.claims.farm_role).toBe(farm_role)
      expect(verified?.claims.commands_enabled).toBe(false)
      expect(verified?.isCurrent()).toBe(true)
    }
    expect(new TextEncoder().encode(f.wire).length).toBeLessThanOrEqual(2048)
  })

  it('interoperates with literal purpose-separated bytes, independently of signing helper', async () => {
    const f = await fixture()
    const literal = new TextEncoder().encode(
      'Open3DFarmManager/expanded-inventory-current-role/v1\0' +
        canonicalize(f.claims),
    )
    const signature = base64url(
      new Uint8Array(
        await crypto.subtle.sign('Ed25519', f.keys.privateKey, literal),
      ),
    )
    const wire = canonicalize({ claims: f.claims, signature })
    expect(
      (
        await verifyExpandedInventoryAttestation(wire, f.current, f.clock)
      )?.isCurrent(),
    ).toBe(true)
    expect(f.wire).toBe(wire)
    const expectedDigest = base64url(
      new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(canonicalize(f.authority.binding)),
        ),
      ),
    )
    expect(f.claims.binding_digest).toBe(expectedDigest)
  })

  it('rejects strict fields, unknown roles, command grants, duplicate keys and oversized UTF8', async () => {
    const f = await fixture()
    for (const change of [
      { farm_role: 'viewer' },
      { farm_role: 'unknown' },
      { commands_enabled: true },
      { purpose: 'api-command' },
      { url: 'https://upstream.example' },
      { expires_at: 31_001 },
      { expires_at: 1000 },
    ]) {
      await expect(
        signExpandedInventoryAttestation(
          { ...f.claims, ...change },
          f.keys.privateKey,
        ),
      ).rejects.toThrow()
    }
    for (const wire of [
      f.wire.replace('"v":1', '"v":1,"v":1'),
      f.wire.replace('"issuer":', '"issuer":"duplicate","iss\\u0075er":'),
      canonicalize({
        ...decodeExpandedInventoryAttestation(f.wire),
        extra: false,
      }),
      ' '.repeat(2049),
      'é'.repeat(1025),
      ' ' + f.wire,
    ]) {
      expect(() => decodeExpandedInventoryAttestation(wire)).toThrow()
      expect(
        await verifyExpandedInventoryAttestation(wire, f.current, f.clock),
      ).toBeNull()
    }
  })

  it('rejects invalid signatures, wrong issuer/key and cross-purpose signed bytes', async () => {
    const f = await fixture()
    const other = await crypto.subtle.generateKey('Ed25519', false, [
      'sign',
      'verify',
    ])
    const signed = async (bytes: Uint8Array<ArrayBuffer>) =>
      canonicalize({
        claims: f.claims,
        signature: base64url(
          new Uint8Array(
            await crypto.subtle.sign('Ed25519', f.keys.privateKey, bytes),
          ),
        ),
      })
    const crossPurpose = await signed(
      new TextEncoder().encode(
        'Open3DFarmManager/api-command/v1\0' + canonicalize(f.claims),
      ),
    )
    const invalid = canonicalize({
      ...decodeExpandedInventoryAttestation(f.wire),
      signature: 'A'.repeat(86),
    })
    for (const wire of [
      crossPurpose,
      invalid,
      await signExpandedInventoryAttestation(f.claims, other.privateKey),
      await signExpandedInventoryAttestation(
        { ...f.claims, issuer: 'other' },
        f.keys.privateKey,
      ),
      await signExpandedInventoryAttestation(
        { ...f.claims, key_id: 'other' },
        f.keys.privateKey,
      ),
    ])
      expect(
        await verifyExpandedInventoryAttestation(wire, f.current, f.clock),
      ).toBeNull()
    const state = f.current()!
    // Runtime validation must reject a purpose pin arriving from an untyped integration.
    Reflect.set(state.pin, 'purpose', 'api-command')
    expect(
      await verifyExpandedInventoryAttestation(f.wire, f.current, f.clock),
    ).toBeNull()
  })

  it('binds every claim and the complete canonical v2 binding', async () => {
    const f = await fixture()
    const changes = {
      account_id: 'other-account',
      browser_key_id: randomUUID(),
      browser_thumbprint: 'B'.repeat(42) + 'A',
      farm_id: randomUUID(),
      agent_id: randomUUID(),
      credential_jti: randomUUID(),
      connector_fingerprint: 'SHA256:' + 'B'.repeat(42) + 'A',
      transport_id: randomUUID(),
      assignment_id: randomUUID(),
      printer_key: 'other-printer',
      service_id: randomUUID(),
      observation_generation: randomUUID(),
      binding_digest: 'B'.repeat(42) + 'A',
      farm_role: 'owner',
    }
    for (const [key, value] of Object.entries(changes)) {
      const wire = await signExpandedInventoryAttestation(
        { ...f.claims, [key]: value },
        f.keys.privateKey,
      )
      expect(
        await verifyExpandedInventoryAttestation(wire, f.current, f.clock),
        key,
      ).toBeNull()
    }
    for (const [key, value] of Object.entries({
      origin: 'https://other.example',
      audience: 'https://other.example',
      browser_nonce: 'B'.repeat(42) + 'A',
      connector_nonce: 'B'.repeat(42) + 'A',
      offer_sha256: 'B'.repeat(42) + 'A',
      answer_sha256: 'B'.repeat(42) + 'A',
      camera_printer_id: randomUUID(),
      browser_public_key: {
        ...f.authority.binding.browser_public_key,
        x: 'B'.repeat(42) + 'A',
      },
      browser_dtls: Array(32).fill('EF').join(':'),
      connector_dtls: Array(32).fill('EF').join(':'),
    })) {
      f.setState({
        ...f.current()!,
        authority: {
          ...f.authority,
          binding: { ...f.authority.binding, [key]: value },
        },
      })
      expect(
        await verifyExpandedInventoryAttestation(f.wire, f.current, f.clock),
        key,
      ).toBeNull()
    }
  })

  it('requires current assignment membership and exact local farm/agent/service scope', async () => {
    const f = await fixture(),
      original = f.current()!
    for (const authority of [
      {
        ...f.authority,
        assignments: [
          { ...f.authority.assignments[0]!, printerKey: 'substitution' },
        ],
      },
      { ...f.authority, scope: { ...f.authority.scope, farmId: randomUUID() } },
      {
        ...f.authority,
        scope: { ...f.authority.scope, agentId: randomUUID() },
      },
      {
        ...f.authority,
        scope: { ...f.authority.scope, serviceId: randomUUID() },
      },
      { ...f.authority, observed_at: 1001 },
      { ...f.authority, binding: { ...f.authority.binding, issued_at: 1001 } },
    ]) {
      f.setState({ ...original, authority })
      expect(
        await verifyExpandedInventoryAttestation(f.wire, f.current, f.clock),
      ).toBeNull()
    }
  })

  it('caps expiry at every current authority deadline and binding expiry', async () => {
    const f = await fixture(),
      original = f.current()!
    for (const key of Object.keys(f.authority.deadlines)) {
      f.setState({
        ...original,
        authority: {
          ...f.authority,
          deadlines: { ...f.authority.deadlines, [key]: 30_999 },
        },
      })
      expect(
        await verifyExpandedInventoryAttestation(f.wire, f.current, f.clock),
        key,
      ).toBeNull()
    }
    f.setState({
      ...original,
      authority: {
        ...f.authority,
        binding: { ...f.authority.binding, expires_at: 30_999 },
      },
    })
    const wire = await signExpandedInventoryAttestation(
      {
        ...f.claims,
        binding_digest: await expandedInventoryBindingDigest(
          f.current()!.authority.binding,
        ),
      },
      f.keys.privateKey,
    )
    expect(
      await verifyExpandedInventoryAttestation(wire, f.current, f.clock),
    ).toBeNull()
  })

  it('rejects future issue, expired replay, uncertain and invalid clocks', async () => {
    const f = await fixture()
    for (const sample of [
      null,
      { wall: 999, monotonic: 1 },
      { wall: 31_000, monotonic: 1 },
      { wall: NaN, monotonic: 1 },
      { wall: 1000, monotonic: Infinity },
      { wall: 1000, monotonic: -1 },
    ]) {
      f.setClock(sample)
      expect(
        await verifyExpandedInventoryAttestation(f.wire, f.current, f.clock),
      ).toBeNull()
    }
  })

  it('checks both clocks and latches revocation without renewal', async () => {
    for (const next of [
      { wall: 31_000, monotonic: 51 },
      { wall: 1000, monotonic: 30_050 },
      { wall: 999, monotonic: 51 },
      { wall: 1001, monotonic: 49 },
    ]) {
      const f = await fixture()
      const verified = await verifyExpandedInventoryAttestation(
        f.wire,
        f.current,
        f.clock,
      )
      expect(verified?.isCurrent()).toBe(true)
      f.setClock(next)
      expect(verified?.isCurrent()).toBe(false)
      f.setClock({ wall: 1000, monotonic: 50 })
      expect(verified?.isCurrent()).toBe(false)
    }
    const f = await fixture(),
      original = f.current()
    const verified = await verifyExpandedInventoryAttestation(
      f.wire,
      f.current,
      f.clock,
    )
    f.setState(null)
    expect(verified?.isCurrent()).toBe(false)
    f.setState(original)
    expect(verified?.isCurrent()).toBe(false)
  })

  it('rechecks authority and clock after asynchronous verification', async () => {
    const f = await fixture()
    let calls = 0
    const current = () => (++calls === 1 ? f.current() : null)
    expect(
      await verifyExpandedInventoryAttestation(f.wire, current, f.clock),
    ).toBeNull()
    let samples = 0
    expect(
      await verifyExpandedInventoryAttestation(f.wire, f.current, {
        sample: () =>
          ++samples === 1
            ? { wall: 1000, monotonic: 50 }
            : { wall: 31_000, monotonic: 51 },
      }),
    ).toBeNull()
  })
  it('rejects revoked or replaced trusted state, including mutated purpose pins', async () => {
    for (const change of [
      'role',
      'generation',
      'service',
      'key',
      'issuer',
      'key-id',
      'purpose',
    ] as const) {
      const f = await fixture()
      const verified = await verifyExpandedInventoryAttestation(
        f.wire,
        f.current,
        f.clock,
      )
      expect(verified?.isCurrent()).toBe(true)
      const state = f.current()!
      switch (change) {
        case 'role':
          Reflect.set(state.authority, 'farm_role', 'viewer')
          break
        case 'generation':
          state.authority.observation_generation = randomUUID()
          break
        case 'service':
          state.authority.scope.serviceId = randomUUID()
          break
        case 'key': {
          const other = await crypto.subtle.generateKey('Ed25519', false, [
            'sign',
            'verify',
          ])
          Reflect.set(state.pin, 'publicKey', other.publicKey)
          break
        }
        case 'issuer':
          Reflect.set(state.pin, 'issuer', 'other')
          break
        case 'key-id':
          Reflect.set(state.pin, 'key_id', 'other')
          break
        case 'purpose':
          Reflect.set(state.pin, 'purpose', 'pairing')
          break
      }
      expect(verified?.isCurrent(), change).toBe(false)
      expect(
        await verifyExpandedInventoryAttestation(f.wire, f.current, f.clock),
        change,
      ).toBeNull()
    }
  })

  it('bounds the signed envelope and rejects unsuitable signing keys', async () => {
    const f = await fixture()
    await expect(
      signExpandedInventoryAttestation(
        {
          ...f.claims,
          issuer: 'i'.repeat(128),
          key_id: 'k'.repeat(128),
          account_id: 'a'.repeat(128),
          printer_key: '\u0001'.repeat(128),
        },
        f.keys.privateKey,
      ),
    ).rejects.toThrow()
    await expect(
      signExpandedInventoryAttestation(f.claims, f.keys.publicKey),
    ).rejects.toThrow()
    const wrong = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    )
    await expect(
      signExpandedInventoryAttestation(f.claims, wrong.privateKey),
    ).rejects.toThrow()
    const extractable = await crypto.subtle.generateKey('Ed25519', true, [
      'sign',
      'verify',
    ])
    await expect(
      signExpandedInventoryAttestation(f.claims, extractable.privateKey),
    ).rejects.toThrow()
  })
})
