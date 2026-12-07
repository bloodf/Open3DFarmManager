import {
  FileListRequest,
  FileListResponse,
  MAX_FILE_LIST_WIRE_BYTES,
  type FileListExtra,
  type FileListResult,
} from '../../../../../packages/farm-protocol/src/file-list.ts'
import { z } from 'zod'
import {
  hasSdpLine,
  RECOVERY_CHANNEL_ANSWER_LINE,
  RECOVERY_CHANNEL_LABEL,
  RECOVERY_CHANNEL_OFFER_LINE,
  REFUSAL_MESSAGE_ANSWER_LINE,
  REFUSAL_MESSAGE_OFFER_LINE,
  withSdpLine,
} from '../../../../../packages/farm-protocol/src/pause-channel.ts'
import { createRecoveryChannelTransport } from './replay-recovery-transport.ts'
import type {
  RecoveryTransport,
  VerifiedRecoveryControl,
} from '../replay-recovery-controller'
import { canonicalize } from '../../../../../packages/farm-protocol/src/canonical.ts'
import {
  decodePauseCapability,
  decodePauseAdmissionProof,
  SignedPauseCapabilityV1,
} from '../../../../../packages/farm-protocol/src/pause-capability.ts'
import {
  encodeReplayRecoveryRequest,
  decodeReplayRecoveryReply,
  replayRecoveryReplyMatches,
  type ReplayRecoveryRequest,
  type ReplayRecoveryReply,
  type ReplayAttemptRef,
} from '../../../../../packages/farm-protocol/src/replay-recovery.ts'

const authenticatedRecoveryPeers = new WeakMap<
  RecoveryTransport,
  {
    arm(
      request: ReplayRecoveryRequest,
      authority: VerifiedRecoveryControl,
    ): boolean
    verify(
      request: ReplayRecoveryRequest,
      reply: ReplayRecoveryReply,
      authority: VerifiedRecoveryControl,
      currentAuthority: () => VerifiedRecoveryControl | null,
    ): AuthenticatedRecoveryRead | null
  }
>()
declare const authenticatedRead: unique symbol
/** Local evidence, never a wire field or caller assertion. */
export type AuthenticatedRecoveryRead = Readonly<{ [authenticatedRead]: true }>
const authenticatedReads = new WeakMap<
  AuthenticatedRecoveryRead,
  {
    attempt: ReplayAttemptRef
    request: Pick<ReplayRecoveryRequest, 'request_id' | 'transport_id' | 'seq'>
    evidence: Extract<
      ReplayRecoveryReply,
      { t: 'control.recovery-result' }
    >['result']
    current: () => boolean
  }
>()
export function prepareAuthenticatedRecoveryRead(
  transport: RecoveryTransport,
  request: ReplayRecoveryRequest,
  authority: VerifiedRecoveryControl,
): boolean {
  return (
    authenticatedRecoveryPeers.get(transport)?.arm(request, authority) ?? false
  )
}
export function verifyAuthenticatedRecoveryRead(
  transport: RecoveryTransport,
  request: ReplayRecoveryRequest,
  reply: ReplayRecoveryReply,
  authority: VerifiedRecoveryControl,
  currentAuthority: () => VerifiedRecoveryControl | null,
): AuthenticatedRecoveryRead | null {
  return (
    authenticatedRecoveryPeers
      .get(transport)
      ?.verify(request, reply, authority, currentAuthority) ?? null
  )
}
export function authenticatedRecoveryEvidence(
  proof: AuthenticatedRecoveryRead,
  attempt: ReplayAttemptRef,
  correlation: Pick<
    ReplayRecoveryRequest,
    'request_id' | 'transport_id' | 'seq'
  >,
) {
  const value = authenticatedReads.get(proof)
  if (
    !value ||
    !value.current() ||
    canonicalize(value.attempt) !== canonicalize(attempt) ||
    value.request.request_id !== correlation.request_id ||
    value.request.transport_id !== correlation.transport_id ||
    value.request.seq !== correlation.seq ||
    value.evidence.status !== 'evidence'
  )
    return null
  return structuredClone(value.evidence.evidence)
}

export function consumeAuthenticatedRecoveryRead(
  proof: AuthenticatedRecoveryRead,
): void {
  authenticatedReads.delete(proof)
}

import {
  CHUNK_SIZE,
  parseOffer,
} from '../../../../../packages/farm-protocol/src/file-transfer.ts'
import type { FileUploadResult } from '../../../../../packages/connector/src/runtime/file-upload.ts'
const uploadReply = z.union([
  z.strictObject({ type: z.literal('accept') }),
  z.strictObject({ type: z.literal('ack') }),
  z.strictObject({
    type: z.literal('result'),
    transfer_id: z.string(),
    ok: z.literal(true),
    library: z.literal(true).optional(),
    printUnsupported: z.literal(true).optional(),
  }),
  z.strictObject({
    type: z.literal('result'),
    transfer_id: z.string(),
    ok: z.literal(false),
    reason: z.enum([
      'unsupported',
      'unauthorized',
      'too-large',
      'timeout',
      'aborted',
      'offline',
      'busy',
      'invalid-transfer',
    ]),
  }),
])
import {
  ControlSessionBinding,
  controlBindingFromDescriptions,
  controlDtlsFingerprint,
  controlBindingHash,
  validateControlSessionBinding,
} from '../../../../../packages/farm-protocol/src/control-session-binding.ts'
import { MAX_PAUSE_CHANNEL_WIRE_BYTES } from '../../../../../packages/farm-protocol/src/pause-channel.ts'
import {
  captureEffectiveRtcDescriptions,
  type EffectiveRtcDescriptions,
} from '../../../../../packages/connector/src/webrtc/rtc-descriptions.ts'
import {
  PauseControlSession,
  PauseExpectedContext,
  PAUSE_PENDING_BYTES,
  pauseSynchronous,
  assertPauseExpected,
  checkPauseEffectiveDescriptions,
  pausePrivateKey,
  type PauseBrowserExpectedContext,
  type PausePhaseFrame,
  type PausePhaseMessage,
  type PauseProofsReady,
  type PauseDataFrame,
  type PauseCommandMessage,
} from '../../../../../packages/connector/src/webrtc/pause-control-session.ts'

type Options = Readonly<{
  privateKey: CryptoKey
  expected: PauseBrowserExpectedContext
  expectedBinding: Promise<unknown>
  authDeadline?: number
  lifetimeDeadline?: number
  onProofsReady?: (value: PauseProofsReady) => void
  onPhase?: (frame: Readonly<PausePhaseFrame>) => void
  /** Optional result handler. Absent keeps the peer metadata only. */
  onData?: (frame: Readonly<PauseDataFrame>) => void
  onTerminal?: (reason: string) => void
}>
function controlOnly(sdp: string) {
  controlDtlsFingerprint(sdp)
  if ((sdp.match(/^m=/gm)?.length ?? 0) !== 1 || !/^m=application /m.test(sdp))
    throw Error('Control-only SDP required')
}
/** Only a single connected DTLS transport and its exact certificate may authenticate this peer. */
export function pauseBrowserCertificate(
  stats: RTCStatsReport,
  expected: string,
): boolean {
  const transports: { remoteCertificateId: string }[] = []
  stats.forEach((report) => {
    if (
      report.type === 'transport' &&
      report.dtlsState === 'connected' &&
      typeof report.remoteCertificateId === 'string'
    )
      transports.push({ remoteCertificateId: report.remoteCertificateId })
  })
  if (transports.length !== 1) return false
  const certificate = stats.get(transports[0]!.remoteCertificateId)
  return (
    certificate?.type === 'certificate' &&
    certificate.fingerprintAlgorithm === 'sha-256' &&
    typeof certificate.fingerprint === 'string' &&
    certificate.fingerprint.toUpperCase() === expected
  )
}
/** Separate browser control peer. Bounded command transport only; no readonly
 * upgrade and no capability verification. */
export class PauseBrowserPeer {
  readonly closed: Promise<void>
  #resolveClosed: () => void = () => {}
  #peer: RTCPeerConnection | undefined
  #fileChannel: RTCDataChannel | undefined
  #fileUsed = false
  #fileReply: ((raw: unknown) => void) | undefined
  #fileReject: (() => void) | undefined
  #channel: RTCDataChannel | undefined
  #recoveryChannel: RTCDataChannel | undefined
  #recoveryTransport: RecoveryTransport | undefined
  #recoveryOptIn = false
  #recoveryCapability: SignedPauseCapabilityV1 | undefined
  #recoveryAdmitted = false
  #recoveryBindingHash: string | undefined
  #session: PauseControlSession
  #options: Options
  #expected: Promise<ControlSessionBinding | undefined>
  #validation: Promise<ControlSessionBinding> | undefined
  #activation: Promise<void> | undefined
  #answerWork: Promise<string> | undefined
  #binding: ControlSessionBinding | undefined
  #effective: EffectiveRtcDescriptions | undefined
  #terminal: string | undefined
  #answerStarted = false
  #offer: string | undefined
  #answer: string | undefined
  #starting = false
  #certificateMatched = false
  #closeCount = 0
  #cleanupFailures = 0
  #resolveGathered: () => void = () => {}
  #terminated: Promise<void>
  #resolveTerminated: () => void = () => {}
  constructor(input: Options) {
    const expected = Object.freeze(PauseExpectedContext.parse(input.expected))
    if (
      expected.accountId === undefined ||
      expected.keyId === undefined ||
      expected.origin === undefined ||
      expected.audience === undefined
    )
      throw Error('Browser control context incomplete')
    pausePrivateKey(input.privateKey)
    this.#options = Object.freeze({
      ...input,
      expected: {
        ...expected,
        accountId: expected.accountId,
        keyId: expected.keyId,
        origin: expected.origin,
        audience: expected.audience,
      },
    })
    this.closed = new Promise((resolve) => {
      this.#resolveClosed = resolve
    })
    this.#terminated = new Promise((resolve) => {
      this.#resolveTerminated = resolve
    })
    this.#session = new PauseControlSession({
      role: 'browser',
      privateKey: input.privateKey,
      expected,
      ...(input.authDeadline !== undefined
        ? { authDeadline: input.authDeadline }
        : {}),
      ...(input.lifetimeDeadline !== undefined
        ? { lifetimeDeadline: input.lifetimeDeadline }
        : {}),
      send: (wire) => this.sendWire(wire),
      onProofsReady: (value) => {
        if (this.current()) return this.#options.onProofsReady?.(value)
      },
      onPhase: (frame) => {
        if (this.current()) return this.#options.onPhase?.(frame)
      },
      ...(this.#options.onData
        ? {
            onData: (frame: Readonly<PauseDataFrame>) => {
              if (this.current()) return this.#options.onData?.(frame)
            },
          }
        : {}),
      onTerminal: (reason) => this.close(reason),
    })
    const weak = new WeakRef(this)
    this.#expected = Promise.resolve(input.expectedBinding)
      .then(async (value) => {
        const owner = weak.deref()
        if (!owner?.current()) return undefined
        owner.#validation = validateControlSessionBinding(value)
        const binding = await owner.#validation
        if (!owner.current()) return undefined
        assertPauseExpected(binding, expected)
        Object.freeze(binding.browser_public_key)
        return Object.freeze(binding)
      })
      .catch(() => {
        weak.deref()?.close('binding-rejected')
        return undefined
      })
    try {
      this.#peer = new RTCPeerConnection({ iceServers: [] })
      this.#peer.onconnectionstatechange = () => {
        if (
          this.#peer &&
          ['closed', 'failed', 'disconnected'].includes(
            this.#peer.connectionState,
          )
        )
          this.close('transport-closed')
      }
      this.#peer.ontrack = (event) => {
        try {
          event.track.stop()
        } catch {
          this.#cleanupFailures++
        } finally {
          this.close('unexpected-media')
        }
      }
      this.#peer.ondatachannel = (event) => {
        const channel = event.channel
        // The Connector-created recovery channel, accepted only after our own
        // answer opted in. Its own close and error end only this channel.
        if (
          channel.label === RECOVERY_CHANNEL_LABEL &&
          this.#recoveryOptIn &&
          !this.#recoveryChannel &&
          this.current() &&
          channel.protocol === '' &&
          channel.ordered &&
          channel.maxPacketLifeTime === null &&
          channel.maxRetransmits === null
        ) {
          this.#recoveryChannel = channel
          let observer:
            | ReturnType<PauseBrowserPeer['authenticateRecoveryTransport']>
            | undefined
          const transport = createRecoveryChannelTransport({
            onSent: (wire) => observer?.sent(wire),
            onReceived: (wire) => observer?.received(wire),
            channel,
            transportId: () => this.#binding?.transport_id ?? '',
            available: () =>
              this.#recoveryOptIn &&
              this.#certificateMatched &&
              !!this.#binding &&
              this.current() &&
              this.#session.diagnostics().proofsReady,
          })
          this.#recoveryTransport = transport
          observer = this.authenticateRecoveryTransport(transport, channel)
          return
        }
        if (
          channel.label === 'file-transfer-v1' &&
          !this.#fileChannel &&
          this.current() &&
          channel.protocol === '' &&
          channel.ordered &&
          channel.maxPacketLifeTime === null &&
          channel.maxRetransmits === null
        ) {
          this.#fileChannel = channel
          channel.onmessage = (message) => this.#fileReply?.(message.data)
          channel.onclose = () => this.#fileReject?.()
          channel.onerror = () => this.#fileReject?.()
          return
        }
        if (
          !this.current() ||
          this.#channel ||
          channel.label !== 'pause-control-v1' ||
          channel.protocol !== '' ||
          !channel.ordered ||
          channel.maxPacketLifeTime !== null ||
          channel.maxRetransmits !== null
        ) {
          try {
            channel.close()
          } catch {
            this.#cleanupFailures++
          } finally {
            this.close('unexpected-channel')
          }
          return
        }
        this.#channel = channel
        channel.onmessage = (message) => {
          if (this.current()) this.#session.receive(message.data)
        }
        channel.onclose = () => this.close('channel-closed')
        channel.onerror = () => this.close('channel-error')
        channel.onopen = () => this.start()
        if (channel.readyState === 'open') this.start()
      }
    } catch (error) {
      this.close('construction-failed')
      throw error
    }
  }
  private current(): boolean {
    if (this.#terminal || !this.#session.active) return false
    if (this.#effective && this.#peer) {
      try {
        const current = captureEffectiveRtcDescriptions(
          this.#peer.localDescription,
          this.#peer.remoteDescription,
        )
        if (this.#binding)
          checkPauseEffectiveDescriptions(
            this.#binding,
            'browser',
            this.#effective,
            current,
          )
        else if (
          current.local.type !== this.#effective.local.type ||
          current.remote.type !== this.#effective.remote.type ||
          current.local.sdp !== this.#effective.local.sdp ||
          current.remote.sdp !== this.#effective.remote.sdp
        )
          throw Error('Description changed')
      } catch {
        this.close('description-changed')
        return false
      }
    }
    return this.#session.active
  }
  answer(offer: string): Promise<string> {
    if (this.#answerWork) {
      this.close('answer-state')
      return Promise.reject(Error('Control answer unavailable'))
    }
    this.#answerWork = this.createAnswer(offer)
    return this.#answerWork
  }
  private async createAnswer(offer: string): Promise<string> {
    if (!this.current() || this.#answerStarted || !this.#peer) {
      this.close('answer-state')
      throw Error('Control answer unavailable')
    }
    this.#answerStarted = true
    try {
      controlOnly(offer)
      this.#offer = offer
      await this.#peer.setRemoteDescription({ type: 'offer', sdp: offer })
      if (!this.current()) throw Error('Control answer expired')
      const answer = await this.#peer.createAnswer()
      if (!this.current()) throw Error('Control answer expired')
      await this.#peer.setLocalDescription(answer)
      if (!this.current()) throw Error('Control answer expired')
      await new Promise<void>((resolve) => {
        this.#resolveGathered = resolve
        if (!this.#peer || this.#peer.iceGatheringState === 'complete') {
          resolve()
          return
        }
        this.#peer.onicegatheringstatechange = () => {
          if (this.#peer?.iceGatheringState === 'complete') resolve()
        }
      })
      if (!this.current()) throw Error('Control answer expired')
      const local = this.#peer.localDescription
      if (!local) throw Error('Control answer missing')
      controlOnly(local.sdp)
      this.#effective = captureEffectiveRtcDescriptions(
        local,
        this.#peer.remoteDescription,
      )
      // Advertised only to a Connector that offered to read it.
      this.#answer = hasSdpLine(offer, REFUSAL_MESSAGE_OFFER_LINE)
        ? withSdpLine(local.sdp, REFUSAL_MESSAGE_ANSWER_LINE)
        : local.sdp
      // The same opted-in pair for the recovery channel. Opt-in is recorded
      // from the transmitted answer, so a line the size limit dropped, or an
      // offer that never carried it, leaves the channel unaccepted.
      if (hasSdpLine(offer, RECOVERY_CHANNEL_OFFER_LINE))
        this.#answer = withSdpLine(this.#answer, RECOVERY_CHANNEL_ANSWER_LINE)
      this.#recoveryOptIn = hasSdpLine(
        this.#answer,
        RECOVERY_CHANNEL_ANSWER_LINE,
      )
      this.start()
      return this.#answer
    } catch (error) {
      this.close('answer-failed')
      throw error
    }
  }
  private start(): void {
    if (
      !this.current() ||
      this.#starting ||
      !this.#offer ||
      !this.#answer ||
      this.#channel?.readyState !== 'open'
    )
      return
    this.#starting = true
    this.#activation = this.activate(this.#answer, this.#offer).catch(() =>
      this.close('certificate-or-binding'),
    )
  }
  private async activate(local: string, remote: string): Promise<void> {
    const expected = await Promise.race([
      this.#expected,
      this.#terminated.then(() => undefined),
    ])
    if (!expected || !this.current()) return
    const binding = await controlBindingFromDescriptions(
      expected,
      'browser',
      local,
      remote,
    )
    if (!this.current() || !this.#peer) return
    this.#binding = binding
    this.#recoveryBindingHash = await controlBindingHash(binding)
    if (!this.current()) return
    const stats = await this.#peer.getStats()
    if (!this.current()) return
    if (!pauseBrowserCertificate(stats, binding.connector_dtls))
      throw Error('Actual control certificate mismatch')
    this.#certificateMatched = true
    if (this.current()) await this.#session.activate(binding)
  }
  private sendWire(wire: string): void {
    const channel = this.#channel,
      size = new TextEncoder().encode(wire).byteLength
    if (
      !this.current() ||
      channel?.readyState !== 'open' ||
      size > MAX_PAUSE_CHANNEL_WIRE_BYTES ||
      !Number.isSafeInteger(channel.bufferedAmount) ||
      channel.bufferedAmount < 0 ||
      channel.bufferedAmount + size > PAUSE_PENDING_BYTES
    )
      throw Error('Control outbound unavailable')
    if (!this.current()) throw Error('Control deadline')
    channel.send(wire)
    if (
      !Number.isSafeInteger(channel.bufferedAmount) ||
      channel.bufferedAmount < 0 ||
      channel.bufferedAmount > PAUSE_PENDING_BYTES
    )
      throw Error('Control outbound limit')
  }
  sendPhase(input: PausePhaseMessage): boolean {
    if (!this.current()) return false
    let capability: SignedPauseCapabilityV1 | undefined
    if (input.t === 'control.capability') {
      this.#recoveryAdmitted = false
      this.#recoveryCapability = undefined
      try {
        capability = SignedPauseCapabilityV1.parse(
          decodePauseCapability(input.wire),
        )
      } catch {
        return false
      }
    }
    if (input.t === 'control.admission-proof') {
      try {
        const challenge = decodePauseAdmissionProof(input.wire).challenge
        const issued = this.#recoveryCapability
        if (
          !issued ||
          challenge.admission_nonce !== issued.admission_nonce ||
          challenge.control_binding_sha256 !== issued.control_binding_sha256 ||
          challenge.transport_id !== issued.transport_id ||
          challenge.browser_thumbprint !== issued.browser_thumbprint ||
          challenge.account_id !== issued.account_id ||
          challenge.origin !== issued.origin ||
          challenge.farm_id !== issued.farm_id ||
          challenge.agent_id !== issued.agent_id ||
          challenge.assignment_id !== issued.assignment_id ||
          challenge.key_id !== issued.key_id ||
          challenge.audience !== issued.audience
        )
          return false
      } catch {
        return false
      }
    }
    if (!this.#session.sendPhase(input)) return false
    if (capability) this.#recoveryCapability = capability
    if (input.t === 'control.admission-proof' && this.#recoveryCapability)
      this.#recoveryAdmitted = true
    return true
  }
  private authenticateRecoveryTransport(
    transport: RecoveryTransport,
    channel: RTCDataChannel,
  ) {
    const peer = this.#peer
    const admitted = (authority: VerifiedRecoveryControl) => {
      const capability = this.#recoveryCapability
      const binding = this.#binding
      const at = Date.now()
      if (
        !peer ||
        peer !== this.#peer ||
        channel !== this.#recoveryChannel ||
        transport !== this.#recoveryTransport ||
        !this.current() ||
        !transport.negotiated() ||
        !this.#certificateMatched ||
        !this.#session.diagnostics().proofsReady ||
        !this.#recoveryAdmitted ||
        !capability ||
        !binding ||
        at < capability.issued_at ||
        at >= capability.expires_at ||
        at < binding.issued_at ||
        at >= binding.expires_at
      )
        return false
      const keys = [
        'account_id',
        'key_id',
        'browser_thumbprint',
        'origin',
        'farm_id',
        'agent_id',
        'assignment_id',
        'transport_id',
        'connector_fingerprint',
      ] as const
      if (
        keys.some(
          (key) =>
            authority[key] !== capability[key] ||
            capability[key] !== binding[key],
        )
      )
        return false
      return (
        capability.control_binding_sha256 === this.#recoveryBindingHash &&
        capability.credential_jti === binding.credential_jti &&
        capability.audience === binding.audience &&
        canonicalize(capability.browser_public_key) ===
          canonicalize(binding.browser_public_key) &&
        authority.printer_key === capability.printer_key &&
        authority.role === capability.role &&
        authority.issued_at === capability.issued_at &&
        authority.expires_at === capability.expires_at &&
        canonicalize([...authority.actions].sort()) ===
          canonicalize([...capability.actions].sort()) &&
        authority.actions.includes('start_library_print')
      )
    }
    let armed: {
      request: ReplayRecoveryRequest
      authority: string
      capability: SignedPauseCapabilityV1 | undefined
      sent: boolean
      reply: string | null
      deadline: number
    } | null = null
    let lastSeq = -1
    const usedRequests = new Set<string>()
    authenticatedRecoveryPeers.set(transport, {
      arm: (request, authority) => {
        armed = null
        if (
          request.t !== 'control.recovery-read' ||
          !admitted(authority) ||
          request.seq <= lastSeq ||
          usedRequests.has(request.request_id) ||
          usedRequests.size >= 8
        )
          return false
        const keys = [
          'account_id',
          'key_id',
          'browser_thumbprint',
          'origin',
          'farm_id',
          'agent_id',
          'assignment_id',
          'printer_key',
        ] as const
        if (
          keys.some((key) => request.attempt[key] !== authority[key]) ||
          request.transport_id !== authority.transport_id
        )
          return false
        lastSeq = request.seq
        usedRequests.add(request.request_id)
        armed = {
          deadline: Date.now() + 5000,
          request: structuredClone(request),
          authority: canonicalize(authority),
          capability: this.#recoveryCapability,
          sent: false,
          reply: null,
        }
        return true
      },
      verify: (request, reply, authority, currentAuthority) => {
        const entry = armed
        armed = null
        const current = () =>
          !!entry &&
          Date.now() < entry.deadline &&
          admitted(authority) &&
          entry.capability === this.#recoveryCapability &&
          canonicalize(currentAuthority()) === entry.authority
        if (
          !entry?.sent ||
          !current() ||
          entry.authority !== canonicalize(authority) ||
          canonicalize(entry.request) !== canonicalize(request) ||
          entry.reply !== canonicalize(reply) ||
          !replayRecoveryReplyMatches(request, reply) ||
          reply.t !== 'control.recovery-result' ||
          reply.result.status !== 'evidence'
        )
          return null
        const proof = Object.freeze({}) as AuthenticatedRecoveryRead
        authenticatedReads.set(proof, {
          attempt: structuredClone(request.attempt),
          request: {
            request_id: request.request_id,
            transport_id: request.transport_id,
            seq: request.seq,
          },
          evidence: structuredClone(reply.result),
          current,
        })
        return proof
      },
    })
    return {
      sent: (wire: string) => {
        if (armed && wire === encodeReplayRecoveryRequest(armed.request))
          armed.sent = true
      },
      received: (wire: unknown) => {
        const entry = armed
        if (!entry?.sent) return
        try {
          const reply = decodeReplayRecoveryReply(wire)
          if (replayRecoveryReplyMatches(entry.request, reply))
            entry.reply = canonicalize(reply)
        } catch {
          /* Malformed frames cannot attest. */
        }
      },
    }
  }
  /** Browser only command. The peer never emits a result. */
  sendCommand(command: PauseCommandMessage): boolean {
    if (!this.#options.onData) return false
    return this.current() && this.#session.sendCommand(command)
  }
  async listFiles(
    printerKey: string,
    directory?: string,
    download?: string,
    config?: FileListExtra,
  ): Promise<FileListResult> {
    const request = FileListRequest.parse({
      ...config,
      type: 'files.list',
      directory,
      download,
      request_id: crypto.randomUUID(),
      printer_key: printerKey,
    })
    const channel = this.#fileChannel
    if (
      !this.current() ||
      !this.#binding ||
      !this.#certificateMatched ||
      !this.#session.diagnostics().proofsReady ||
      !channel ||
      channel.readyState !== 'open' ||
      this.#fileReply ||
      this.#fileUsed
    )
      throw Error('File list unavailable')
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        this.#fileReply = undefined
        this.#fileReject = undefined
      }
      const failed = () => {
        cleanup()
        channel.close()
        reject(Error('File list closed'))
      }
      const timer = setTimeout(failed, 35000)
      this.#fileReject = failed
      this.#fileReply = (raw) => {
        try {
          if (
            !this.current() ||
            typeof raw !== 'string' ||
            new TextEncoder().encode(raw).byteLength > MAX_FILE_LIST_WIRE_BYTES
          )
            throw Error('Invalid file list')
          const result = FileListResponse.parse(JSON.parse(raw))
          if (
            result.request_id !== request.request_id ||
            result.printer_key !== printerKey
          )
            throw Error('Invalid file list correlation')
          if (
            result.ok &&
            (result.download !== undefined) !==
              (download !== undefined ||
                (config !== undefined &&
                  'configPath' in config &&
                  config.configPath !== undefined))
          )
            throw Error('Unexpected file response')
          cleanup()
          resolve(result)
        } catch {
          failed()
        }
      }
      try {
        if (channel.bufferedAmount > CHUNK_SIZE * 4)
          throw Error('File channel unavailable')
        channel.send(JSON.stringify(request))
      } catch {
        failed()
      }
    })
  }
  async sendFile(
    input: unknown,
    file: Blob,
    signal?: AbortSignal,
    onProgress?: (sentBytes: number) => void,
  ): Promise<FileUploadResult> {
    const offer = parseOffer(input)
    const channel = this.#fileChannel
    if (
      !this.current() ||
      !this.#binding ||
      !this.#certificateMatched ||
      !this.#session.diagnostics().proofsReady ||
      !channel ||
      channel.readyState !== 'open' ||
      this.#fileUsed ||
      !!this.#fileReply ||
      file.size !== offer.size
    )
      throw Error('File transfer unavailable')
    this.#fileUsed = true
    const request = (
      wire: string | ArrayBuffer,
    ): Promise<z.infer<typeof uploadReply>> =>
      new Promise((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', aborted)
          this.#fileReply = undefined
          this.#fileReject = undefined
        }
        const failed = () => {
          cleanup()
          reject(Error('File transfer closed'))
        }
        const aborted = () => {
          cleanup()
          channel.close()
          reject(Error('File transfer aborted'))
        }
        const timer = setTimeout(failed, 35000)
        this.#fileReject = failed
        this.#fileReply = (raw) => {
          try {
            if (typeof raw !== 'string' || raw.length > 2048)
              throw Error('Invalid upload reply')
            const result = uploadReply.parse(JSON.parse(raw))
            cleanup()
            resolve(result)
          } catch {
            failed()
          }
        }
        signal?.addEventListener('abort', aborted, { once: true })
        if (signal?.aborted) return aborted()
        try {
          if (
            !this.current() ||
            channel.readyState !== 'open' ||
            channel.bufferedAmount > CHUNK_SIZE * 4
          )
            throw Error('File channel unavailable')
          if (typeof wire === 'string') channel.send(wire)
          else channel.send(wire)
        } catch {
          failed()
        }
      })
    const result = (reply: z.infer<typeof uploadReply>): FileUploadResult => {
      if (reply.type !== 'result' || reply.transfer_id !== offer.transfer_id)
        throw Error('Invalid upload result')
      return reply
    }
    try {
      const accepted = await request(JSON.stringify(offer))
      if (accepted.type === 'result') return result(accepted)
      if (accepted.type !== 'accept') throw Error('Invalid upload reply')
      let sequence = 0
      for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
        const bytes = await file
          .slice(offset, offset + CHUNK_SIZE)
          .arrayBuffer()
        const frame = new ArrayBuffer(bytes.byteLength + 4)
        new DataView(frame).setUint32(0, sequence++)
        new Uint8Array(frame, 4).set(new Uint8Array(bytes))
        const ack = await request(frame)
        if (ack.type === 'result') return result(ack)
        if (ack.type !== 'ack') throw Error('Invalid upload reply')
        onProgress?.(Math.min(offset + bytes.byteLength, file.size))
      }
      return result(await request(JSON.stringify({ type: 'complete' })))
    } finally {
      channel.close()
    }
  }
  /**
   * The recovery transport of the current mutually opted-in peer, or
   * `undefined` when there is no accepted channel. Returning it grants nothing:
   * every request still carries the parent's fresh verified control facts.
   */
  recoveryTransport(): RecoveryTransport | undefined {
    const transport = this.#recoveryTransport
    if (!this.current() || !transport || !transport.negotiated())
      return undefined
    return transport
  }
  close(reason = 'closed'): void {
    if (this.#terminal) return
    this.#terminal = reason.slice(0, 64) || 'closed'
    this.#closeCount++
    this.#resolveTerminated()
    this.#resolveGathered()
    this.#session.close(this.#terminal)
    this.#fileReject?.()
    for (const cleanup of [
      () => {
        if (this.#channel) {
          this.#channel.onmessage = null
          this.#channel.onopen = null
          this.#channel.onclose = null
          this.#channel.onerror = null
        }
      },
      () => {
        if (this.#recoveryChannel) {
          this.#recoveryChannel.onmessage = null
          this.#recoveryChannel.onclose = null
          this.#recoveryChannel.onerror = null
        }
      },
      () => this.#recoveryChannel?.close(),
      () => this.#fileChannel?.close(),
      () => this.#channel?.close(),
      () => {
        if (this.#peer) {
          this.#peer.ondatachannel = null
          this.#peer.ontrack = null
          this.#peer.onconnectionstatechange = null
          this.#peer.onicegatheringstatechange = null
        }
      },
      () => this.#peer?.close(),
    ]) {
      try {
        cleanup()
      } catch {
        this.#cleanupFailures++
      }
    }
    try {
      pauseSynchronous(() => this.#options.onTerminal?.(this.#terminal!))
    } catch {
      this.#cleanupFailures++
    }
    void Promise.allSettled([
      this.#session.closed,
      ...(this.#activation ? [this.#activation] : []),
      ...(this.#validation ? [this.#validation] : []),
      ...(this.#answerWork ? [this.#answerWork] : []),
    ]).then(() => this.#resolveClosed())
  }
  diagnostics() {
    return Object.freeze({
      ...this.#session.diagnostics(),
      certificateMatched: this.#certificateMatched,
      closeCount: this.#closeCount,
      cleanupFailures: this.#cleanupFailures,
    })
  }
}
