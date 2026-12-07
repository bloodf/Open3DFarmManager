// SPDX-License-Identifier: AGPL-3.0-or-later
// Two actual peers over fake ordered data channels and fake sockets.
// No native peer connection, no browser, no network, no service and no hardware.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { ConnectorIdentity } from '../../packages/connector/src/identity/store.ts'
import { ReadonlyConnectorPeer } from '../../packages/connector/src/webrtc/readonly-peer.ts'
import { ReadonlyBrowserPeer } from '../../apps/farm/app/utils/webrtc/readonly-peer.ts'
import {
  RtcSessionBindingV2,
  rtcDtlsFingerprint,
  rtcSdpHash,
} from '../../packages/farm-protocol/src/rtc-session-binding.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import {
  EXPANDED_INVENTORY_ACCEPT_WIRE,
  EXPANDED_INVENTORY_CHANNEL_LABEL,
  EXPANDED_INVENTORY_CHANNEL_PROTOCOL,
} from '../../packages/farm-protocol/src/expanded-inventory-negotiation.ts'
import { EXPANDED_INVENTORY_SERVICE_PURPOSE } from '../../packages/farm-protocol/src/expanded-inventory-service.ts'
import {
  EXPANDED_INVENTORY_PURPOSE,
  ExpandedInventoryAttestationClaims,
  expandedInventoryBindingDigest,
  signExpandedInventoryAttestation,
  type ExpandedInventoryObservationChallenge,
  type ExpandedInventoryObservationLocalState,
} from '../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import { createSpoolmanProvider } from '../../packages/connector/src/runtime/spoolman-provider.ts'
import { createInventoryReadDispatcher } from '../../packages/connector/src/webrtc/inventory-read-dispatcher.ts'
import { createInventoryServiceObservationSource } from '../../packages/connector/src/runtime/inventory-service-observation.ts'
import { createInventoryServiceResponder } from '../../packages/connector/src/webrtc/inventory-service-responder.ts'
import type { createSpoolmanProvider as ProviderFactory } from '../../packages/connector/src/runtime/spoolman-provider.ts'

const CONNECTOR_DTLS = Array.from({ length: 32 }, (_, i) =>
  (0xa0 + i).toString(16).toUpperCase().padStart(2, '0'),
).join(':')
const BROWSER_DTLS = Array.from({ length: 32 }, (_, i) =>
  (0xb0 + i).toString(16).toUpperCase().padStart(2, '0'),
).join(':')
const OFFER_SDP = `v=0\r\na=fingerprint:sha-256 ${CONNECTOR_DTLS}\r\n`
const ANSWER_SDP = `v=0\r\na=fingerprint:sha-256 ${BROWSER_DTLS}\r\n`

const noop = () => {}

/** Ordered, asynchronous, in-process channel pair. No native transport. */
class ConnectorChannel {
  #open: () => void = noop
  #message: (raw: unknown) => void = noop
  #closed: () => void = noop
  #error: () => void = noop
  #low: () => void = noop
  closed = false
  readonly sent: string[] = []
  remote: BrowserChannel | undefined
  readonly label: string
  readonly init: { unordered?: boolean; protocol?: string } | undefined
  constructor(
    label: string,
    init: { unordered?: boolean; protocol?: string } | undefined,
  ) {
    this.label = label
    this.init = init
  }
  getProtocol() {
    return this.init?.protocol ?? ''
  }
  onOpen(cb: () => void) {
    this.#open = cb
  }
  onMessage(cb: (raw: unknown) => void) {
    this.#message = cb
  }
  onClosed(cb: () => void) {
    this.#closed = cb
  }
  onError(cb: () => void) {
    this.#error = cb
  }
  onBufferedAmountLow(cb: () => void) {
    this.#low = cb
  }
  setBufferedAmountLowThreshold() {}
  isOpen() {
    return !this.closed
  }
  bufferedAmount() {
    return 0
  }
  sendMessage(wire: string) {
    if (this.closed) return false
    this.sent.push(wire)
    this.remote?.deliver(wire)
    return true
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.remote?.closedFromRemote()
    this.#closed()
  }
  fireOpen() {
    this.#open()
  }
  deliver(raw: unknown) {
    queueMicrotask(() => {
      if (!this.closed) this.#message(raw)
    })
  }
  fireError() {
    this.#error()
  }
}

class BrowserChannel {
  onmessage: ((event: { data: unknown }) => void) | null = null
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  readyState = 'open'
  readonly sent: string[] = []
  closed = false
  remote: ConnectorChannel | undefined
  readonly label: string
  readonly protocol: string
  constructor(label: string, protocol: string) {
    this.label = label
    this.protocol = protocol
  }
  send(wire: string) {
    if (this.closed) throw Error('closed')
    this.sent.push(wire)
    this.remote?.deliver(wire)
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.readyState = 'closed'
    this.remote?.close()
    this.onclose?.()
  }
  deliver(raw: unknown) {
    queueMicrotask(() => {
      if (!this.closed) this.onmessage?.({ data: raw })
    })
  }
  closedFromRemote() {
    if (this.closed) return
    this.closed = true
    this.readyState = 'closed'
    this.onclose?.()
  }
}

/** Shared in-memory wire between one connector peer and one browser peer. */
function createWire() {
  const pending: BrowserChannel[] = []
  let browser: FakeBrowserPeer | undefined
  const connectorChannels: ConnectorChannel[] = []
  function createChannel(
    label: string,
    init?: { unordered?: boolean; protocol?: string },
  ) {
    const local = new ConnectorChannel(label, init)
    const remote = new BrowserChannel(label, init?.protocol ?? '')
    local.remote = remote
    remote.remote = local
    connectorChannels.push(local)
    if (browser) browser.deliverChannel(remote)
    else pending.push(remote)
    return local
  }
  return {
    connectorChannels,
    createChannel,
    attachBrowser(value: FakeBrowserPeer) {
      browser = value
      for (const channel of pending.splice(0)) value.deliverChannel(channel)
      // Both sides are attached: the ordered channels are open from here on.
      for (const channel of connectorChannels) channel.fireOpen()
    },
  }
}

class FakeConnectorPeer {
  #gathering: (state: string) => void = noop
  #state: (state: string) => void = noop
  #local: { type: string; sdp: string } | null = null
  #remote: { type: string; sdp: string } | null = null
  readonly wire: ReturnType<typeof createWire>
  constructor(wire: ReturnType<typeof createWire>) {
    this.wire = wire
  }
  createDataChannel(
    label: string,
    init?: { unordered?: boolean; protocol?: string },
  ) {
    return this.wire.createChannel(label, init)
  }
  onGatheringStateChange(cb: (state: string) => void) {
    this.#gathering = cb
  }
  onStateChange(cb: (state: string) => void) {
    this.#state = cb
  }
  setLocalDescription() {
    this.#local = { type: 'offer', sdp: OFFER_SDP }
    queueMicrotask(() => this.#gathering('complete'))
  }
  localDescription() {
    return this.#local
  }
  setRemoteDescription(sdp: string, type: string) {
    this.#remote = { type, sdp }
  }
  remoteDescription() {
    return this.#remote
  }
  remoteFingerprint() {
    return { value: rtcDtlsFingerprint(ANSWER_SDP), algorithm: 'sha-256' }
  }
  state() {
    return 'connected'
  }
  close() {}
  addTrack() {
    throw Error('No media in this test')
  }
  fireState(state: string) {
    this.#state(state)
  }
}

class FakeBrowserPeer {
  ondatachannel: ((event: { channel: BrowserChannel }) => void) | null = null
  ontrack: unknown = null
  onsignalingstatechange: unknown = null
  onnegotiationneeded: unknown = null
  onconnectionstatechange: unknown = null
  onicegatheringstatechange: unknown = null
  connectionState = 'connected'
  iceGatheringState = 'complete'
  #local: { type: string; sdp: string } | null = null
  #remote: { type: string; sdp: string } | null = null
  deliverChannel(channel: BrowserChannel) {
    queueMicrotask(() => this.ondatachannel?.({ channel }))
  }
  async setRemoteDescription(description: { type: string; sdp: string }) {
    this.#remote = description
  }
  async createAnswer() {
    return { type: 'answer', sdp: ANSWER_SDP }
  }
  async setLocalDescription(description: { type: string; sdp: string }) {
    this.#local = description
  }
  get localDescription() {
    return this.#local
  }
  get remoteDescription() {
    return this.#remote
  }
  async getStats() {
    return new Map<string, Record<string, unknown>>([
      [
        'transport',
        {
          id: 'transport',
          type: 'transport',
          dtlsState: 'connected',
          remoteCertificateId: 'cert',
        },
      ],
      [
        'cert',
        {
          id: 'cert',
          type: 'certificate',
          fingerprintAlgorithm: 'sha-256',
          fingerprint: rtcDtlsFingerprint(OFFER_SDP),
        },
      ],
    ])
  }
  close() {}
}

const farmId = randomUUID()
const agentId = randomUUID()
const assignmentId = randomUUID()
const printerKey = 'printer-one'
const serviceId = randomUUID()
const assignments = [{ assignmentId, agentId, printerKey }]
const identity = new ConnectorIdentity(
  generateKeyPairSync('ed25519').privateKey,
)

type Peers = {
  connector: ReadonlyConnectorPeer
  browser: ReadonlyBrowserPeer
  wire: ReturnType<typeof createWire>
  browserPc: FakeBrowserPeer
  connectorPc: FakeConnectorPeer
  attestation: string
  provider: ReturnType<typeof ProviderFactory>
  service: Awaited<
    ReturnType<
      ReturnType<typeof createInventoryServiceObservationSource>['current']
    >
  >
  binding: ReturnType<typeof RtcSessionBindingV2.parse>
  local: () => ExpandedInventoryObservationLocalState | null
  replies: unknown[]
  inventoryClosed: string[]
  closeAll: () => Promise<void>
}

async function startPeers(
  options: {
    eligible?: () => boolean
    supported?: () => boolean
    dispatcher?: boolean
    browserEligible?: () => boolean
    waitForGrant?: () => Promise<boolean>
  } = {},
): Promise<Peers> {
  const browserKey = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const publicJwk = await crypto.subtle.exportKey('jwk', browserKey.publicKey)
  const browserPublicKey = {
    kty: 'EC',
    crv: 'P-256',
    x: publicJwk.x!,
    y: publicJwk.y!,
  }
  const thumbprint = (await validateBrowserDevicePublicKey(browserPublicKey))
    .thumbprint
  const set = await assignmentSetDigest({ farmId, agentId }, assignments)
  const binding = RtcSessionBindingV2.parse({
    v: 2,
    purpose: 'read-only-rtc',
    transport_id: randomUUID(),
    farm_id: farmId,
    agent_id: agentId,
    account_id: 'account-one',
    key_id: randomUUID(),
    browser_public_key: browserPublicKey,
    browser_thumbprint: thumbprint,
    connector_public_key_spki: identity.publicKeySpki,
    connector_fingerprint: identity.fingerprint,
    credential_jti: randomUUID(),
    origin: 'https://farm.example',
    audience: 'https://farm.example',
    browser_nonce: base64url(new Uint8Array(32).fill(7)),
    connector_nonce: base64url(new Uint8Array(32).fill(9)),
    issued_at: Date.now(),
    expires_at: Date.now() + 30_000,
    commands_enabled: false,
    offer_sha256: await rtcSdpHash(OFFER_SDP),
    answer_sha256: await rtcSdpHash(ANSWER_SDP),
    browser_dtls: rtcDtlsFingerprint(ANSWER_SDP),
    connector_dtls: rtcDtlsFingerprint(OFFER_SDP),
    assignment_count: set.count,
    assignment_digest: set.digest,
  })
  const admitted = Promise.resolve(binding)

  const wire = createWire()
  const connectorPc = new FakeConnectorPeer(wire)
  const browserPc = new FakeBrowserPeer()
  browserPeerInstance = browserPc
  const replies: unknown[] = []
  const inventoryClosed: string[] = []

  // Real observation, real provider identity and real attestation crypto.
  const provider = createSpoolmanProvider({
    config: {
      origin: 'http://spoolman.local:8000',
      farmId,
      serviceId,
      limit: 200,
    },
    signal: new AbortController().signal,
    transport: {
      fetch: (async () =>
        new Response(
          JSON.stringify(
            [1, 2, 3].map((id) => ({
              id,
              filament: { id: 1 },
              archived: false,
            })),
          ),
          { headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch,
      socket: () => new FakeSpoolmanSocket() as never,
      now: () => Date.now(),
    },
  })
  // The provider opens its ordered socket and loads its owned rows first.
  await new Promise((resolve) => setTimeout(resolve, 50))
  const observationSource = createInventoryServiceObservationSource({
    scope: { farmId, agentId },
    currentRuntime: () => runtime,
    readDurableRevision: () => 1,
  })
  const runtime = {
    farmId,
    agentId,
    configurationRevision: 1,
    collection: {
      spoolman: {
        farmId,
        serviceId,
        origin: 'http://spoolman.local:8000',
        limit: 200,
      },
    },
    assignments: [
      {
        farm_id: farmId,
        agent_id: agentId,
        assignment_id: assignmentId,
        printer_key: printerKey,
      },
    ],
    provider,
  }
  const service = await observationSource.current({ assignmentId, printerKey })
  assert.ok(service)

  const scope = { farmId, agentId, assignmentId, printerKey, serviceId }
  const claims = ExpandedInventoryAttestationClaims.parse({
    v: 1,
    purpose: EXPANDED_INVENTORY_PURPOSE,
    issuer: 'test-issuer',
    key_id: 'inventory-test-key',
    attestation_id: randomUUID(),
    issued_at: Date.now(),
    expires_at: binding.expires_at,
    commands_enabled: false,
    farm_role: 'operator',
    account_id: binding.account_id,
    browser_key_id: binding.key_id,
    browser_thumbprint: binding.browser_thumbprint,
    farm_id: farmId,
    agent_id: agentId,
    credential_jti: binding.credential_jti,
    connector_fingerprint: binding.connector_fingerprint,
    transport_id: binding.transport_id,
    binding_digest: await expandedInventoryBindingDigest(binding),
    assignment_id: assignmentId,
    printer_key: printerKey,
    service_id: serviceId,
    observation_generation: randomUUID(),
  })
  const issuerKeys = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const attestation = await signExpandedInventoryAttestation(
    claims,
    issuerKeys.privateKey,
  )
  const challenge: ExpandedInventoryObservationChallenge = Object.freeze({
    challenge_id: claims.observation_generation,
    binding_digest: claims.binding_digest,
    assignment: Object.freeze({ ...assignments[0]! }),
    service_id: claims.service_id,
    service_epoch: provider.epoch,
    configuration_revision: 1,
    issued_at: claims.issued_at,
    expires_at: claims.issued_at + 10_000,
    monotonic_deadline: performance.now() + 10_000,
  })
  let consumed = false
  let localState: ExpandedInventoryObservationLocalState | null = {
    context: {
      binding,
      assignments,
      scope,
      service_epoch: provider.epoch,
      configuration_revision: 1,
      valid_until: binding.expires_at,
      monotonic_deadline: performance.now() + 25_000,
      admitted: true,
      expanded_revalidation_current: true,
      invalidated: false,
    },
    challenge,
    consumeChallenge: (record) => {
      if (record !== challenge || consumed) return false
      consumed = true
      return true
    },
    pin: {
      purpose: EXPANDED_INVENTORY_PURPOSE,
      issuer: claims.issuer,
      key_id: claims.key_id,
      publicKey: issuerKeys.publicKey,
    },
  }
  const local = () => localState
  const clock = {
    sample: () => ({ wall: Date.now(), monotonic: performance.now() }),
  }

  const connector = new ReadonlyConnectorPeer({
    identity,
    expectedAgentId: agentId,
    admittedBinding: admitted,
    authDeadline: performance.now() + 20_000,
    lifetimeDeadline: performance.now() + 30_000,
    createPeerConnection: () => connectorPc as never,
    inventory: {
      supported: options.supported ?? (() => true),
      eligible: options.eligible ?? (() => true),
      open: async ({ attestation: received, port, currentPeer }) =>
        options.dispatcher === false
          ? null
          : createInventoryReadDispatcher({
              attestation: received,
              localCurrent: local,
              clock,
              provider,
              service,
              currentService: async () => service,
              port,
              currentPeer,
            }),
    },
  })

  const browser = new ReadonlyBrowserPeer({
    privateKey: browserKey.privateKey,
    expectedAgentId: agentId,
    admittedBinding: admitted,
    authDeadline: performance.now() + 20_000,
    lifetimeDeadline: performance.now() + 30_000,
    inventory: {
      eligible: options.browserEligible ?? options.eligible ?? (() => true),
      ...(options.waitForGrant ? { waitForGrant: options.waitForGrant } : {}),
      attestation: () => attestation,
      onReply: (reply) => replies.push(reply),
      onClose: (reason) => inventoryClosed.push(reason),
    },
  })
  wire.attachBrowser(browserPc)
  return {
    connector,
    browser,
    wire,
    browserPc,
    connectorPc,
    attestation,
    provider,
    service,
    binding,
    local,
    replies,
    inventoryClosed,
    closeAll: async () => {
      connector.close('test-end')
      browser.close('test-end')
      provider.close()
      await provider.done.catch(() => {})
    },
  }
}

/** Minimal ordered socket stand-in for the Spoolman provider transport. */
class FakeSpoolmanSocket extends EventEmitter {
  constructor() {
    super()
    queueMicrotask(() => this.emit('open'))
  }
  ping() {}
  terminate() {
    this.emit('close')
  }
}

let browserPeerInstance: FakeBrowserPeer | undefined
// The browser peer constructs its connection from this global; the fake keeps
// the session in-process with no native transport.
;(globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection =
  class RTCPeerConnection {
    constructor() {
      return browserPeerInstance as never
    }
  }

async function handshake(peers: Peers) {
  const offer = await peers.connector.offer()
  const answer = await peers.browser.answer(offer)
  peers.connector.answer(answer)
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    if (
      peers.connector.snapshot().state === 'verified' &&
      peers.browser.snapshot().state === 'verified'
    )
      return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw Error(
    `Session did not verify: connector=${peers.connector.snapshot().state} browser=${peers.browser.snapshot().state}`,
  )
}

test('mounts the channel only after mutual support and current observation', async () => {
  const peers = await startPeers({ supported: () => false })
  try {
    await handshake(peers)
    peers.connector.mountInventory()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(peers.connector.diagnostics().inventoryChannel, false)
    assert.equal(
      peers.wire.connectorChannels.some(
        (channel) => channel.label === EXPANDED_INVENTORY_CHANNEL_LABEL,
      ),
      false,
    )
  } finally {
    await peers.closeAll()
  }
})

test('serves bounded rows through the real provider after exact acceptance', async () => {
  const peers = await startPeers()
  try {
    await handshake(peers)
    peers.connector.mountInventory()
    const deadline = Date.now() + 5_000
    while (
      !peers.connector.diagnostics().inventoryAccepted &&
      Date.now() < deadline
    )
      await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(
      peers.connector.diagnostics().inventoryChannel,
      true,
      JSON.stringify({
        connector: peers.connector.diagnostics(),
        browser: peers.browser.diagnostics(),
        closed: peers.inventoryClosed,
      }),
    )
    const sent = peers.browser.requestInventoryRead({
      v: 1,
      t: 'spool.read',
      farmId,
      agentId,
      assignmentId,
      printerKey,
      serviceId,
      requestId: randomUUID(),
      kind: 'page',
      search: '',
      cursor: null,
      limit: 2,
    })
    assert.equal(sent, true)
    const replied = Date.now() + 5_000
    while (peers.replies.length === 0 && Date.now() < replied)
      await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(
      peers.replies.length,
      1,
      JSON.stringify({
        connector: peers.connector.diagnostics(),
        browser: peers.browser.diagnostics(),
        closed: peers.inventoryClosed,
      }),
    )
    const reply = peers.replies[0] as {
      result: { rows: { spoolId: number }[] }
    }
    assert.deepEqual(
      reply.result.rows.map((row) => row.spoolId),
      [1, 2],
    )
  } finally {
    await peers.closeAll()
  }
})

test('a duplicate acceptance literal never grants and closes expanded state only', async () => {
  const peers = await startPeers()
  try {
    await handshake(peers)
    peers.connector.mountInventory()
    const channel = peers.wire.connectorChannels.find(
      (entry) => entry.label === EXPANDED_INVENTORY_CHANNEL_LABEL,
    )
    assert.ok(channel)
    channel.deliver(EXPANDED_INVENTORY_ACCEPT_WIRE)
    await new Promise((resolve) => setTimeout(resolve, 20))
    channel.deliver(EXPANDED_INVENTORY_ACCEPT_WIRE)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(peers.connector.diagnostics().inventoryChannel, false)
    // The base read session survives an expected expanded refusal.
    assert.equal(peers.connector.snapshot().state, 'verified')
    assert.equal(peers.browser.snapshot().state, 'verified')
  } finally {
    await peers.closeAll()
  }
})

test('an unauthenticated observation closes expanded state without ending the session', async () => {
  const peers = await startPeers({ dispatcher: false })
  try {
    await handshake(peers)
    peers.connector.mountInventory()
    const deadline = Date.now() + 5_000
    while (
      peers.connector.diagnostics().inventoryChannel &&
      Date.now() < deadline
    )
      await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(peers.connector.diagnostics().inventoryChannel, false)
    assert.equal(peers.connector.snapshot().state, 'verified')
    assert.ok(peers.inventoryClosed.length > 0)
  } finally {
    await peers.closeAll()
  }
})

test('closing the peer clears browser cached rows and cursors', async () => {
  const peers = await startPeers()
  try {
    await handshake(peers)
    peers.connector.mountInventory()
    const deadline = Date.now() + 5_000
    while (
      !peers.connector.diagnostics().inventoryAccepted &&
      Date.now() < deadline
    )
      await new Promise((resolve) => setTimeout(resolve, 5))
    peers.browser.requestInventoryRead({
      v: 1,
      t: 'spool.read',
      farmId,
      agentId,
      assignmentId,
      printerKey,
      serviceId,
      requestId: randomUUID(),
      kind: 'page',
      search: '',
      cursor: null,
      limit: 2,
    })
    const replied = Date.now() + 5_000
    while (peers.replies.length === 0 && Date.now() < replied)
      await new Promise((resolve) => setTimeout(resolve, 5))
    peers.connector.close('test-end')
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(peers.browser.diagnostics().inventoryReady, false)
    assert.equal(peers.browser.diagnostics().inventoryReplies, 0)
    assert.ok(peers.inventoryClosed.length > 0)
    assert.equal(
      peers.browser.requestInventoryRead({
        v: 1,
        t: 'spool.read',
        farmId,
        agentId,
        assignmentId,
        printerKey,
        serviceId,
        requestId: randomUUID(),
        kind: 'page',
        search: '',
        cursor: null,
        limit: 2,
      }),
      false,
    )
  } finally {
    await peers.closeAll()
  }
})

test('the real identity signer proves only its own current service statement', async () => {
  const responder = createInventoryServiceResponder({
    source: {
      current: async () => null,
    } as unknown as ReturnType<typeof createInventoryServiceObservationSource>,
    clock: {
      sample: () => ({ wall: Date.now(), monotonic: performance.now() }),
    },
  })
  assert.equal(typeof responder.update, 'function')
  const statement = {
    v: 1,
    purpose: EXPANDED_INVENTORY_SERVICE_PURPOSE,
    binding_digest: base64url(new Uint8Array(32).fill(1)),
    transport_id: randomUUID(),
    farm_id: farmId,
    agent_id: agentId,
    credential_jti: randomUUID(),
    connector_fingerprint: identity.fingerprint,
    assignment_id: assignmentId,
    printer_key: printerKey,
    challenge_id: randomUUID(),
    nonce: base64url(new Uint8Array(32).fill(2)),
    issued_at: Date.now(),
    expires_at: Date.now() + 5_000,
    current_service_id: serviceId,
    service_epoch: randomUUID(),
    configuration_revision: 1,
  }
  const wire = identity.signExpandedInventoryServiceProof({
    statement,
    expectedAgentId: agentId,
  })
  assert.equal(typeof wire, 'string')
  // Another agent's statement is refused before any signature exists.
  assert.throws(() =>
    identity.signExpandedInventoryServiceProof({
      statement: { ...statement, agent_id: randomUUID() },
      expectedAgentId: agentId,
    }),
  )
  // A statement naming another fingerprint is refused as well.
  assert.throws(() =>
    identity.signExpandedInventoryServiceProof({
      statement: {
        ...statement,
        connector_fingerprint: 'SHA256:' + base64url(new Uint8Array(32)),
      },
      expectedAgentId: agentId,
    }),
  )
  // The private key is never reachable through the identity surface.
  const surface = Object.getOwnPropertyNames(
    Object.getPrototypeOf(identity),
  ).concat(Object.keys(identity))
  for (const name of surface)
    assert.equal(/private|secret|export/i.test(name), false)
})

test('the expanded channel label stays out of the fixture media reservation', async () => {
  const peers = await startPeers()
  try {
    await handshake(peers)
    const labels = peers.wire.connectorChannels.map((channel) => channel.label)
    assert.deepEqual(
      labels.filter((label) => label === EXPANDED_INVENTORY_CHANNEL_LABEL),
      [],
    )
    assert.ok(labels.includes('readonly-proof-v1'))
  } finally {
    await peers.closeAll()
  }
})

test('an unexpected DCEP label remains fatal on the browser session', async () => {
  const peers = await startPeers()
  try {
    await handshake(peers)
    const unknown = new BrowserChannel('readonly-unknown-v1', '')
    peers.browserPc.ondatachannel?.({ channel: unknown })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(peers.browser.snapshot().state !== 'verified', true)
  } finally {
    await peers.closeAll()
  }
})

test('the expected protocol is checked against the reported DCEP protocol', async () => {
  const peers = await startPeers()
  try {
    await handshake(peers)
    peers.connector.mountInventory()
    const channel = peers.wire.connectorChannels.find(
      (entry) => entry.label === EXPANDED_INVENTORY_CHANNEL_LABEL,
    )
    assert.ok(channel)
    assert.equal(channel.getProtocol(), EXPANDED_INVENTORY_CHANNEL_PROTOCOL)
  } finally {
    await peers.closeAll()
  }
})

test('an early DCEP channel waits for the actual browser grant before accepting', async () => {
  let eligible = false,
    release: (ready: boolean) => void = () => {}
  const grant = new Promise<boolean>((resolve) => {
    release = resolve
  })
  const peers = await startPeers({
    browserEligible: () => eligible,
    waitForGrant: () => grant,
  })
  try {
    await handshake(peers)
    peers.connector.mountInventory()
    await new Promise<void>((resolve) => setImmediate(resolve))
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(peers.browser.diagnostics().inventoryReady, false)
    assert.equal(peers.connector.diagnostics().inventoryAccepted, false)
    eligible = true
    release(true)
    const deadline = Date.now() + 5000
    while (
      !peers.connector.diagnostics().inventoryAccepted &&
      Date.now() < deadline
    )
      await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(peers.browser.diagnostics().inventoryReady, true)
    assert.equal(peers.connector.diagnostics().inventoryAccepted, true)
  } finally {
    release(false)
    await peers.closeAll()
  }
})

test('closing an early channel while grant is pending cannot revive acceptance', async () => {
  let release: (ready: boolean) => void = () => {}
  const grant = new Promise<boolean>((resolve) => {
    release = resolve
  })
  const peers = await startPeers({
    browserEligible: () => false,
    waitForGrant: () => grant,
  })
  try {
    await handshake(peers)
    peers.connector.mountInventory()
    await new Promise<void>((resolve) => setImmediate(resolve))
    peers.browser.closeInventory('inventory-unavailable')
    release(true)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(peers.browser.diagnostics().inventoryReady, false)
    assert.equal(peers.connector.diagnostics().inventoryAccepted, false)
    assert.equal(peers.browser.snapshot().state, 'verified')
  } finally {
    release(false)
    await peers.closeAll()
  }
})
