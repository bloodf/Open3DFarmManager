// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

import { EventEmitter } from 'node:events'
vi.mock('ws', () => ({
  default: class extends EventEmitter {
    terminate() {}
    ping() {}
  },
}))
import { createSpoolmanProvider } from '../../packages/connector/src/runtime/spoolman-provider.ts'
import { createInventoryReadDispatcher } from '../../packages/connector/src/webrtc/inventory-read-dispatcher.ts'
type SocketFactory = NonNullable<
  NonNullable<
    Parameters<typeof createSpoolmanProvider>[0]['transport']
  >['socket']
>
const { default: WebSocket } = await vi.importMock<{
  default: new (url: string) => ReturnType<SocketFactory>
}>('ws')
afterEach(() => vi.useRealTimers())
async function setup() {
  vi.useFakeTimers()
  vi.setSystemTime(1000)
  const f = await fixture()
  const local = f.current()!
  const scope = local.context.scope
  const socket = new WebSocket('ws://unused')
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      new Response(
        JSON.stringify(
          [1, 2, 3].map((id) => ({ id, filament: { id: 1 }, archived: false })),
        ),
        { headers: { 'content-type': 'application/json' } },
      ),
    )
  const provider = createSpoolmanProvider({
    config: {
      origin: 'http://spoolman.local:8000',
      farmId: scope.farmId,
      serviceId: scope.serviceId,
      limit: 200,
    },
    signal: new AbortController().signal,
    transport: { fetch: fetcher, socket: () => socket, now: () => Date.now() },
  })
  // Bind the authenticated challenge to the real provider epoch before signing.
  const challenge = Object.freeze({
    ...f.challenge,
    service_epoch: provider.epoch,
  })
  const state = {
    ...local,
    context: { ...local.context, service_epoch: provider.epoch },
    challenge,
    consumeChallenge: (record: ExpandedInventoryObservationChallenge) =>
      record === challenge,
  }
  f.setState(state)
  socket.emit('open')
  await vi.advanceTimersByTimeAsync(0)
  let deferred: Promise<boolean> | null = null
  let valid = true
  const service = Object.freeze({
    ...scope,
    epoch: provider.epoch,
    configurationRevision: 1,
    isCurrent: async () => (deferred ? await deferred : valid),
  })
  const emit = vi.fn(),
    close = vi.fn()
  const peer = {}
  const adapter = await createInventoryReadDispatcher({
    attestation: f.wire,
    localCurrent: f.current,
    clock: f.clock,
    provider,
    service,
    currentService: async () => (valid ? service : null),
    port: { emit, close },
    currentPeer: () => peer,
  })
  const request = (cursor: string | null = null) =>
    JSON.stringify({
      v: 1,
      t: 'spool.read',
      ...scope,
      requestId: randomUUID(),
      kind: 'page',
      search: '',
      cursor,
      limit: 2,
    })
  return {
    f,
    service,
    provider,
    socket,
    fetcher,
    adapter,
    emit,
    close,
    request,
    defer: (value: Promise<boolean>) => {
      deferred = value
    },
    invalidate: () => {
      valid = false
    },
  }
}
describe('inactive inventory read dispatcher', () => {
  it('uses complete owned rows and cached cursor through the real provider without fetching', async () => {
    const f = await setup()
    try {
      expect(f.adapter).not.toBeNull()
      await f.adapter!.dispatch(f.request())
      const first = JSON.parse(f.emit.mock.calls[0]![0])
      expect(
        first.result.rows.map((row: { spoolId: number }) => row.spoolId),
      ).toEqual([1, 2])
      await f.adapter!.dispatch(f.request(first.result.nextCursor))
      expect(
        JSON.parse(f.emit.mock.calls[1]![0]).result.rows.map(
          (row: { spoolId: number }) => row.spoolId,
        ),
      ).toEqual([3])
      expect(f.fetcher).toHaveBeenCalledTimes(1)
    } finally {
      f.adapter?.close()
      f.provider.close()
      await f.provider.done
    }
  })
  it.each(['service', 'provider', 'consumer', 'generation'] as const)(
    'revokes cached pages on %s loss',
    async (loss) => {
      const f = await setup()
      try {
        await f.adapter!.dispatch(f.request())
        const cursor = JSON.parse(f.emit.mock.calls[0]![0]).result.nextCursor
        if (loss === 'generation')
          f.socket.emit(
            'message',
            Buffer.from(
              JSON.stringify({
                type: 'updated',
                resource: 'spool',
                date: 'now',
                payload: { id: 1 },
              }),
            ),
            false,
          )
        if (loss === 'service') f.invalidate()
        if (loss === 'provider') f.provider.close()
        if (loss === 'consumer') f.adapter!.close()
        await f.adapter!.dispatch(f.request(cursor))
        expect(f.emit).toHaveBeenCalledTimes(1)
        expect(f.close).toHaveBeenCalledTimes(1)
        expect(f.fetcher).toHaveBeenCalledTimes(1)
      } finally {
        f.adapter?.close()
        f.provider.close()
        await f.provider.done
      }
    },
  )
  it('closes an idle port at original authorization expiry', async () => {
    const f = await setup()
    try {
      await vi.advanceTimersByTimeAsync(30000)
      expect(f.close).toHaveBeenCalledTimes(1)
      expect(f.emit).not.toHaveBeenCalled()
    } finally {
      f.adapter?.close()
      f.provider.close()
      await f.provider.done
    }
  })
  it('closes deferred validation within five seconds and suppresses late emission', async () => {
    const f = await setup()
    let resolve!: (value: boolean) => void
    f.defer(
      new Promise<boolean>((done) => {
        resolve = done
      }),
    )
    const pending = f.adapter!.dispatch(f.request())
    await vi.advanceTimersByTimeAsync(5000)
    await pending
    expect(f.close).toHaveBeenCalledTimes(1)
    resolve(true)
    await Promise.resolve()
    expect(f.emit).not.toHaveBeenCalled()
    f.provider.close()
    await f.provider.done
  })
  it.each(['scope', 'replay'] as const)(
    'closes on %s mismatch',
    async (kind) => {
      const f = await setup()
      try {
        const request = f.request()
        await f.adapter!.dispatch(request)
        await f.adapter!.dispatch(
          kind === 'replay'
            ? request
            : JSON.stringify({
                ...JSON.parse(f.request()),
                farmId: randomUUID(),
              }),
        )
        expect(f.close).toHaveBeenCalledTimes(1)
        expect(f.emit).toHaveBeenCalledTimes(1)
      } finally {
        f.adapter?.close()
        f.provider.close()
        await f.provider.done
      }
    },
  )
  it('keeps two authenticated flows isolated', async () => {
    const first = await setup()
    const second = await setup()
    try {
      await first.adapter!.dispatch(first.request())
      await second.adapter!.dispatch(second.request())
      first.adapter!.close()
      await second.adapter!.dispatch(second.request())
      expect(first.emit).toHaveBeenCalledTimes(1)
      expect(second.emit).toHaveBeenCalledTimes(2)
      expect(second.close).not.toHaveBeenCalled()
    } finally {
      first.adapter?.close()
      second.adapter?.close()
      first.provider.close()
      second.provider.close()
      await Promise.all([first.provider.done, second.provider.done])
    }
  })
  it('rejects a signed viewer role without treating protocol acknowledgement as authority', async () => {
    const f = await setup()
    try {
      const claims = { ...f.f.claims, farm_role: 'viewer' }
      const signature = base64url(
        new Uint8Array(
          await crypto.subtle.sign(
            'Ed25519',
            f.f.keys.privateKey,
            new TextEncoder().encode(
              'Open3DFarmManager/expanded-inventory-current-role/v1\0' +
                canonicalize(claims),
            ),
          ),
        ),
      )
      expect(
        await createInventoryReadDispatcher({
          attestation: canonicalize({ claims, signature }),
          localCurrent: f.f.current,
          clock: f.f.clock,
          provider: f.provider,
          service: f.service,
          currentService: async () => f.service,
          port: { emit: f.emit, close: f.close },
          currentPeer: () => ({}),
        }),
      ).toBeNull()
      expect(f.emit).not.toHaveBeenCalled()
    } finally {
      f.adapter?.close()
      f.provider.close()
      await f.provider.done
    }
  })
  it('rejects structural observations and serialized rows as attestations', async () => {
    const f = await setup()
    try {
      for (const attestation of [
        { claims: f.f.claims, isCurrent: () => true },
        [],
        f.provider.snapshot(),
      ]) {
        expect(
          await createInventoryReadDispatcher({
            attestation,
            localCurrent: f.f.current,
            clock: f.f.clock,
            provider: f.provider,
            service: f.service,
            currentService: async () => null,
            port: { emit: f.emit, close: f.close },
            currentPeer: () => ({}),
          }),
        ).toBeNull()
      }
    } finally {
      f.adapter?.close()
      f.provider.close()
      await f.provider.done
    }
  })
})
