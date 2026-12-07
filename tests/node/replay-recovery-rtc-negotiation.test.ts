import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerHooks } from 'node:module'
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The real Connector peer imports the `node-datachannel` ESM entry. This
// test-only resolve hook points it at an in-memory fake, so both real peers
// negotiate over fake boundaries and no libdatachannel socket is created.
const fakeNativeUrl = new URL(
  '../helpers/fake-node-datachannel.mjs',
  import.meta.url,
).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'node-datachannel')
      return { url: fakeNativeUrl, shortCircuit: true }
    return nextResolve(specifier, context)
  },
})

const native = (await import(fakeNativeUrl)) as {
  hooks: {
    connectorSdp: string
    browserDtls: string
    onConnectorChannel: ((channel: NativeChannel) => void) | null
    toBrowser: ((channel: NativeChannel, wire: string) => void) | null
  }
}
const { PauseConnectorPeer } =
  await import('../../packages/connector/src/webrtc/pause-control-peer.ts')
const { PauseBrowserPeer } =
  await import('../../apps/farm/app/utils/webrtc/pause-control-peer.ts')
const { ConnectorIdentity } =
  await import('../../packages/connector/src/identity/store.ts')
const { openCommandJournal, closeCommandJournal } =
  await import('../../packages/connector/src/control/command-journal.ts')
const {
  RECOVERY_CHANNEL_ANSWER_LINE,
  RECOVERY_CHANNEL_LABEL,
  RECOVERY_CHANNEL_OFFER_LINE,
  REFUSAL_MESSAGE_ANSWER_LINE,
  REFUSAL_MESSAGE_OFFER_LINE,
} = await import('../../packages/farm-protocol/src/pause-channel.ts')
const { controlSdpHash } =
  await import('../../packages/farm-protocol/src/control-session-binding.ts')
const { validateBrowserDevicePublicKey } =
  await import('../../packages/farm-protocol/src/browser-device-proof.ts')
const { decodeReplayRecoveryReply, encodeReplayRecoveryRequest } =
  await import('../../packages/farm-protocol/src/replay-recovery.ts')

const ORIGIN = 'https://farm.example'
const AUDIENCE = 'open3dfarmmanager:pause'
const ACCOUNT = 'original-account'

function sdp(fingerprint: string): string {
  return [
    'v=0',
    'o=- 1 1 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 127.0.0.1',
    `a=fingerprint:sha-256 ${fingerprint}`,
    'a=setup:actpass',
    'a=mid:0',
    'a=sctp-port:5000',
    '',
  ].join('\n')
}

type NativeChannel = {
  label: string
  options: { unordered?: boolean }
  open(): void
  deliver(wire: string): void
  remoteClose(): void
  fail(): void
  close(): void
}

class FakeBrowserChannel {
  onmessage: ((event: { data: unknown }) => void) | null = null
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  readonly protocol = ''
  readonly ordered = true
  readonly maxPacketLifeTime = null
  readonly maxRetransmits = null
  bufferedAmount = 0
  readyState = 'connecting'
  readonly label: string
  readonly native: NativeChannel
  constructor(label: string, native: NativeChannel) {
    this.label = label
    this.native = native
  }
  send(wire: string) {
    queueMicrotask(() => this.native.deliver(wire))
  }
  close() {
    this.readyState = 'closed'
    queueMicrotask(() => this.native.remoteClose())
  }
  open() {
    this.readyState = 'open'
    queueMicrotask(() => this.onopen?.())
  }
  deliver(data: unknown) {
    this.onmessage?.({ data })
  }
}

const pairs = new Map<NativeChannel, FakeBrowserChannel>()

class FakeBrowserPeerConnection {
  static instances: FakeBrowserPeerConnection[] = []
  ondatachannel: ((event: { channel: FakeBrowserChannel }) => void) | null =
    null
  ontrack: ((event: unknown) => void) | null = null
  onconnectionstatechange: (() => void) | null = null
  onicegatheringstatechange: (() => void) | null = null
  iceGatheringState = 'complete'
  connectionState = 'connected'
  localDescription: { type: string; sdp: string } | null = null
  remoteDescription: { type: string; sdp: string } | null = null
  readonly config: unknown
  constructor(config: unknown) {
    this.config = config
    FakeBrowserPeerConnection.instances.push(this)
  }
  async setRemoteDescription(description: { type: string; sdp: string }) {
    this.remoteDescription = description
  }
  async createAnswer() {
    return { type: 'answer', sdp: browserSdp }
  }
  async setLocalDescription(description: { type: string; sdp: string }) {
    this.localDescription = description
  }
  async getStats() {
    return new Map<string, Record<string, unknown>>([
      [
        'transport-1',
        {
          type: 'transport',
          dtlsState: 'connected',
          remoteCertificateId: 'certificate-1',
        },
      ],
      [
        'certificate-1',
        {
          type: 'certificate',
          fingerprintAlgorithm: 'sha-256',
          fingerprint: connectorDtls,
        },
      ],
    ])
  }
  close() {
    this.connectionState = 'closed'
  }
  /** Test-driven delivery of a Connector-created channel. */
  accept(channel: NativeChannel) {
    const browserChannel = new FakeBrowserChannel(channel.label, channel)
    pairs.set(channel, browserChannel)
    this.ondatachannel?.({ channel: browserChannel })
    return browserChannel
  }
}

const connectorDtls = Array(32).fill('BB').join(':')
const browserDtls = Array(32).fill('AA').join(':')
let connectorSdp = ''
let browserSdp = sdp(browserDtls)
;(globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection =
  FakeBrowserPeerConnection

native.hooks.toBrowser = (channel: NativeChannel, wire: string) => {
  const browserChannel = pairs.get(channel)
  queueMicrotask(() => browserChannel?.deliver(wire))
}

async function session(options: { recovery: boolean }) {
  const directory = mkdtempSync(join(tmpdir(), 'recovery-negotiation-'))
  const journal = openCommandJournal({ directory, clock: () => Date.now() })
  connectorSdp = sdp(connectorDtls)
  native.hooks.connectorSdp = connectorSdp
  native.hooks.browserDtls = browserDtls
  const created: NativeChannel[] = []
  let negotiated = false
  const deliver = (channel: NativeChannel) => {
    const browser = FakeBrowserPeerConnection.instances.at(-1)!
    const browserChannel = browser.accept(channel)
    channel.open()
    browserChannel.open()
  }
  native.hooks.onConnectorChannel = (channel: NativeChannel) => {
    created.push(channel)
    if (negotiated) queueMicrotask(() => deliver(channel))
  }
  const identity = new ConnectorIdentity(
    generateKeyPairSync('ed25519').privateKey,
  )
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    pair.publicKey,
  )
  const { publicKey, thumbprint } = await validateBrowserDevicePublicKey({
    kty,
    crv,
    x,
    y,
  })
  const ids = {
    transport: randomUUID(),
    farm: randomUUID(),
    agent: randomUUID(),
    assignment: randomUUID(),
    key: randomUUID(),
  }
  let resolveBinding!: (value: unknown) => void
  const expectedBinding = new Promise<unknown>((resolve) => {
    resolveBinding = resolve
  })
  let connectorCommands = 0
  let browserCommands = 0
  let connectorProofs!: () => void
  let browserProofs!: () => void
  const connectorReady = new Promise<void>((resolve) => {
    connectorProofs = resolve
  })
  const browserReady = new Promise<void>((resolve) => {
    browserProofs = resolve
  })
  const expected = {
    transportId: ids.transport,
    farmId: ids.farm,
    agentId: ids.agent,
    assignmentId: ids.assignment,
    accountId: ACCOUNT,
    keyId: ids.key,
    origin: ORIGIN,
    audience: AUDIENCE,
  }
  const connector = new PauseConnectorPeer({
    identity,
    expected,
    expectedBinding,
    onData: () => {
      connectorCommands++
    },
    onProofsReady: () => connectorProofs(),
    ...(options.recovery
      ? { recovery: { journal, admittedHandle: () => undefined } }
      : {}),
  })
  const browser = new PauseBrowserPeer({
    privateKey: pair.privateKey,
    expected,
    expectedBinding,
    onData: () => {
      browserCommands++
    },
    onProofsReady: () => browserProofs(),
  })
  const offer = await connector.offer()
  const answer = await browser.answer(offer)
  connector.answer(answer)
  const issuedAt = Date.now() - 1000
  resolveBinding({
    v: 1,
    purpose: 'pause-rtc',
    transport_id: ids.transport,
    farm_id: ids.farm,
    agent_id: ids.agent,
    account_id: ACCOUNT,
    key_id: ids.key,
    assignment_id: ids.assignment,
    browser_public_key: publicKey,
    browser_thumbprint: thumbprint,
    connector_public_key_spki: identity.publicKeySpki,
    connector_fingerprint: identity.fingerprint,
    credential_jti: randomUUID(),
    origin: ORIGIN,
    audience: AUDIENCE,
    browser_nonce: randomBytes(32).toString('base64url'),
    connector_nonce: randomBytes(32).toString('base64url'),
    issued_at: issuedAt,
    expires_at: issuedAt + 30_000,
    offer_sha256: await controlSdpHash(offer),
    answer_sha256: await controlSdpHash(answer),
    browser_dtls: browserDtls,
    connector_dtls: connectorDtls,
  })
  negotiated = true
  for (const channel of created) deliver(channel)
  await Promise.all([connectorReady, browserReady])
  return {
    offer,
    answer,
    created,
    connector,
    browser,
    ids,
    journal,
    commandCounts: () => ({ connectorCommands, browserCommands }),
    async cleanup() {
      connector.close()
      browser.close()
      await Promise.allSettled([connector.closed, browser.closed])
      closeCommandJournal(journal)
      rmSync(directory, { recursive: true, force: true })
    },
  }
}

function recoveryChannels(created: NativeChannel[]) {
  return created.filter((channel) => channel.label === RECOVERY_CHANNEL_LABEL)
}

test('mutually opted-in real peers create one ordered recovery channel and keep the pause path intact', async () => {
  const f = await session({ recovery: true })
  try {
    assert.ok(f.offer.includes(RECOVERY_CHANNEL_OFFER_LINE))
    assert.ok(f.offer.includes(REFUSAL_MESSAGE_OFFER_LINE))
    assert.ok(f.answer.includes(RECOVERY_CHANNEL_ANSWER_LINE))
    assert.ok(f.answer.includes(REFUSAL_MESSAGE_ANSWER_LINE))
    assert.equal(recoveryChannels(f.created).length, 1)
    assert.deepEqual(recoveryChannels(f.created)[0]!.options, {
      unordered: false,
    })
    const transport = f.browser.recoveryTransport()
    assert.ok(
      transport,
      'the accepted channel replaces the unsupported transport',
    )
    assert.equal(transport.negotiated(), true)
    assert.equal(transport.transportId(), f.ids.transport)
    // A read over the recovery channel never reaches a command receiver and
    // never consumes a slot; without an admitted capability it is refused.
    const replies: unknown[] = []
    const detach = transport.onReply((wire) => replies.push(wire))
    const attempt = {
      command_origin: 'browser-v2' as const,
      cmd_id: randomUUID(),
      farm_id: f.ids.farm,
      agent_id: f.ids.agent,
      assignment_id: f.ids.assignment,
      account_id: ACCOUNT,
      key_id: f.ids.key,
      browser_thumbprint: 'A'.repeat(43),
      origin: ORIGIN,
      printer_key: 'printer-a',
      action: 'start_library_print' as const,
      command_wire_sha256: 'a'.repeat(64),
    }
    transport.send(
      encodeReplayRecoveryRequest({
        v: 1,
        t: 'control.recovery-read',
        request_id: randomUUID(),
        transport_id: f.ids.transport,
        seq: transport.nextSeq(),
        attempt,
      }),
    )
    for (let i = 0; i < 50 && replies.length === 0; i++)
      await new Promise((resolve) => setImmediate(resolve))
    assert.equal(replies.length, 1)
    const reply = decodeReplayRecoveryReply(replies[0])
    assert.equal(reply.result.status, 'unavailable')
    assert.deepEqual(f.commandCounts(), {
      connectorCommands: 0,
      browserCommands: 0,
    })
    assert.equal(f.connector.diagnostics().closeCount, 0)
    detach()
    // Its own close ends only the recovery channel.
    pairs.get(recoveryChannels(f.created)[0]!)!.close()
    for (let i = 0; i < 20; i++)
      await new Promise((resolve) => setImmediate(resolve))
    assert.equal(transport.negotiated(), false)
    assert.equal(f.browser.recoveryTransport(), undefined)
    assert.equal(f.connector.diagnostics().closeCount, 0)
    assert.equal(f.browser.diagnostics().closeCount, 0)
  } finally {
    await f.cleanup()
  }
})

test('a peer without a responder offers no recovery line, creates no channel and ordinary pause survives', async () => {
  const f = await session({ recovery: false })
  try {
    assert.ok(!f.offer.includes(RECOVERY_CHANNEL_OFFER_LINE))
    assert.ok(f.offer.includes(REFUSAL_MESSAGE_OFFER_LINE))
    assert.ok(!f.answer.includes(RECOVERY_CHANNEL_ANSWER_LINE))
    assert.equal(recoveryChannels(f.created).length, 0)
    assert.equal(f.browser.recoveryTransport(), undefined)
    assert.equal(f.connector.diagnostics().closeCount, 0)
    assert.equal(f.browser.diagnostics().closeCount, 0)
    assert.ok(
      f.created.some((channel) => channel.label === 'pause-control-v1'),
      'the ordinary pause channel still exists',
    )
  } finally {
    await f.cleanup()
  }
})

test('a browser that never opted in refuses an unsolicited recovery channel exactly like any unknown label', async () => {
  const f = await session({ recovery: false })
  try {
    const channel = {
      label: RECOVERY_CHANNEL_LABEL,
      options: { unordered: false },
      open() {},
      deliver() {},
      remoteClose() {},
      fail() {},
      close() {},
    } as unknown as NativeChannel
    const browserChannel = new FakeBrowserChannel(channel.label, channel)
    pairs.set(channel, browserChannel)
    FakeBrowserPeerConnection.instances.at(-1)!.ondatachannel?.({
      channel: browserChannel,
    })
    for (let i = 0; i < 20; i++)
      await new Promise((resolve) => setImmediate(resolve))
    assert.equal(f.browser.recoveryTransport(), undefined)
    assert.ok(f.browser.diagnostics().closeCount > 0)
  } finally {
    await f.cleanup()
  }
})

test('a recovery frame on the pause channel is still rejected by the unchanged pause parser', async () => {
  const f = await session({ recovery: true })
  try {
    const pause = f.created.find(
      (channel) => channel.label === 'pause-control-v1',
    )!
    const browserChannel = pairs.get(pause)!
    browserChannel.send(
      encodeReplayRecoveryRequest({
        v: 1,
        t: 'control.recovery-read',
        request_id: randomUUID(),
        transport_id: f.ids.transport,
        seq: 0,
        attempt: {
          command_origin: 'browser-v2' as const,
          cmd_id: randomUUID(),
          farm_id: f.ids.farm,
          agent_id: f.ids.agent,
          assignment_id: f.ids.assignment,
          account_id: ACCOUNT,
          key_id: f.ids.key,
          browser_thumbprint: 'A'.repeat(43),
          origin: ORIGIN,
          printer_key: 'printer-a',
          action: 'start_library_print' as const,
          command_wire_sha256: 'a'.repeat(64),
        },
      }),
    )
    for (let i = 0; i < 20; i++)
      await new Promise((resolve) => setImmediate(resolve))
    assert.ok(
      f.connector.diagnostics().closeCount > 0,
      'the pause session rejects an unknown frame',
    )
    assert.deepEqual(f.commandCounts(), {
      connectorCommands: 0,
      browserCommands: 0,
    })
  } finally {
    await f.cleanup()
  }
})
