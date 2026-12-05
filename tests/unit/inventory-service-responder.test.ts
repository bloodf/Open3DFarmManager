// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { afterEach, expect, test, vi } from 'vitest'
vi.mock('ws', () => ({
  default: class extends EventEmitter {
    terminate() {}
    ping() {}
  },
}))
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import { RtcSessionBindingV2 } from '../../packages/farm-protocol/src/rtc-session-binding.ts'
import { expandedInventoryBindingDigest } from '../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import {
  decodeExpandedInventoryServiceProof,
  encodeExpandedInventoryServiceChallenge,
  verifyExpandedInventoryServiceProof,
} from '../../packages/farm-protocol/src/expanded-inventory-service.ts'
import { createSpoolmanProvider } from '../../packages/connector/src/runtime/spoolman-provider.ts'
import {
  createInventoryServiceObservationSource,
  type InventoryServiceRuntime,
} from '../../packages/connector/src/runtime/inventory-service-observation.ts'
import {
  createInventoryServiceResponder,
  type InventoryServiceResponderContext,
} from '../../packages/connector/src/webrtc/inventory-service-responder.ts'
import { createSpoolInventoryReadSession } from '../../packages/connector/src/spoolman/inventory-read-session.ts'

const hash = 'A'.repeat(43)
type Provider = ReturnType<typeof createSpoolmanProvider>
type SocketFactory = NonNullable<
  NonNullable<
    Parameters<typeof createSpoolmanProvider>[0]['transport']
  >['socket']
>
const { default: WebSocket } = await vi.importMock<{
  default: new (url: string) => ReturnType<SocketFactory>
}>('ws')
const providers: Provider[] = []
const responders: ReturnType<typeof createInventoryServiceResponder>[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const responder of responders.splice(0)) responder.close()
  for (const provider of providers.splice(0)) {
    provider.close()
    await provider.done
  }
  vi.useRealTimers()
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
async function fixture() {
  vi.useFakeTimers()
  const keys = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const farmId = randomUUID()
  const agentId = randomUUID()
  const serviceId = randomUUID()
  const assignments = [
    { assignmentId: randomUUID(), agentId, printerKey: 'printer-one' },
  ]
  const selected = assignments[0]!
  const set = await assignmentSetDigest({ farmId, agentId }, assignments)
  const spki = new Uint8Array(
    await crypto.subtle.exportKey('spki', keys.publicKey),
  )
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
    connector_public_key_spki: base64url(spki),
    connector_fingerprint:
      'SHA256:' +
      base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', spki))),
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
    assignment_id: selected.assignmentId,
    printer_key: selected.printerKey,
    challenge_id: randomUUID(),
    nonce: base64url(crypto.getRandomValues(new Uint8Array(32))),
    issued_at: 1000,
    expires_at: 11_000,
  }
  const config = {
    origin: 'http://spoolman.local:8000',
    farmId,
    serviceId,
    limit: 200,
  }
  const request = vi.fn<typeof fetch>(async () => {
    throw Error('No network permitted')
  })
  const abort = new AbortController()
  function provider() {
    const value = createSpoolmanProvider({
      config,
      signal: abort.signal,
      transport: {
        fetch: request,
        // This controlled socket never opens, so no collection begins.
        socket: () => new WebSocket('ws://unused'),
      },
    })
    providers.push(value)
    return value
  }
  const initialProvider = provider()
  const runtime: InventoryServiceRuntime = {
    farmId,
    agentId,
    configurationRevision: 4,
    collection: { spoolman: config },
    assignments: [
      {
        farm_id: farmId,
        agent_id: agentId,
        assignment_id: selected.assignmentId,
        printer_key: selected.printerKey,
      },
    ],
    provider: initialProvider,
  }
  let active: InventoryServiceRuntime | null = runtime
  const revision = vi.fn<() => number | null | Promise<number | null>>(() => 4)
  const source = createInventoryServiceObservationSource({
    scope: { farmId, agentId },
    currentRuntime: () => active,
    readDurableRevision: revision,
  })
  let now: { wall: number; monotonic: number } | null = {
    wall: 1000,
    monotonic: 50,
  }
  const clock = { sample: () => now }
  const responder = createInventoryServiceResponder({ source, clock })
  responders.push(responder)
  const context: InventoryServiceResponderContext = {
    binding,
    assignments,
    privateKey: keys.privateKey,
    enrollment: {
      farmId,
      agentId,
      credentialJti: binding.credential_jti,
      fingerprint: binding.connector_fingerprint,
      publicKeySpki: binding.connector_public_key_spki,
      expiresAt: 31_000,
    },
    deadline: { wall: 31_000, monotonic: 30_050 },
  }
  expect(responder.update(context)).toBe(true)
  const wire = encodeExpandedInventoryServiceChallenge(challenge)
  return {
    responder,
    context,
    challenge,
    wire,
    keys,
    clock,
    runtime,
    revision,
    config,
    request,
    initialProvider,
    provider,
    abort,
    setRuntime(value: typeof active) {
      active = value
    },
    setClock(value: typeof now) {
      now = value
    },
  }
}

test('signs only the exact local service with the enrolled key and retains immutable equality evidence', async () => {
  const f = await fixture()
  const response = await f.responder.respond(f.wire)
  expect(response).not.toBeNull()
  const statement = {
    ...f.challenge,
    current_service_id: f.config.serviceId,
    service_epoch: f.initialProvider.epoch,
    configuration_revision: 4,
  }
  expect(decodeExpandedInventoryServiceProof(response!.wire).statement).toEqual(
    statement,
  )
  const signature = base64url(
    new Uint8Array(
      await crypto.subtle.sign(
        'Ed25519',
        f.keys.privateKey,
        new TextEncoder().encode(
          'Open3DFarmManager/expanded-inventory-current-service/v1\0' +
            canonicalize(statement),
        ),
      ),
    ),
  )
  expect(response!.wire).toBe(canonicalize({ statement, signature }))
  expect(
    new TextEncoder().encode(response!.wire).byteLength,
  ).toBeLessThanOrEqual(2048)
  const verified = await verifyExpandedInventoryServiceProof(
    response!.wire,
    () => ({
      binding: f.context.binding,
      assignments: f.context.assignments,
      challenge: f.challenge,
      enrolled_connector_public_key_spki: f.context.enrollment.publicKeySpki,
    }),
    f.clock,
  )
  expect(verified?.isCurrent()).toBe(true)
  const record = await f.responder.pendingRecord(response!.recordHandle)
  expect(record).toEqual(statement)
  expect(Object.isFrozen(record)).toBe(true)
  expect(Object.isFrozen(response)).toBe(true)
  expect(Object.isFrozen(response!.recordHandle)).toBe(true)
  expect(record).not.toHaveProperty('observation_generation')
  expect(f.request).not.toHaveBeenCalled()
  expect(f.initialProvider.snapshot().qualification.kind).toBe('unavailable')
  expect(
    f.initialProvider.consumeCurrent(
      { farmId: f.config.farmId, serviceId: f.config.serviceId },
      () => 'inventory',
    ),
  ).toBeNull()
})

test.each([
  { binding_digest: hash },
  { transport_id: randomUUID() },
  { farm_id: randomUUID() },
  { agent_id: randomUUID() },
  { credential_jti: randomUUID() },
  { connector_fingerprint: 'SHA256:' + hash },
  { assignment_id: randomUUID() },
  { printer_key: 'foreign' },
  { issued_at: 0, expires_at: 10_000 },
  { issued_at: 1001 },
  { expires_at: 11_001 },
  { expires_at: 1000 },
  { nonce: 'A'.repeat(42) },
  { purpose: 'expanded-inventory-current-role' },
  { current: true },
  { current_service_id: randomUUID() },
  { service_epoch: randomUUID() },
  { support: 'expanded-inventory-current-service-v1' },
])('refuses a foreign or unqualified challenge: %j', async (change) => {
  const f = await fixture()
  const sign = vi.spyOn(crypto.subtle, 'sign')
  expect(
    await f.responder.respond(canonicalize({ ...f.challenge, ...change })),
  ).toBeNull()
  expect(sign).not.toHaveBeenCalled()
  expect(f.request).not.toHaveBeenCalled()
})

test.each([' '.repeat(2049), 'é'.repeat(1025), '{', 'null'])(
  'refuses malformed bounded wire',
  async (wire) => {
    const f = await fixture()
    expect(await f.responder.respond(wire)).toBeNull()
  },
)
test('rejects noncanonical and duplicate-key challenges before crypto', async () => {
  const f = await fixture()
  const sign = vi.spyOn(crypto.subtle, 'sign')
  expect(await f.responder.respond(' ' + f.wire)).toBeNull()
  expect(
    await f.responder.respond(f.wire.replace('"v":1', '"v":1,"v":1')),
  ).toBeNull()
  expect(sign).not.toHaveBeenCalled()
})

test('burns ID and nonce before await and across failed, changed and new transports', async () => {
  const f = await fixture()
  const held = deferred<number>()
  f.revision.mockReturnValueOnce(held.promise)
  const pending = f.responder.respond(f.wire)
  expect(await f.responder.respond(f.wire)).toBeNull()
  expect(
    await f.responder.respond(
      canonicalize({ ...f.challenge, challenge_id: randomUUID() }),
    ),
  ).toBeNull()
  expect(
    await f.responder.respond(
      canonicalize({
        ...f.challenge,
        nonce: base64url(crypto.getRandomValues(new Uint8Array(32))),
      }),
    ),
  ).toBeNull()
  f.responder.update(null)
  expect(f.responder.update(f.context)).toBe(true)
  held.resolve(4)
  expect(await pending).toBeNull()
  expect(await f.responder.respond(f.wire)).toBeNull()
  const binding = { ...f.context.binding, transport_id: randomUUID() }
  expect(f.responder.update({ ...f.context, binding })).toBe(true)
  expect(
    await f.responder.respond(
      canonicalize({ ...f.challenge, transport_id: binding.transport_id }),
    ),
  ).toBeNull()
  expect(f.responder.update(f.context)).toBe(true)
  expect(await f.responder.respond(f.wire)).toBeNull()
})

test.each([
  'missing-runtime',
  'missing-provider',
  'missing-config',
  'foreign-farm',
  'foreign-agent',
  'foreign-service',
  'foreign-assignment',
  'foreign-printer',
  'zero-revision',
  'missing-revision',
  'stale-revision',
  'unreadable-revision',
  'closed-provider',
])('refuses actual trusted runtime failure %s and burns it', async (change) => {
  const f = await fixture()
  const r = f.runtime
  switch (change) {
    case 'missing-runtime':
      f.setRuntime(null)
      break
    case 'missing-provider':
      f.setRuntime({ ...r, provider: null })
      break
    case 'missing-config':
      f.setRuntime({ ...r, collection: {} })
      break
    case 'foreign-farm':
      f.setRuntime({ ...r, farmId: randomUUID() })
      break
    case 'foreign-agent':
      f.setRuntime({ ...r, agentId: randomUUID() })
      break
    case 'foreign-service':
      f.setRuntime({
        ...r,
        collection: { spoolman: { ...f.config, serviceId: randomUUID() } },
      })
      break
    case 'foreign-assignment':
      f.setRuntime({ ...r, assignments: [] })
      break
    case 'foreign-printer':
      f.setRuntime({
        ...r,
        assignments: [{ ...r.assignments[0]!, printer_key: 'foreign' }],
      })
      break
    case 'zero-revision':
      f.setRuntime({ ...r, configurationRevision: 0 })
      f.revision.mockReturnValue(0)
      break
    case 'missing-revision':
      f.revision.mockReturnValue(null)
      break
    case 'stale-revision':
      f.revision.mockReturnValue(5)
      break
    case 'unreadable-revision':
      f.revision.mockRejectedValue(Error('unreadable'))
      break
    case 'closed-provider':
      f.initialProvider.close()
      break
  }
  const sign = vi.spyOn(crypto.subtle, 'sign')
  expect(await f.responder.respond(f.wire)).toBeNull()
  expect(sign).not.toHaveBeenCalled()
  f.setRuntime(r)
  f.revision.mockReturnValue(4)
  expect(await f.responder.respond(f.wire)).toBeNull()
  expect(f.request).not.toHaveBeenCalled()
})

test.each([
  'farm',
  'agent',
  'jti',
  'fingerprint',
  'spki',
  'expiry',
  'deadline',
  'v1',
  'public-key',
  'extractable-key',
  'browser-key',
])(
  'requires admitted v2 enrollment and its original deadline: %s',
  async (change) => {
    const f = await fixture()
    const c = f.context
    let next = { ...c, enrollment: { ...c.enrollment } }
    switch (change) {
      case 'farm':
        next.enrollment.farmId = randomUUID()
        break
      case 'agent':
        next.enrollment.agentId = randomUUID()
        break
      case 'jti':
        next.enrollment.credentialJti = randomUUID()
        break
      case 'fingerprint':
        next.enrollment.fingerprint = 'SHA256:' + hash
        break
      case 'spki':
        next.enrollment.publicKeySpki = base64url(new Uint8Array(44))
        break
      case 'expiry':
        next.enrollment.expiresAt = 1000
        break
      case 'deadline':
        next.deadline = { wall: 31_001, monotonic: 30_050 }
        break
      case 'v1':
        expect(
          f.responder.update({ ...c, binding: { ...c.binding, v: 1 } }),
        ).toBe(false)
        expect(await f.responder.respond(f.wire)).toBeNull()
        return
      case 'public-key':
        next.privateKey = f.keys.publicKey
        break
      case 'extractable-key':
        next.privateKey = (
          await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
        ).privateKey
        break
      case 'browser-key':
        next.privateKey = (
          await crypto.subtle.generateKey(
            { name: 'ECDSA', namedCurve: 'P-256' },
            false,
            ['sign', 'verify'],
          )
        ).privateKey
        break
    }
    expect(f.responder.update(next)).toBe(false)
    expect(await f.responder.respond(f.wire)).toBeNull()
  },
)

test('does not emit with another private key, bad fingerprint, or bad assignment commitment', async () => {
  const f = await fixture()
  const other = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  expect(
    f.responder.update({ ...f.context, privateKey: other.privateKey }),
  ).toBe(true)
  expect(await f.responder.respond(f.wire)).toBeNull()
  expect(f.responder.update(f.context)).toBe(true)
  expect(await f.responder.respond(f.wire)).toBeNull()
  for (const kind of ['assignment', 'fingerprint']) {
    const binding = {
      ...f.context.binding,
      transport_id: randomUUID(),
      ...(kind === 'assignment'
        ? { assignment_digest: hash }
        : { connector_fingerprint: 'SHA256:' + hash }),
    }
    expect(
      f.responder.update({
        ...f.context,
        binding,
        enrollment: {
          ...f.context.enrollment,
          fingerprint: binding.connector_fingerprint,
        },
      }),
    ).toBe(true)
    expect(
      await f.responder.respond(
        canonicalize({
          ...f.challenge,
          transport_id: binding.transport_id,
          binding_digest: await expandedInventoryBindingDigest(binding),
          connector_fingerprint: binding.connector_fingerprint,
          challenge_id: randomUUID(),
          nonce: base64url(crypto.getRandomValues(new Uint8Array(32))),
        }),
      ),
    ).toBeNull()
  }
})

test.each([
  { wall: 11_000, monotonic: 50 },
  { wall: 1000, monotonic: 10_050 },
  { wall: 999, monotonic: 51 },
  { wall: 1001, monotonic: 49 },
  { wall: NaN, monotonic: 51 },
  { wall: 1001, monotonic: Infinity },
  null,
])('refuses expiry or uncertain clocks without retry: %j', async (now) => {
  const f = await fixture()
  f.setClock(now)
  expect(await f.responder.respond(f.wire)).toBeNull()
  f.setClock({ wall: 1000, monotonic: 50 })
  expect(await f.responder.respond(f.wire)).toBeNull()
})

test('keeps the original admission deadline even after update and a shorter challenge', async () => {
  const f = await fixture()
  const binding = { ...f.context.binding, transport_id: randomUUID() }
  const next = {
    ...f.context,
    binding,
    deadline: { wall: 5000, monotonic: 4050 },
  }
  expect(f.responder.update(next)).toBe(true)
  const challenge = {
    ...f.challenge,
    transport_id: binding.transport_id,
    binding_digest: await expandedInventoryBindingDigest(binding),
    expires_at: 5000,
  }
  f.setClock({ wall: 1000, monotonic: 4050 })
  expect(await f.responder.respond(canonicalize(challenge))).toBeNull()
  expect(f.responder.update({ ...next, deadline: f.context.deadline })).toBe(
    false,
  )
})

test.each([
  'source',
  'binding-hash',
  'assignment-hash',
  'sign',
  'verify',
  'emit',
])(
  'invalidates deferred %s work on context/key/source change and ABA',
  async (phase) => {
    const f = await fixture()
    const entered = deferred<void>()
    const release = deferred<void>()
    const hold = async () => {
      entered.resolve()
      await release.promise
    }
    if (phase === 'source' || phase === 'emit') {
      let calls = 0
      f.revision.mockImplementation(async () => {
        if (++calls === (phase === 'source' ? 1 : 6)) await hold()
        return 4
      })
    } else if (phase === 'sign') {
      const sign = crypto.subtle.sign.bind(crypto.subtle)
      vi.spyOn(crypto.subtle, 'sign').mockImplementationOnce(
        async (...args) => {
          await hold()
          return sign(...args)
        },
      )
    } else if (phase === 'verify') {
      const verify = crypto.subtle.verify.bind(crypto.subtle)
      vi.spyOn(crypto.subtle, 'verify').mockImplementationOnce(
        async (...args) => {
          await hold()
          return verify(...args)
        },
      )
    } else {
      let calls = 0
      const digest = crypto.subtle.digest.bind(crypto.subtle)
      vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (...args) => {
        if (++calls === (phase === 'binding-hash' ? 1 : 2)) await hold()
        return digest(...args)
      })
    }
    const pending = f.responder.respond(f.wire)
    await entered.promise
    f.responder.update(null)
    f.setRuntime({ ...f.runtime, provider: f.provider() })
    expect(f.responder.update(f.context)).toBe(true)
    f.setRuntime(f.runtime)
    release.resolve()
    expect(await pending).toBeNull()
    expect(await f.responder.respond(f.wire)).toBeNull()
    expect(f.request).not.toHaveBeenCalled()
  },
)

test.each(['revision', 'replacement', 'close', 'abort'])(
  'rechecks actual source after deferred signing and %s',
  async (change) => {
    const f = await fixture()
    const entered = deferred<void>()
    const release = deferred<void>()
    const sign = crypto.subtle.sign.bind(crypto.subtle)
    vi.spyOn(crypto.subtle, 'sign').mockImplementationOnce(async (...args) => {
      entered.resolve()
      await release.promise
      return sign(...args)
    })
    const pending = f.responder.respond(f.wire)
    await entered.promise
    if (change === 'revision') f.revision.mockReturnValue(5)
    if (change === 'replacement')
      f.setRuntime({ ...f.runtime, provider: f.provider() })
    if (change === 'close') f.initialProvider.close()
    if (change === 'abort') f.abort.abort()
    release.resolve()
    expect(await pending).toBeNull()
    f.setRuntime(f.runtime)
    f.revision.mockReturnValue(4)
    expect(await f.responder.respond(f.wire)).toBeNull()
  },
)

test('retained handles cannot survive service replacement, revision changes, or ABA', async () => {
  const f = await fixture()
  const response = await f.responder.respond(f.wire)
  expect(response).not.toBeNull()
  const old = await f.responder.pendingRecord(response!.recordHandle)
  const nextProvider = f.provider()
  f.setRuntime({
    ...f.runtime,
    provider: nextProvider,
    configurationRevision: 5,
  })
  f.revision.mockReturnValue(5)
  expect(await f.responder.pendingRecord(response!.recordHandle)).toBeNull()
  const challenge = {
    ...f.challenge,
    challenge_id: randomUUID(),
    nonce: base64url(crypto.getRandomValues(new Uint8Array(32))),
  }
  const next = await f.responder.respond(canonicalize(challenge))
  expect(next).not.toBeNull()
  const record = await f.responder.pendingRecord(next!.recordHandle)
  expect(record?.current_service_id).toBe(old?.current_service_id)
  expect(record?.service_epoch).toBe(nextProvider.epoch)
  expect(record?.service_epoch).not.toBe(old?.service_epoch)
  expect(record?.configuration_revision).toBe(5)
  f.setRuntime(f.runtime)
  f.revision.mockReturnValue(4)
  expect(await f.responder.pendingRecord(response!.recordHandle)).toBeNull()
  f.responder.close()
  expect(await f.responder.pendingRecord(next!.recordHandle)).toBeNull()
  expect(f.responder.update(f.context)).toBe(false)
})

test('signing failure burns the challenge and cannot affect a normal read session', async () => {
  const f = await fixture()
  const scope = {
    farmId: f.config.farmId,
    agentId: f.context.binding.agent_id,
    assignmentId: f.challenge.assignment_id,
    printerKey: f.challenge.printer_key,
    serviceId: f.config.serviceId,
  }
  const context = {
    ...scope,
    sessionIdentity: 'normal-read',
    viewGeneration: 1,
    providerIdentity: f.initialProvider,
  }
  const session = createSpoolInventoryReadSession({
    context,
    currentContext: () => context,
    observation: () => ({ observedFrom: 1000, observedTo: 1000, items: [] }),
    project: (item) => item,
    clock: { wall: () => 1000, monotonic: () => 50 },
  })
  const request = JSON.stringify({
    v: 1,
    t: 'spool.read',
    ...scope,
    requestId: randomUUID(),
    kind: 'row',
    spoolId: 1,
  })
  const expected = {
    kind: 'row',
    observedFrom: 1000,
    observedTo: 1000,
    row: null,
  }
  try {
    expect((await session.read(request)).result).toEqual(expected)
    vi.spyOn(crypto.subtle, 'sign').mockRejectedValueOnce(Error('sign failed'))
    expect(await f.responder.respond(f.wire)).toBeNull()
    expect(await f.responder.respond(f.wire)).toBeNull()
    expect((await session.read(request)).result).toEqual(expected)
    f.responder.close()
    expect((await session.read(request)).result).toEqual(expected)
  } finally {
    session.close()
  }
  expect(f.request).not.toHaveBeenCalled()
})

test('bounds lifetime consumption without eviction or reset on a new transport', async () => {
  const f = await fixture()
  for (let index = 0; index < 128; index++) {
    expect(
      await f.responder.respond(
        canonicalize({
          ...f.challenge,
          farm_id: randomUUID(),
          challenge_id: randomUUID(),
          nonce: base64url(crypto.getRandomValues(new Uint8Array(32))),
        }),
      ),
    ).toBeNull()
  }
  expect(await f.responder.respond(f.wire)).toBeNull()
  expect(
    f.responder.update({
      ...f.context,
      binding: { ...f.context.binding, transport_id: randomUUID() },
    }),
  ).toBe(true)
  expect(await f.responder.respond(f.wire)).toBeNull()
  expect(f.revision).not.toHaveBeenCalled()
})

test('a retained handle is local to its responder and dies on credential/key update', async () => {
  const f = await fixture()
  const response = await f.responder.respond(f.wire)
  expect(response).not.toBeNull()
  const other = createInventoryServiceResponder({
    source: createInventoryServiceObservationSource({
      scope: { farmId: f.config.farmId, agentId: f.context.binding.agent_id },
      currentRuntime: () => f.runtime,
      readDurableRevision: f.revision,
    }),
    clock: f.clock,
  })
  responders.push(other)
  expect(await other.pendingRecord(response!.recordHandle)).toBeNull()
  const key = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  expect(f.responder.update({ ...f.context, privateKey: key.privateKey })).toBe(
    true,
  )
  expect(await f.responder.pendingRecord(response!.recordHandle)).toBeNull()
  expect(f.responder.update(f.context)).toBe(true)
  expect(await f.responder.pendingRecord(response!.recordHandle)).toBeNull()
})

test('rechecks the actual durable revision after its final deferred read before emission', async () => {
  const f = await fixture()
  const entered = deferred<void>()
  const release = deferred<number>()
  let calls = 0
  f.revision.mockImplementation(() => {
    if (++calls !== 6) return 4
    entered.resolve()
    return release.promise
  })
  const pending = f.responder.respond(f.wire)
  await entered.promise
  f.setRuntime({ ...f.runtime, configurationRevision: 5 })
  release.resolve(4)
  expect(await pending).toBeNull()
  f.setRuntime(f.runtime)
  expect(await f.responder.respond(f.wire)).toBeNull()
})
