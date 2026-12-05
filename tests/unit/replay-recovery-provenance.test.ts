import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PauseBrowserPeer,
  authenticatedRecoveryEvidence,
  prepareAuthenticatedRecoveryRead,
  verifyAuthenticatedRecoveryRead,
} from '../../apps/farm/app/utils/webrtc/pause-control-peer'
import { createRecoveryChannelTransport } from '../../apps/farm/app/utils/webrtc/replay-recovery-transport'
import {
  createReplayRecoveryController,
  type VerifiedRecoveryControl,
} from '../../apps/farm/app/utils/replay-recovery-controller'
import {
  createReplayAttemptStore,
  replaySha256,
  type ReplayAttempt,
} from '../../apps/farm/app/utils/replay-attempt-store'
import { replayAttemptDatabase } from '../helpers/replay-attempt-database'
import { PauseControlSession } from '../../packages/connector/src/webrtc/pause-control-session'
import { ConnectorIdentity } from '../../packages/connector/src/identity/store'
import {
  controlBindingHash,
  controlSdpHash,
  type ControlSessionBinding,
} from '../../packages/farm-protocol/src/control-session-binding'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof'
import {
  encodePauseCapability,
  encodePauseAdmissionProof,
  signPauseCapability,
  signPauseAdmissionProof,
} from '../../packages/farm-protocol/src/pause-capability'
import {
  RECOVERY_CHANNEL_LABEL,
  RECOVERY_CHANNEL_OFFER_LINE,
  withSdpLine,
} from '../../packages/farm-protocol/src/pause-channel'
import {
  decodeReplayRecoveryRequest,
  decodeReplayRecoveryReply,
  encodeReplayRecoveryRequest,
  encodeReplayRecoveryReply,
  type ReplayRecoveryRequest,
} from '../../packages/farm-protocol/src/replay-recovery'
import { canonicalize } from '../../packages/farm-protocol/src/canonical'

const browserDtls = Array(32).fill('AA').join(':')
const connectorDtls = Array(32).fill('BB').join(':')
const sdp = (pin: string) =>
  `v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 ${pin}\r\n`
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

class Channel {
  readonly protocol = ''
  readonly ordered = true
  readonly maxPacketLifeTime = null
  readonly maxRetransmits = null
  bufferedAmount = 0
  readyState = 'open'
  onmessage: ((event: { data: unknown }) => void) | null = null
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  readonly wires: string[] = []
  deliver: (wire: string) => void = () => {}
  constructor(readonly label: string) {}
  send(wire: string) {
    this.wires.push(wire)
    queueMicrotask(() => this.deliver(wire))
  }
  receive(data: unknown) {
    this.onmessage?.({ data })
  }
  close() {
    this.readyState = 'closed'
  }
}
class Peer {
  static latest: Peer
  iceGatheringState = 'complete'
  connectionState = 'connected'
  localDescription: { type: string; sdp: string } | null = null
  remoteDescription: { type: string; sdp: string } | null = null
  ondatachannel: ((event: { channel: RTCDataChannel }) => void) | null = null
  ontrack = null
  onconnectionstatechange = null
  onicegatheringstatechange = null
  constructor() {
    Peer.latest = this
  }
  async setRemoteDescription(value: { type: string; sdp: string }) {
    this.remoteDescription = value
  }
  async setLocalDescription(value: { type: string; sdp: string }) {
    this.localDescription = value
  }
  async createAnswer() {
    return { type: 'answer', sdp: sdp(browserDtls) }
  }
  async getStats() {
    return new Map([
      [
        'transport',
        {
          type: 'transport',
          dtlsState: 'connected',
          remoteCertificateId: 'certificate',
        },
      ],
      [
        'certificate',
        {
          type: 'certificate',
          fingerprintAlgorithm: 'sha-256',
          fingerprint: connectorDtls,
        },
      ],
    ])
  }
  accept(channel: Channel) {
    this.ondatachannel?.({ channel: channel as unknown as RTCDataChannel })
  }
  close() {
    this.connectionState = 'closed'
  }
}
async function until(test: () => boolean) {
  for (let n = 0; n < 100 && !test(); n++)
    await new Promise((resolve) => setTimeout(resolve, 0))
  expect(test()).toBe(true)
}

/** Actual browser peer and cryptographic session; only RTC channel/peer boundaries are controlled. */
async function fixture(
  options: { admit?: boolean; wrongBinding?: boolean } = {},
) {
  vi.stubGlobal('RTCPeerConnection', Peer)
  const now = Date.now()
  const clock = { now }
  vi.spyOn(Date, 'now').mockImplementation(() => clock.now)
  const identity = new ConnectorIdentity(
    generateKeyPairSync('ed25519').privateKey,
  )
  const browserKeys = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    browserKeys.publicKey,
  )
  const browser = await validateBrowserDevicePublicKey({ kty, crv, x, y })
  const expected = {
    transportId: randomUUID(),
    farmId: randomUUID(),
    agentId: randomUUID(),
    assignmentId: randomUUID(),
    accountId: 'original-account',
    keyId: randomUUID(),
    origin: 'https://farm.example',
    audience: 'pause-fixture',
  }
  let resolveBinding!: (binding: ControlSessionBinding) => void
  const expectedBinding = new Promise<ControlSessionBinding>((resolve) => {
    resolveBinding = resolve
  })
  let browserReady = false
  let connectorReady = false
  const peer = new PauseBrowserPeer({
    privateKey: browserKeys.privateKey,
    expected,
    expectedBinding,
    onProofsReady: () => {
      browserReady = true
    },
  })
  const rtc = Peer.latest
  const controlChannel = new Channel('pause-control-v1')
  const connector = new PauseControlSession({
    role: 'connector',
    identity,
    expected,
    send: (wire) => queueMicrotask(() => controlChannel.receive(wire)),
    onProofsReady: () => {
      connectorReady = true
    },
  })
  cleanup.push(async () => {
    peer.close()
    connector.close()
    await Promise.all([peer.closed, connector.closed])
  })
  controlChannel.deliver = (wire) => connector.receive(wire)
  const offer = withSdpLine(sdp(connectorDtls), RECOVERY_CHANNEL_OFFER_LINE)
  const answer = await peer.answer(offer)
  const binding: ControlSessionBinding = {
    v: 1,
    purpose: 'pause-rtc',
    transport_id: expected.transportId,
    farm_id: expected.farmId,
    agent_id: expected.agentId,
    assignment_id: expected.assignmentId,
    account_id: expected.accountId,
    key_id: expected.keyId,
    origin: expected.origin,
    audience: expected.audience,
    browser_public_key: browser.publicKey,
    browser_thumbprint: browser.thumbprint,
    connector_public_key_spki: identity.publicKeySpki,
    connector_fingerprint: identity.fingerprint,
    credential_jti: randomUUID(),
    browser_nonce: randomBytes(32).toString('base64url'),
    connector_nonce: randomBytes(32).toString('base64url'),
    issued_at: now - 1000,
    expires_at: now + 29000,
    offer_sha256: await controlSdpHash(offer),
    answer_sha256: await controlSdpHash(answer),
    browser_dtls: browserDtls,
    connector_dtls: connectorDtls,
  }
  resolveBinding(binding)
  rtc.accept(controlChannel)
  await connector.activate(binding)
  await until(() => browserReady && connectorReady)
  const net = new Channel(RECOVERY_CHANNEL_LABEL)
  rtc.accept(net)
  const transport = peer.recoveryTransport()!
  expect(transport).toBeDefined()
  const issuer = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, [
    'sign',
    'verify',
  ])
  const nonce = randomBytes(32).toString('base64url')
  const bindingHash = await controlBindingHash(binding)
  const capability = await signPauseCapability(
    {
      v: 1,
      purpose: 'pause-authority',
      capability_id: randomUUID(),
      kid: 'fixture',
      issuer: expected.audience,
      audience: expected.audience,
      origin: expected.origin,
      issued_at: now - 500,
      expires_at: now + 9500,
      account_id: expected.accountId,
      role: 'operator',
      farm_id: expected.farmId,
      agent_id: expected.agentId,
      key_id: expected.keyId,
      assignment_id: expected.assignmentId,
      transport_id: expected.transportId,
      browser_public_key: browser.publicKey,
      browser_thumbprint: browser.thumbprint,
      connector_fingerprint: identity.fingerprint,
      credential_jti: binding.credential_jti,
      printer_key: 'printer-1',
      control_binding_sha256: options.wrongBinding
        ? 'A'.repeat(43)
        : bindingHash,
      admission_nonce: nonce,
      actions: ['start_library_print'],
    },
    issuer.privateKey,
  )
  const challenge = {
    v: 1 as const,
    purpose: 'pause-admission' as const,
    challenge_id: randomUUID(),
    farm_id: expected.farmId,
    agent_id: expected.agentId,
    key_id: expected.keyId,
    assignment_id: expected.assignmentId,
    transport_id: expected.transportId,
    account_id: expected.accountId,
    browser_thumbprint: browser.thumbprint,
    origin: expected.origin,
    audience: expected.audience,
    control_binding_sha256: capability.control_binding_sha256,
    admission_nonce: nonce,
    issued_at: now - 500,
    expires_at: now + 4500,
  }
  if (options.admit !== false) {
    expect(
      connector.sendPhase({
        t: 'control.admission-nonce',
        admission_nonce: nonce,
        issued_at: now - 500,
        expires_at: now + 4500,
      }),
    ).toBe(true)
    // Queue delivery of nonce before the browser sends its existing admission sequence.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(
      peer.sendPhase({
        t: 'control.capability',
        wire: encodePauseCapability(capability),
      }),
    ).toBe(true)
    expect(
      peer.sendPhase({
        t: 'control.admission-proof',
        wire: encodePauseAdmissionProof(
          await signPauseAdmissionProof(challenge, browserKeys.privateKey),
        ),
      }),
    ).toBe(true)
  }
  const context = {
    account_id: capability.account_id,
    key_id: capability.key_id,
    browser_thumbprint: capability.browser_thumbprint,
    origin: capability.origin,
    farm_id: capability.farm_id,
    agent_id: capability.agent_id,
    assignment_id: capability.assignment_id,
    printer_key: capability.printer_key,
    epoch: 'local-generation',
  }
  const authority: VerifiedRecoveryControl = {
    ...context,
    role: capability.role,
    actions: capability.actions,
    transport_id: capability.transport_id,
    connector_fingerprint: capability.connector_fingerprint,
    issued_at: capability.issued_at,
    expires_at: capability.expires_at,
    view: 'library-dialog',
  }
  Reflect.deleteProperty(authority, 'epoch')
  const state: { authority: VerifiedRecoveryControl | null } = { authority }
  const { epoch: _epoch, ...attemptContext } = context
  const attempt = {
    ...attemptContext,
    command_origin: 'browser-v2' as const,
    cmd_id: randomUUID(),
    action: 'start_library_print' as const,
    command_wire_sha256: 'b'.repeat(64),
  }
  const prepared: ReplayAttempt = {
    version: 1,
    context,
    attempt,
    itemId: randomUUID(),
    versionId: randomUUID(),
    sha256: 'c'.repeat(64),
    plate: null,
    contextCommitment: await replaySha256(canonicalize(context)),
    createdAt: now - 100,
    originalOutcome: 'pending',
  }
  const db = replayAttemptDatabase()
  const store = createReplayAttemptStore(db.factory)
  const handoff = await store.prepareReplayHandoff(prepared, now)
  const controller = createReplayRecoveryController({
    store,
    context,
    transport,
    currentControl: () => state.authority,
    now: () => clock.now,
    requestId: randomUUID,
  })
  cleanup.push(async () => {
    controller.dispose()
  })
  const request = (): ReplayRecoveryRequest => ({
    v: 1,
    t: 'control.recovery-read',
    request_id: randomUUID(),
    transport_id: transport.transportId(),
    seq: transport.nextSeq(),
    attempt,
  })
  const reply = (
    req: ReplayRecoveryRequest,
    outcome: 'applied' | 'not-sent' | 'outcome-unknown' = 'applied',
  ) =>
    encodeReplayRecoveryReply({
      v: 1,
      t: 'control.recovery-result',
      request_id: req.request_id,
      transport_id: req.transport_id,
      seq: req.seq,
      attempt: req.attempt,
      result: {
        status: 'evidence',
        evidence: { outcome, claimed_at: now - 90, finished_at: now - 80 },
        inspection: null,
      },
    })
  return {
    peer,
    rtc,
    net,
    transport,
    clock,
    state,
    authority,
    context,
    attempt,
    prepared,
    store,
    db,
    handoff,
    controller,
    request,
    reply,
  }
}

describe('production peer authenticated recovery provenance', () => {
  it.each(['applied', 'not-sent'] as const)(
    'resolves only the local missing first result with fresh exact %s evidence',
    async (outcome) => {
      const f = await fixture()
      const pending = f.controller.resolvePending(f.attempt.cmd_id, 'user-read')
      await until(() => f.net.wires.length === 1)
      f.net.receive(
        f.reply(decodeReplayRecoveryRequest(f.net.wires[0]), outcome),
      )
      expect(await pending).toMatchObject({
        status: 'evidence',
        evidence: { outcome },
        holdReleased: false,
      })
      const loaded = await f.store.loadReplayAttempts(f.context)
      expect(loaded.status).toBe('available')
      if (loaded.status !== 'available')
        throw new Error('missing committed row')
      expect(loaded.records[0]).toMatchObject({
        originalTransportResult: null,
        recoveryResult: { evidence: { outcome } },
        receipt: null,
      })
      expect(f.net.wires).toHaveLength(1)
      await expect(
        f.store.prepareReplayHandoff(
          { ...f.prepared, attempt: { ...f.attempt, cmd_id: randomUUID() } },
          f.clock.now,
        ),
      ).resolves.toHaveProperty('handle')
    },
  )
  it('does not authenticate an arbitrary injected channel or an unadmitted peer', async () => {
    const f = await fixture({ admit: false })
    const channel = new Channel(RECOVERY_CHANNEL_LABEL)
    const injected = createRecoveryChannelTransport({
      channel: channel as unknown as RTCDataChannel,
      transportId: () => f.authority.transport_id,
      available: () => true,
    })
    const request = f.request()
    expect(
      prepareAuthenticatedRecoveryRead(injected, request, f.authority),
    ).toBe(false)
    expect(
      verifyAuthenticatedRecoveryRead(
        injected,
        request,
        decodeReplayRecoveryReply(f.reply(request)),
        f.authority,
        () => f.authority,
      ),
    ).toBeNull()
    expect(
      prepareAuthenticatedRecoveryRead(f.transport, request, f.authority),
    ).toBe(false)
    expect(
      await f.controller.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'unavailable' })
    expect(f.net.wires).toHaveLength(0)
  })
  it.each([
    'expired',
    'revoked',
    'context',
    'digest',
    'stale',
    'reconnect',
  ] as const)('cannot produce verified proof after %s', async (change) => {
    const f = await fixture()
    const request = f.request()
    expect(
      prepareAuthenticatedRecoveryRead(f.transport, request, f.authority),
    ).toBe(true)
    await f.store.beginReplayRecovery(f.context, request)
    f.transport.send(encodeReplayRecoveryRequest(request))
    const reply = decodeReplayRecoveryReply(f.reply(request))
    if (change === 'expired') f.clock.now = f.authority.expires_at
    if (change === 'revoked') f.state.authority = null
    if (change === 'context')
      f.state.authority = { ...f.authority, assignment_id: randomUUID() }
    if (change === 'digest') reply.attempt.command_wire_sha256 = 'd'.repeat(64)
    if (change === 'stale') f.clock.now += 5000
    if (change === 'reconnect') f.peer.close()
    f.net.receive(encodeReplayRecoveryReply(reply))
    expect(
      verifyAuthenticatedRecoveryRead(
        f.transport,
        request,
        reply,
        f.authority,
        () => f.state.authority,
      ),
    ).toBeNull()
    const loaded = await f.store.loadReplayAttempts(f.context)
    if (loaded.status !== 'available') throw new Error('missing row')
    expect(loaded.records[0]).not.toHaveProperty('recoveryResult')
  })
  it('rejects a structurally valid outgoing capability for another binding', async () => {
    const f = await fixture({ wrongBinding: true })
    expect(
      await f.controller.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'unavailable' })
    expect(f.net.wires).toHaveLength(0)
  })
  it('a reply delivered on another channel cannot authenticate the peer request', async () => {
    const f = await fixture()
    const request = f.request()
    expect(
      prepareAuthenticatedRecoveryRead(f.transport, request, f.authority),
    ).toBe(true)
    await f.store.beginReplayRecovery(f.context, request)
    f.transport.send(encodeReplayRecoveryRequest(request))
    const other = new Channel(RECOVERY_CHANNEL_LABEL)
    const injected = createRecoveryChannelTransport({
      channel: other as unknown as RTCDataChannel,
      transportId: () => f.authority.transport_id,
      available: () => true,
    })
    other.receive(f.reply(request))
    const reply = decodeReplayRecoveryReply(f.reply(request))
    expect(
      verifyAuthenticatedRecoveryRead(
        f.transport,
        request,
        reply,
        f.authority,
        () => f.state.authority,
      ),
    ).toBeNull()
    expect(
      verifyAuthenticatedRecoveryRead(
        injected,
        request,
        reply,
        f.authority,
        () => f.state.authority,
      ),
    ).toBeNull()
  })
  it.each(['revoked', 'expired', 'generation', 'view'] as const)(
    'rejects an already minted proof when %s before persistence',
    async (change) => {
      const f = await fixture()
      const request = f.request()
      expect(
        prepareAuthenticatedRecoveryRead(f.transport, request, f.authority),
      ).toBe(true)
      await f.store.beginReplayRecovery(f.context, request)
      f.transport.send(encodeReplayRecoveryRequest(request))
      const wire = f.reply(request)
      f.net.receive(wire)
      const proof = verifyAuthenticatedRecoveryRead(
        f.transport,
        request,
        decodeReplayRecoveryReply(wire),
        f.authority,
        () => f.state.authority,
      )
      if (!proof) throw new Error('missing proof')
      if (change === 'revoked') f.state.authority = null
      if (change === 'expired') f.clock.now = f.authority.expires_at
      if (change === 'generation') f.peer.close()
      if (change === 'view') f.authority.view = 'other-view'
      await expect(
        f.store.recordReplayRecovery(f.context, f.attempt, proof, f.clock.now),
      ).rejects.toThrow()
      const loaded = await f.store.loadReplayAttempts(f.context)
      if (loaded.status !== 'available') throw new Error('missing row')
      expect(loaded.records[0]).not.toHaveProperty('recoveryResult')
    },
  )
  it('proofs are local, exact, fresh through commit and consumed once', async () => {
    const f = await fixture()
    const request = f.request()
    expect(
      prepareAuthenticatedRecoveryRead(f.transport, request, f.authority),
    ).toBe(true)
    await f.store.beginReplayRecovery(f.context, request)
    f.transport.send(encodeReplayRecoveryRequest(request))
    const wire = f.reply(request)
    f.net.receive(wire)
    const proof = verifyAuthenticatedRecoveryRead(
      f.transport,
      request,
      decodeReplayRecoveryReply(wire),
      f.authority,
      () => f.state.authority,
    )
    expect(proof).not.toBeNull()
    if (!proof) throw new Error('missing proof')
    expect(
      authenticatedRecoveryEvidence(
        proof,
        {
          ...f.attempt,
          command_wire_sha256: 'd'.repeat(64),
        },
        request,
      ),
    ).toBeNull()
    expect(
      prepareAuthenticatedRecoveryRead(f.transport, request, f.authority),
    ).toBe(false)
    await f.store.recordReplayRecovery(f.context, f.attempt, proof, f.clock.now)
    expect(authenticatedRecoveryEvidence(proof, f.attempt, request)).toBeNull()
    await expect(
      f.store.recordReplayRecovery(f.context, f.attempt, proof, f.clock.now),
    ).rejects.toThrow()
    expect(f.net.wires).toHaveLength(1)
  })
  it('does not send when the durable exact read barrier cannot commit', async () => {
    const f = await fixture()
    const begin = f.store.beginReplayRecovery
    vi.spyOn(f.store, 'beginReplayRecovery').mockImplementation(
      async (...args) => {
        f.db.abort()
        try {
          await begin(...args)
        } finally {
          f.db.resume()
        }
      },
    )
    expect(
      await f.controller.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'commit-failed' })
    expect(f.net.wires).toHaveLength(0)
    const loaded = await f.store.loadReplayAttempts(f.context)
    if (loaded.status !== 'available') throw new Error('missing row')
    expect(loaded.records[0]).not.toHaveProperty('recoveryRead')
    expect(loaded.records[0]).not.toHaveProperty('recoveryResult')
  })
  it('keeps an observed unknown held after a failed persistence transaction', async () => {
    const f = await fixture()
    const pending = f.controller.resolvePending(f.attempt.cmd_id, 'user-read')
    await until(() => f.net.wires.length === 1)
    f.db.abort()
    f.net.receive(
      f.reply(decodeReplayRecoveryRequest(f.net.wires[0]), 'outcome-unknown'),
    )
    expect(await pending).toEqual({ status: 'commit-failed' })
    f.db.resume()
    const reloadedController = createReplayRecoveryController({
      store: f.store,
      context: f.context,
      transport: f.transport,
      currentControl: () => f.state.authority,
      now: () => f.clock.now,
      requestId: randomUUID,
    })
    cleanup.push(async () => {
      reloadedController.dispose()
    })
    expect(
      await reloadedController.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'unavailable' })
    expect(
      await f.controller.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'unavailable' })
    expect(f.net.wires).toHaveLength(1)
    await expect(
      f.store.prepareReplayHandoff(
        { ...f.prepared, attempt: { ...f.attempt, cmd_id: randomUUID() } },
        f.clock.now,
      ),
    ).rejects.toThrow(/unresolved/)
  })
  it('authenticated unknown stays held and a later terminal read cannot resolve it', async () => {
    const f = await fixture()
    const pending = f.controller.resolvePending(f.attempt.cmd_id, 'user-read')
    await until(() => f.net.wires.length === 1)
    f.net.receive(
      f.reply(decodeReplayRecoveryRequest(f.net.wires[0]), 'outcome-unknown'),
    )
    expect(await pending).toMatchObject({
      status: 'evidence',
      evidence: { outcome: 'outcome-unknown' },
      holdReleased: false,
    })
    expect(
      await f.controller.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'unavailable' })
    expect(f.net.wires).toHaveLength(1)
    const loaded = await f.store.loadReplayAttempts(f.context)
    if (loaded.status !== 'available') throw new Error('missing row')
    expect(loaded.records[0]).toMatchObject({
      unknownEvidence: true,
      evidence: { outcome: 'outcome-unknown' },
    })
    expect(loaded.records[0]).not.toHaveProperty('recoveryResult')
    await expect(
      f.store.prepareReplayHandoff(
        { ...f.prepared, attempt: { ...f.attempt, cmd_id: randomUUID() } },
        f.clock.now,
      ),
    ).rejects.toThrow(/unresolved/)
  })
})
