// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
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

import { expandedRfidSuggestions } from '../../packages/connector/src/runtime/expanded-rfid-suggestions.ts'
import type { RfidOfferProposal } from '../../packages/connector/src/runtime/rfid-offer-provider.ts'

it('gates literal projected offers on the current trusted observation and scope', async () => {
  const f = await fixture()
  const observation = await f.authenticate()
  const local = f.current()!
  const { scope } = local.context
  const service = {
    ...scope,
    epoch: local.context.service_epoch,
    configurationRevision: 1,
    isCurrent: async () => true,
  }
  const row = {
    spoolId: 137,
    name: 'PLA',
    material: 'PLA',
    colorHex: 'ffffff',
    remainingGrams: 120,
    location: null,
    archived: false,
  }
  const make = (slot: string): RfidOfferProposal => ({
    offerId: randomUUID(),
    result: {
      kind: 'offer',
      scope: {
        farmId: scope.farmId,
        agentId: scope.agentId,
        assignmentId: scope.assignmentId,
        printerKey: scope.printerKey,
      },
      serviceId: scope.serviceId,
      viewGeneration: 4,
      slot,
      spoolId: 137,
      observedAt: 1000,
      inventoryObservedAt: 1000,
      evidence: [
        { field: 'tag_uid', literal: 'secret', canonical: ['SECRET'] },
      ],
    },
    row,
  })
  let proposals = [make('ams:0:1')]
  const input = {
    observation,
    localCurrent: f.current,
    service,
    currentService: async () => service,
    view: { generation: 4, isCurrent: () => true, snapshot: () => proposals },
  }
  const before = structuredClone(proposals)
  const sign = vi.spyOn(crypto.subtle, 'sign')
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
  expect(await expandedRfidSuggestions(input)).toEqual({
    offers: [
      {
        offerId: proposals[0]!.offerId,
        assignmentId: scope.assignmentId,
        printerKey: scope.printerKey,
        slot: 'ams:0:1',
        observedAt: 1000,
        row,
      },
    ],
    truncated: false,
  })
  expect(proposals).toEqual(before)
  expect(sign).not.toHaveBeenCalled()
  expect(fetchSpy).not.toHaveBeenCalled()
  sign.mockRestore()
  fetchSpy.mockRestore()
  expect(
    await expandedRfidSuggestions({
      ...input,
      currentService: async () => ({
        ...service,
        isCurrent: async () => false,
      }),
    }),
  ).toEqual({ offers: [], truncated: false })
  expect(
    await expandedRfidSuggestions({ ...input, observation: null }),
  ).toEqual({ offers: [], truncated: false })
  expect(
    await expandedRfidSuggestions({
      ...input,
      observation: await f.authenticate('ACK'),
    }),
  ).toEqual({ offers: [], truncated: false })
  for (const farm_role of ['viewer', 'unknown']) {
    await expect(
      signExpandedInventoryAttestation(
        { ...f.claims, farm_role },
        f.keys.privateKey,
      ),
    ).rejects.toThrow()
  }
  expect(
    await expandedRfidSuggestions({
      ...input,
      view: { ...input.view, generation: 5 },
    }),
  ).toEqual({ offers: [], truncated: false })
  proposals = [make('ams:0:1'), make('ams:0:2'), make('ams:0:3')]
  expect((await expandedRfidSuggestions(input)).offers).toHaveLength(2)
  expect((await expandedRfidSuggestions(input)).truncated).toBe(true)
  const foreign = make('ams:0:4')
  proposals = [
    {
      ...foreign,
      result: {
        ...foreign.result,
        scope: { ...foreign.result.scope, assignmentId: randomUUID() },
      },
    },
    make('ams:0:1'),
  ]
  expect(
    (await expandedRfidSuggestions(input)).offers.map((offer) => offer.slot),
  ).toEqual(['ams:0:1'])
  for (const result of [
    {
      ...foreign.result,
      scope: { ...foreign.result.scope, printerKey: 'another-printer' },
    },
    { ...foreign.result, serviceId: randomUUID() },
  ]) {
    proposals = [{ ...foreign, result }]
    expect(await expandedRfidSuggestions(input)).toEqual({
      offers: [],
      truncated: false,
    })
  }
  proposals = [{ ...foreign, result: { ...foreign.result, slot: '__proto__' } }]
  expect(await expandedRfidSuggestions(input)).toEqual({
    offers: [],
    truncated: false,
  })
  proposals = [{ ...foreign, row: { ...foreign.row, archived: true } }]
  expect(await expandedRfidSuggestions(input)).toEqual({
    offers: [],
    truncated: false,
  })
  proposals = [{ ...foreign, row: { ...foreign.row, spoolId: 138 } }]
  expect(await expandedRfidSuggestions(input)).toEqual({
    offers: [],
    truncated: false,
  })
  proposals = [make('ams:0:1'), make('ams:0:1')]
  expect(await expandedRfidSuggestions(input)).toEqual({
    offers: [],
    truncated: false,
  })
  proposals = [proposals[0]!, proposals[0]!]
  expect(await expandedRfidSuggestions(input)).toEqual({
    offers: [],
    truncated: false,
  })
  proposals = [make('ams:0:1')]
  f.setClock({ wall: 31000, monotonic: 30050 })
  expect(await expandedRfidSuggestions(input)).toEqual({
    offers: [],
    truncated: false,
  })
})
