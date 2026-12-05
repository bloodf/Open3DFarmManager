// SPDX-License-Identifier: AGPL-3.0-or-later
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import type { Sql } from 'postgres'
import { describe, expect, it, vi } from 'vitest'
import { PostgresSignallingAuthorization } from '../../apps/farm/server/storage/postgres-signalling-authorization.ts'
import { connectorKeyBinding } from '../../apps/farm/server/utils/connector-credentials.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import { RtcSessionBindingV2 } from '../../packages/farm-protocol/src/rtc-session-binding.ts'
import { signExpandedInventoryServiceProof } from '../../packages/farm-protocol/src/expanded-inventory-service.ts'
import {
  EXPANDED_INVENTORY_PURPOSE,
  decodeExpandedInventoryAttestation,
  verifyExpandedInventoryAttestation,
} from '../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import { encodeExpandedInventoryKeyMetadata } from '../../packages/farm-protocol/src/expanded-inventory-key-metadata.ts'
import {
  createInventoryServiceChallengeManager,
  type InventoryServiceAdmission,
  type VerifiedInventoryServiceProof,
} from '../../apps/farm/server/utils/inventory-service-challenge-manager.ts'
import { createSpoolReadAttestationIssuer } from '../../apps/farm/server/utils/spool-read-attestation-issuer.ts'

const farmId = '11111111-1111-4111-8111-111111111111'
const agentId = '22222222-2222-4222-8222-222222222222'
const keyId = '33333333-3333-4333-8333-333333333333'
const assignmentId = '44444444-4444-4444-8444-444444444444'
const jti = '55555555-5555-4555-8555-555555555555'
const scope = { sessionRecordId: 'session', farmId, agentId, keyId }
const config = {
  issuer: 'farm',
  origin: 'https://farm.example',
  audience: 'https://farm.example',
  idleTimeoutMs: 1_800_000,
}

async function fixture(role = 'operator') {
  const jwk = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  }).publicKey.export({ format: 'jwk' })
  const browser = await validateBrowserDevicePublicKey({
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
  })
  const connectorKeys = generateKeyPairSync('ed25519')
  const spki = connectorKeys.publicKey
    .export({ format: 'der', type: 'spki' })
    .toString('base64url')
  const connector = await connectorKeyBinding(spki)
  const state = {
    role,
    membershipRevoked: false,
    keyRevoked: false,
    connectorRevoked: false,
    assignmentRevoked: false,
    disabled: false,
    sessionRevoked: false,
    expiresAt: 100_000,
    credentialExpiresAt: 90,
    finalTime: 1_000,
    elapsed: 0,
    jti,
    printerKey: 'printer',
  }
  const sample = { wall: 1000, monotonic: 50 }
  const queries: string[] = []
  let observations = 0
  let committed = false
  // This boundary returns literal rows only. It does not emulate PostgreSQL locks,
  // isolation, constraints or concurrent revocation, and is not PG acceptance.
  const tx = async (parts: TemplateStringsArray, ...values: unknown[]) => {
    const query = parts.join('?')
    queries.push(query)
    if (query.startsWith('SET LOCAL')) return []
    if (query.includes('observe_signalling_session_expiry')) {
      observations++
      if (observations === 2) {
        sample.wall += state.elapsed
        sample.monotonic += state.elapsed
      }
      return [
        {
          observed_at:
            values[0] === scope.sessionRecordId
              ? observations === 1
                ? 1_000
                : state.finalTime
              : null,
        },
      ]
    }
    if (query.includes('FROM farm.session_accounts'))
      return [{ id: 'account', sessionVersion: 1, disabled: state.disabled }]
    if (query.includes('FROM farm.account_sessions'))
      return [
        {
          id: 'session',
          accountId: 'account',
          accountVersion: 1,
          createdAt: 0,
          lastSeenAt: 500,
          absoluteExpiresAt: state.expiresAt,
          revokedAt: state.sessionRevoked ? 800 : null,
        },
      ]
    if (query.includes('FROM farm.memberships'))
      return values[0] === farmId
        ? [
            {
              role: state.role,
              revoked_at: state.membershipRevoked ? 800 : null,
            },
          ]
        : []
    if (query.includes('FROM farm.browser_device_keys'))
      return values[0] === keyId
        ? [
            {
              public_key: browser.publicKey,
              thumbprint: browser.thumbprint,
              status: 'approved',
              revoked_at: state.keyRevoked ? 800 : null,
              approved_at: 500,
            },
          ]
        : []
    if (query.includes('FROM farm.connector_enrollments'))
      return values[0] === agentId
        ? [
            {
              farm_id: farmId,
              public_key_spki: spki,
              fingerprint: connector.fingerprint,
              status: 'approved',
            },
          ]
        : []
    if (query.includes('FROM farm.connector_credentials'))
      return [
        {
          jti: state.jti,
          farm_id: farmId,
          ...connector,
          issuer: config.issuer,
          audience: config.audience,
          issued_at: 0,
          expires_at: state.credentialExpiresAt,
        },
      ]
    if (query.includes('to_regclass')) return [{ allowed: false }]
    if (query.includes('FROM farm.connector_revocations'))
      return state.connectorRevoked ? [{ agent_id: agentId }] : []
    if (query.includes('FROM farm.printer_assignments'))
      return state.assignmentRevoked
        ? []
        : [
            {
              id: assignmentId,
              farm_id: farmId,
              agent_id: agentId,
              printer_key: state.printerKey,
              revoked_at: null,
            },
          ]
    throw new Error(`Unexpected query: ${query}`)
  }
  const sql = {
    begin: async (run: (transaction: typeof tx) => Promise<unknown>) => {
      observations = 0
      const result = await run(tx)
      committed = true
      return result
    },
  } as unknown as Sql
  return {
    reader: new PostgresSignallingAuthorization(sql, config, {
      wall: () => sample.wall,
      monotonic: () => sample.monotonic,
    }),
    state,
    sample,
    connectorKeys,
    spki,
    queries,
    browser,
    connector,
    committed: () => committed,
  }
}

async function issuanceFixture(deadlineMono = 30050, pinExpiry = 31000) {
  const f = await fixture()
  const initial = await f.reader.read(scope)
  if (!initial) throw Error('Expected admission')
  const hash = 'A'.repeat(43)
  const assignments = [{ assignmentId, agentId, printerKey: 'printer' }]
  const { validUntil: _validUntil, ...boundAuthority } = initial.authority
  const binding = RtcSessionBindingV2.parse({
    ...boundAuthority,
    v: 2,
    purpose: 'read-only-rtc',
    transport_id: randomUUID(),
    issued_at: 1000,
    expires_at: 31000,
    commands_enabled: false,
    browser_nonce: hash,
    connector_nonce: hash,
    offer_sha256: hash,
    answer_sha256: hash,
    browser_dtls: Array(32).fill('AB').join(':'),
    connector_dtls: Array(32).fill('CD').join(':'),
  })
  const admission: InventoryServiceAdmission = {
    binding,
    assignments,
    selectedAssignment: assignments[0]!,
    scope,
    authority: {
      ...initial.authority,
      browser_public_key: binding.browser_public_key,
    },
    budget: initial.budget,
    anchor: { ...f.sample },
    deadline: 31000,
    deadlineMono,
  }
  let current: InventoryServiceAdmission | null = admission
  const clock = { sample: () => f.sample }
  const manager = createInventoryServiceChallengeManager({
    current: () => current,
    clock,
    supportHint: 'expanded-inventory-current-service-v1',
  })
  const challenge = await manager.challenge()
  if (!challenge) throw Error('Expected challenge')
  const serviceId = randomUUID(),
    epoch = randomUUID()
  const connectorPrivate = await crypto.subtle.importKey(
    'pkcs8',
    new Uint8Array(
      f.connectorKeys.privateKey.export({ format: 'der', type: 'pkcs8' }),
    ),
    'Ed25519',
    false,
    ['sign'],
  )
  const serviceWire = await signExpandedInventoryServiceProof(
    {
      ...challenge,
      current_service_id: serviceId,
      service_epoch: epoch,
      configuration_revision: 1,
    },
    connectorPrivate,
  )
  const proof = await manager.verify(serviceWire)
  if (!proof) throw Error('Expected verified service proof')
  const keys = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const pin = {
    purpose: EXPANDED_INVENTORY_PURPOSE,
    issuer: 'farm',
    key_id: 'inventory-purpose',
    publicKey: keys.publicKey,
  }
  let metadata = encodeExpandedInventoryKeyMetadata({
    schema: 'open3dfarmmanager.expanded-inventory-purpose-key-metadata',
    v: 1,
    purpose: pin.purpose,
    issuer: pin.issuer,
    key_id: pin.key_id,
    public_key_spki: base64url(
      new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey)),
    ),
    not_before: 0,
    not_after: pinExpiry,
  })
  const loadKey = vi.fn(async () => ({
    status: 'loaded' as const,
    signingKey: keys.privateKey,
    pin,
    publicFingerprint: 'unused-test-metadata',
  }))
  const issuerConfig = {
    enabled: true as const,
    current: () => current,
    currentPin: () => metadata,
    clock,
    reader: f.reader,
    keyConfig: { enabled: true },
    roleObservationMs: 30000,
  }
  const issuer = createSpoolReadAttestationIssuer(issuerConfig, { loadKey })
  f.queries.length = 0
  return {
    ...f,
    issuer,
    issuerConfig,
    proof,
    admission,
    challenge,
    serviceId,
    epoch,
    loadKey,
    pin,
    keys,
    clock,
    revoke: () => {
      current = null
    },
    changePin: () => {
      metadata = metadata.replace('inventory-purpose', 'other-purpose')
    },
  }
}

describe('inactive final inventory attestation issuer', () => {
  it('returns only canonical bounded wire, using final DB role/time and challenge generation', async () => {
    const f = await issuanceFixture()
    f.state.role = 'admin'
    f.state.finalTime = 1100
    f.sample.wall = 1100
    f.sample.monotonic = 150
    const result = await f.issuer.issue(f.proof)
    expect(result.status).toBe('available')
    if (result.status !== 'available') throw Error('Expected wire')
    expect(Object.keys(result)).toEqual(['status', 'wire'])
    expect(Buffer.byteLength(result.wire)).toBeLessThanOrEqual(2048)
    const envelope = decodeExpandedInventoryAttestation(result.wire)
    expect(canonicalize(envelope)).toBe(result.wire)
    expect(envelope.claims).toMatchObject({
      farm_role: 'admin',
      issued_at: 1100,
      expires_at: 11000,
      service_id: f.serviceId,
      observation_generation: f.challenge.challenge_id,
      commands_enabled: false,
    })
    expect(envelope.claims.observation_generation).not.toBe(f.epoch)
    const trusted = {
      pin: f.pin,
      authority: {
        binding: f.admission.binding,
        assignments: f.admission.assignments,
        scope: {
          farmId,
          agentId,
          assignmentId,
          printerKey: 'printer',
          serviceId: f.serviceId,
        },
        farm_role: 'admin' as const,
        observation_generation: f.challenge.challenge_id,
        observed_at: 1100,
        deadlines: {
          session: 31000,
          browser_key: 31000,
          membership: 31000,
          credential: 31000,
          assignment: 31000,
          service: 11000,
          observation: 31100,
          issuer_pin: 31000,
        },
      },
    }
    expect(
      (
        await verifyExpandedInventoryAttestation(
          result.wire,
          () => trusted,
          f.clock,
        )
      )?.isCurrent(),
    ).toBe(true)
    const changed = {
      ...trusted,
      authority: { ...trusted.authority, farm_role: 'operator' as const },
    }
    expect(
      await verifyExpandedInventoryAttestation(
        result.wire,
        () => changed,
        f.clock,
      ),
    ).toBeNull()
    expect(
      await verifyExpandedInventoryAttestation(
        result.wire.replace('admin', 'owner'),
        () => trusted,
        f.clock,
      ),
    ).toBeNull()
    expect(
      f.queries.filter((q) => q.includes('observe_signalling_session_expiry')),
    ).toHaveLength(2)
    expect(f.queries.find((q) => q.includes('farm.memberships'))).toContain(
      'FOR SHARE',
    )
    expect(
      f.queries.find((q) => q.includes('farm.printer_assignments')),
    ).toContain('LIMIT 17')
  })

  it.each(['viewer', 'key', 'jti', 'assignment', 'connector'])(
    'burns the proof on final %s change without returning foreign facts',
    async (kind) => {
      const f = await issuanceFixture()
      if (kind === 'viewer') f.state.role = 'viewer'
      if (kind === 'key') f.state.keyRevoked = true
      if (kind === 'jti') f.state.jti = randomUUID()
      if (kind === 'assignment') f.state.printerKey = 'changed-printer'
      if (kind === 'connector') f.state.connectorRevoked = true
      expect(await f.issuer.issue(f.proof)).toEqual({ status: 'unavailable' })
      expect(f.loadKey).not.toHaveBeenCalled()
      f.state.role = 'operator'
      f.state.keyRevoked = false
      f.state.jti = jti
      f.state.printerKey = 'printer'
      f.state.connectorRevoked = false
      const queries = f.queries.length
      expect(await f.issuer.issue(f.proof)).toEqual({ status: 'unavailable' })
      expect(f.queries).toHaveLength(queries)
    },
  )

  it('consumes synchronously before the first await and refuses concurrent and cross-factory replay', async () => {
    const f = await issuanceFixture()
    const result = f.issuer.issue(f.proof)
    expect(await f.issuer.issue(f.proof)).toEqual({ status: 'unavailable' })
    expect(
      await createSpoolReadAttestationIssuer(f.issuerConfig, {
        loadKey: f.loadKey,
      }).issue(f.proof),
    ).toEqual({ status: 'unavailable' })
    expect((await result).status).toBe('available')
  })

  it('rejects copied tokens, statements and browser roles without SQL or key IO', async () => {
    const f = await issuanceFixture()
    for (const value of [
      { ...f.proof },
      f.proof.statement,
      { serviceId: f.serviceId, farm_role: 'owner' },
    ]) {
      // Deliberately cross the untyped caller boundary. Production accepts only manager tokens.
      expect(
        await f.issuer.issue(value as VerifiedInventoryServiceProof),
      ).toEqual({ status: 'unavailable' })
    }
    expect(f.queries).toEqual([])
    expect(f.loadKey).not.toHaveBeenCalled()
    expect((await f.issuer.issue(f.proof)).status).toBe('available')
  })

  it.each(['expired', 'context', 'pin'])(
    'rechecks %s after loading with no retry',
    async (kind) => {
      const f = await issuanceFixture()
      f.loadKey.mockImplementationOnce(async () => {
        if (kind === 'expired') {
          f.sample.wall = 11000
          f.sample.monotonic = 10050
        }
        if (kind === 'context') f.revoke()
        if (kind === 'pin') f.changePin()
        return {
          status: 'loaded',
          signingKey: f.keys.privateKey,
          pin: f.pin,
          publicFingerprint: 'unused-test-metadata',
        }
      })
      expect(await f.issuer.issue(f.proof)).toEqual({ status: 'unavailable' })
      expect(await f.issuer.issue(f.proof)).toEqual({ status: 'unavailable' })
      expect(f.loadKey).toHaveBeenCalledTimes(1)
    },
  )

  it('preserves original expiry across key awaits and clamps explicit role observation', async () => {
    const f = await issuanceFixture()
    f.issuerConfig.roleObservationMs = 1500
    f.loadKey.mockImplementationOnce(async () => {
      f.sample.wall = 2000
      f.sample.monotonic = 1050
      return {
        status: 'loaded',
        signingKey: f.keys.privateKey,
        pin: f.pin,
        publicFingerprint: 'unused-test-metadata',
      }
    })
    const result = await f.issuer.issue(f.proof)
    if (result.status !== 'available') throw Error('Expected wire')
    expect(
      decodeExpandedInventoryAttestation(result.wire).claims,
    ).toMatchObject({ issued_at: 1000, expires_at: 2500 })
  })

  it('subtracts the final reader aggregate elapsed budget', async () => {
    const f = await issuanceFixture()
    f.state.expiresAt = 5000
    f.state.finalTime = 1500
    f.state.elapsed = 500
    const result = await f.issuer.issue(f.proof)
    if (result.status !== 'available') throw Error('Expected wire')
    expect(
      decodeExpandedInventoryAttestation(result.wire).claims,
    ).toMatchObject({
      issued_at: 1500,
      expires_at: 4500,
    })
  })

  it.each(['digest', 'import', 'sign', 'verify'])(
    'rejects revocation after real crypto %s completes',
    async (step) => {
      const f = await issuanceFixture()
      const revoke = async <T>(result: Promise<T>) => {
        const value = await result
        f.revoke()
        return value
      }
      const digest = crypto.subtle.digest.bind(crypto.subtle)
      const importKey = crypto.subtle.importKey.bind(crypto.subtle)
      const sign = crypto.subtle.sign.bind(crypto.subtle)
      const verify = crypto.subtle.verify.bind(crypto.subtle)
      const spy =
        step === 'digest'
          ? vi
              .spyOn(crypto.subtle, 'digest')
              .mockImplementation((...args) => revoke(digest(...args)))
          : step === 'import'
            ? vi
                .spyOn(crypto.subtle, 'importKey')
                .mockImplementation((...args) => revoke(importKey(...args)))
            : step === 'sign'
              ? vi
                  .spyOn(crypto.subtle, 'sign')
                  .mockImplementation((...args) => revoke(sign(...args)))
              : vi
                  .spyOn(crypto.subtle, 'verify')
                  .mockImplementation((...args) => revoke(verify(...args)))
      try {
        expect(await f.issuer.issue(f.proof)).toEqual({ status: 'unavailable' })
        expect(await f.issuer.issue(f.proof)).toEqual({ status: 'unavailable' })
      } finally {
        spy.mockRestore()
      }
    },
  )

  it('burns a proof when the final read outlives its service challenge', async () => {
    const f = await issuanceFixture()
    f.state.finalTime = 11000
    f.state.elapsed = 10000
    expect(await f.issuer.issue(f.proof)).toEqual({ status: 'unavailable' })
    expect(f.loadKey).not.toHaveBeenCalled()
  })

  it('refuses an unrelated signing key even if its pin labels match', async () => {
    const f = await issuanceFixture()
    const other = await crypto.subtle.generateKey('Ed25519', false, [
      'sign',
      'verify',
    ])
    f.loadKey.mockResolvedValueOnce({
      status: 'loaded',
      signingKey: other.privateKey,
      pin: { ...f.pin, publicKey: other.publicKey },
      publicFingerprint: 'unused-test-metadata',
    })
    expect(await f.issuer.issue(f.proof)).toEqual({ status: 'unavailable' })
    expect(await f.issuer.issue(f.proof)).toEqual({ status: 'unavailable' })
  })

  it.each([
    { contextDeadline: 2050, pinExpiry: 31000, expiresAt: 3000 },
    { contextDeadline: 30050, pinExpiry: 2500, expiresAt: 2500 },
  ])('retains original context and metadata bounds %j', async (bounds) => {
    const f = await issuanceFixture(bounds.contextDeadline, bounds.pinExpiry)
    const result = await f.issuer.issue(f.proof)
    if (result.status !== 'available') throw Error('Expected wire')
    expect(
      decodeExpandedInventoryAttestation(result.wire).claims.expires_at,
    ).toBe(bounds.expiresAt)
  })

  it.each([0, 30001, Number.POSITIVE_INFINITY])(
    'requires an explicit bounded observation interval %s',
    async (interval) => {
      const f = await issuanceFixture()
      f.issuerConfig.roleObservationMs = interval
      expect(await f.issuer.issue(f.proof)).toEqual({ status: 'unavailable' })
      expect(f.queries).toEqual([])
      expect(f.loadKey).not.toHaveBeenCalled()
    },
  )

  it('defaults disabled with zero storage/key/current IO and no wire', async () => {
    const f = await issuanceFixture()
    const current = vi.fn(() => {
      throw Error('Must not read')
    })
    const loadKey = vi.fn(() => {
      throw Error('Must not load')
    })
    expect(await createSpoolReadAttestationIssuer().issue(f.proof)).toEqual({
      status: 'unavailable',
    })
    expect(
      await createSpoolReadAttestationIssuer(
        { enabled: false, ...{ current } },
        { loadKey },
      ).issue(f.proof),
    ).toEqual({ status: 'unavailable' })
    expect(current).not.toHaveBeenCalled()
    expect(loadKey).not.toHaveBeenCalled()
    expect(f.queries).toEqual([])
    expect((await f.issuer.issue(f.proof)).status).toBe('available')
  })
})
