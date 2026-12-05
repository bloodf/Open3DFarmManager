import {
  EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
  EXPANDED_INVENTORY_SERVICE_SUPPORT_HEADER,
  EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
} from '../../../farm-protocol/src/expanded-inventory-negotiation.ts'
import {
  API_DISPATCH_QUERY_SUPPORT_HEADER,
  API_SPOOL_QUERY_SUPPORT_HEADER,
  API_QUERY_SUPPORT_HEADER,
  type ApiQueryReply,
  type ApiQueryRequest,
} from '../../../farm-protocol/src/api-query.ts'
import {
  API_REFUSAL_MESSAGE_SUPPORT_HEADER,
  withoutRefusalMessage,
} from '../../../farm-protocol/src/api-envelope.ts'
import { MAX_PAUSE_SIGNALLING_WIRE_BYTES } from '../../../farm-protocol/src/pause-signalling.ts'
import { assignmentSetDigest } from '../../../farm-protocol/src/rtc-assignment-set.ts'
import {
  immutableAdmission,
  runSynchronous,
  snapshotAssignmentRefs,
  type VerifiedRtcAdmission,
  type GenuineStatusOptions,
} from '../webrtc/readonly-session.ts'
import { createHash, createPublicKey } from 'node:crypto'
import { canonicalize } from '../../../farm-protocol/src/canonical.ts'
import {
  PairingProofOrigin,
  PairingProofAudience,
} from '../../../farm-protocol/src/pairing-proof.ts'
import {
  SignallingClientControl,
  type SignallingServerFrame,
  MAX_SIGNALLING_SOCKET_BYTES,
} from '../../../farm-protocol/src/signalling-socket.ts'
import { RtcSessionBinding } from '../../../farm-protocol/src/rtc-session-binding.ts'
import { ConnectorIdentity } from '../identity/store.ts'
import {
  SignallingClientChannel,
  type SocketPort,
  type ConnectorInventoryAdapter,
  type SignallingSocketAttempt,
  type ChannelClock,
} from '../webrtc/signalling-client-channel.ts'
import type { ReadonlyConnectorPeer } from '../webrtc/readonly-peer.ts'
type NativeSocket = {
  readyState: number
  protocol: string
  bufferedAmount: number
  send(wire: string, done: (error?: Error) => void): void
  on(event: 'open' | 'error' | 'close', handler: () => void): unknown
  on(
    event: 'message',
    handler: (data: import('ws').RawData, binary: boolean) => void,
  ): unknown
  off(event: 'open' | 'error' | 'close', handler: () => void): unknown
  off(
    event: 'message',
    handler: (data: import('ws').RawData, binary: boolean) => void,
  ): unknown
  terminate(): void
}
type WsOptions = {
  rejectUnauthorized: true
  maxPayload: number
  perMessageDeflate: false
  followRedirects: false
  allowSynchronousEvents: true
  skipUTF8Validation: false
  maxFragments: number
  maxBufferedChunks: number
  autoPong: false
  headers?: Record<string, string>
}
type WsConstructor = new (
  url: URL,
  protocol: string,
  options: WsOptions,
) => NativeSocket
/** Startup flags must precede EVERY ws import in the process. A cached earlier
 * import cannot be retroactively attested as addon-free. No environment mutation.
 */
export function connectorSocket(
  url: string,
  load: () => Promise<{ WebSocket: WsConstructor }> = () => import('ws'),
  supportsApiQueries = false,
  inventoryProtocol?: string,
): Promise<SocketPort> {
  return fixedConnectorSocket(
    url,
    '/api/signalling/connector',
    inventoryProtocol === EXPANDED_INVENTORY_SIGNALLING_PROTOCOL
      ? inventoryProtocol
      : 'open3dfarm.signalling.v1',
    MAX_SIGNALLING_SOCKET_BYTES,
    load,
    supportsApiQueries,
  )
}
export function pauseConnectorSocket(
  url: string,
  load: () => Promise<{ WebSocket: WsConstructor }> = () => import('ws'),
): Promise<SocketPort> {
  return fixedConnectorSocket(
    url,
    '/api/signalling/pause-connector',
    'open3dfarm.pause-signalling.v1',
    MAX_PAUSE_SIGNALLING_WIRE_BYTES,
    load,
  )
}
async function fixedConnectorSocket(
  url: string,
  path: '/api/signalling/connector' | '/api/signalling/pause-connector',
  protocol:
    | 'open3dfarm.signalling.v1'
    | 'open3dfarm.pause-signalling.v1'
    | typeof EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
  maxPayload: number,
  load: () => Promise<{ WebSocket: WsConstructor }>,
  supportsApiQueries = false,
): Promise<SocketPort> {
  if (
    process.env.WS_NO_BUFFER_UTIL !== '1' ||
    process.env.WS_NO_UTF_8_VALIDATE !== '1'
  )
    throw Error('Pure JS WebSocket startup flags required')
  const target = new URL(url)
  if (
    target.protocol !== 'wss:' ||
    target.pathname !== path ||
    target.search ||
    target.hash ||
    target.username ||
    target.password
  )
    throw Error('Invalid signalling destination')
  const module = await load()
  const options: Readonly<WsOptions> = Object.freeze({
    rejectUnauthorized: true,
    maxPayload,
    perMessageDeflate: false,
    followRedirects: false,
    allowSynchronousEvents: true,
    skipUTF8Validation: false,
    maxFragments: 16,
    maxBufferedChunks: 16,
    autoPong: false,
    ...(protocol === EXPANDED_INVENTORY_SIGNALLING_PROTOCOL &&
    !supportsApiQueries
      ? {
          headers: {
            [EXPANDED_INVENTORY_SERVICE_SUPPORT_HEADER]:
              EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
          },
        }
      : {}),
    ...(supportsApiQueries
      ? {
          headers: {
            ...(protocol === EXPANDED_INVENTORY_SIGNALLING_PROTOCOL
              ? {
                  [EXPANDED_INVENTORY_SERVICE_SUPPORT_HEADER]:
                    EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
                }
              : {}),
            [API_QUERY_SUPPORT_HEADER]: '1',
            [API_DISPATCH_QUERY_SUPPORT_HEADER]: '1',
            [API_SPOOL_QUERY_SUPPORT_HEADER]: '1',
            [API_REFUSAL_MESSAGE_SUPPORT_HEADER]: '1',
          },
        }
      : {}),
  })
  const socket = new module.WebSocket(target, protocol, options)
  const ignore = () => {}
  socket.on('error', ignore)
  const closed = new Promise<void>((resolve) => socket.on('close', resolve))
  return {
    ...(path === '/api/signalling/connector'
      ? { selectedProtocol: () => socket.protocol }
      : {}),
    isOpen: () => socket.readyState === 1,
    bufferedBytes: () => socket.bufferedAmount,
    send: (wire, done) =>
      socket.send(wire, (error) => done(error ?? undefined)),
    bind: (handlers) => {
      const open = () =>
        socket.protocol === protocol ? handlers.open() : handlers.error()
      const message = (data: import('ws').RawData, binary: boolean) => {
        // ws delivers text as Buffer by default. Check before decoding/copying.
        if (binary || !Buffer.isBuffer(data) || data.byteLength > maxPayload) {
          handlers.error()
          return
        }
        handlers.message(data.toString('utf8'))
      }
      socket.on('open', open)
      socket.on('message', message)
      socket.on('error', handlers.error)
      socket.on('close', handlers.close)
      return () => {
        socket.off('open', open)
        socket.off('message', message)
        socket.off('error', handlers.error)
        socket.off('close', handlers.close)
      }
    },
    close: () => socket.terminate(),
    waitClosed: () => closed,
  }
}
type Peer = Pick<ReadonlyConnectorPeer, 'offer' | 'answer' | 'close'> &
  Partial<
    Pick<
      ReadonlyConnectorPeer,
      | 'sendStatus'
      | 'diagnostics'
      | 'bufferedStatusAmount'
      | 'rfidOfferSupport'
      | 'mountInventory'
      | 'closeInventory'
    >
  >
type PeerOptions = ConstructorParameters<typeof ReadonlyConnectorPeer>[0]
type Scope = {
  url: string
  origin: string
  audience: string
  agentId: string
  farmId: string
  jti: string
  token: string
  identity: ConnectorIdentity
  /** Validated local ICE bind address; default loopback. */
  bindAddress?: string
}
type Options = {
  /** Server-confirmed inbox availability only, never RTC or printer authority. */
  onInboxReady?: () => void
  genuineStatus?: GenuineStatusOptions
  onVerifiedAdmission?: (admission: VerifiedRtcAdmission) => void
  onTerminal?: (reason: string) => void
  /**
   * Server reread current enrollment, credential and revocation state for this
   * credential-authenticated inbox. The only source for the offline authority
   * tracker's confirm(); never fed by RTC or browser frames.
   */
  onAuthorityConfirm?: (serverSeq: number) => void
  /** Server reread failed: cached authority must go stale immediately. */
  onAuthorityRevoked?: (serverSeq: number) => void
  onApiQuery?: (
    frame: ApiQueryRequest,
    report: (reply: ApiQueryReply) => void,
  ) => void
  onApiCommand?: (
    frame: Extract<SignallingServerFrame, { t: 'connector.api-command' }>,
    report: (wire: string) => void,
  ) => void
  inventory?: ConnectorInventoryAdapter
  /**
   * Owner-supplied expanded inventory mount for one admitted transport. Absent
   * keeps every peer free of an inventory channel. Supplying it never creates
   * a channel by itself: mutual support on this transport's socket and a
   * current authenticated observation are still required.
   */
  inventoryMount?: (
    transportId: () => string | undefined,
  ) => NonNullable<PeerOptions['inventory']> | undefined
  socketFactory?: (
    attempt: SignallingSocketAttempt,
  ) => SocketPort | Promise<SocketPort>
  peerFactory?: (input: PeerOptions) => Peer | Promise<Peer>
  /** Opt-in camera media per peer; violations close this session. */
  cameraMedia?: (
    onViolation: (reason: string) => void,
  ) => NonNullable<PeerOptions['cameraMedia']>
  clock?: ChannelClock
}
/** Detached client. Server 0014 PoP/current-authority checks remain mandatory.
 * JWT/lookup IDs and challenge generation grant no transport or command authority.
 * Native RTC binds the configured ICE address (`rtc.bindAddress`, loopback by
 * default); this client passes it through and does not broaden networking itself.
 */
export class AuthenticatedConnectorSignallingClient {
  #scope: Readonly<Scope>
  #channel: SignallingClientChannel
  #options: Readonly<Options>
  #begin: Extract<SignallingClientControl, { t: 'connector.begin' }>
  #phase:
    | 'open'
    | 'inbox-challenge'
    | 'inbox-ready'
    | 'context-request'
    | 'context-challenge'
    | 'rtc-ready'
    | 'answer'
    | 'binding'
    | 'active' = 'open'
  #inboxId: string | undefined
  #inboxGeneration = 0
  #inboxNonce: string | undefined
  #contextId: string | undefined
  #contextNonce: string | undefined
  #publicKey: string
  #fingerprint: string
  #thumbprint: string
  #tokenHash: string
  #admission: VerifiedRtcAdmission | undefined
  #admissionListener: ((admission: VerifiedRtcAdmission) => void) | undefined
  #subscribed = false
  #terminalListener: ((reason: string) => void) | undefined
  #terminalSubscribed = false
  #peer: Peer | undefined
  #peerFactorySettlement: Promise<void> = Promise.resolve()
  #peerCloseFailed = false
  #disposal: Promise<void> | undefined
  #retry: ReturnType<typeof setTimeout> | undefined
  #completion: Promise<void> | undefined
  #resolve: () => void = () => {}
  #reject: (error: Error) => void = () => {}
  #resolveBinding: (value: unknown) => void = () => {}
  #binding = new Promise<unknown>((resolve) => {
    this.#resolveBinding = resolve
  })
  constructor(scope: Scope, options: Options = {}) {
    const begin = SignallingClientControl.parse({
      v: 1,
      t: 'connector.begin',
      farm_id: scope.farmId,
      agent_id: scope.agentId,
      jti: scope.jti,
      token: scope.token,
    })
    // Discriminant narrowing is retained after the authoritative parser.
    if (begin.t !== 'connector.begin') throw Error('Connector begin expected')
    this.#begin = begin
    const origin = PairingProofOrigin.parse(scope.origin),
      audience = PairingProofAudience.parse(scope.audience)
    const target = new URL(scope.url)
    if (
      target.protocol !== 'wss:' ||
      target.host !== new URL(origin).host ||
      target.pathname !== '/api/signalling/connector' ||
      target.search ||
      target.hash ||
      target.username ||
      target.password
    )
      throw Error('Signalling origin mismatch')
    this.#scope = Object.freeze({ ...scope, origin, audience })
    this.#options = Object.freeze({
      ...options,
      ...(options.genuineStatus
        ? {
            genuineStatus: Object.freeze({
              ...options.genuineStatus,
              assignmentRefs: snapshotAssignmentRefs(
                options.genuineStatus.assignmentRefs,
                scope.agentId,
              ),
            }),
          }
        : {}),
    })
    this.#publicKey = scope.identity.publicKeySpki
    this.#fingerprint = scope.identity.fingerprint
    const jwk = createPublicKey({
      key: Buffer.from(this.#publicKey, 'base64url'),
      format: 'der',
      type: 'spki',
    }).export({ format: 'jwk' })
    if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string')
      throw Error('Expected owned Ed25519 public JWK')
    // RFC7638 public members, through the existing canonicalizer, matching server.
    this.#thumbprint = createHash('sha256')
      .update(canonicalize({ crv: 'Ed25519', kty: 'OKP', x: jwk.x }))
      .digest('base64url')
    this.#tokenHash = createHash('sha256')
      .update(scope.token)
      .digest('base64url')
    // The owner-installed read mount can share the admitted inbox. A bare
    // control adapter cannot opt an API-capable client into the extension.
    this.#channel = new SignallingClientChannel({
      ...(options.inventory &&
      (options.inventoryMount || (!options.onApiCommand && !options.onApiQuery))
        ? {
            inventory: {
              adapter: {
                onControl: async (control, sendProof) => {
                  await options.inventory?.onControl(control, sendProof)
                  if (!this.#channel.current()) return
                  // Owner-driven triggers only. A control can never create a
                  // channel on its own: the peer still requires mutual support
                  // and a current authenticated observation.
                  if (control.t === 'connector.inventory-role-observation')
                    this.#peer?.mountInventory?.()
                  else if (control.t === 'rtc.inventory-unavailable')
                    this.#peer?.closeInventory?.('inventory-unavailable')
                },
              },
              transportId: () =>
                this.#phase === 'active' ? this.#contextId : undefined,
            },
          }
        : {}),
      ...(options.clock ? { clock: options.clock } : {}),
      onOpen: () => {
        if (this.#phase !== 'open') throw Error('Unexpected open')
        this.#phase = 'inbox-challenge'
        this.#channel.send(this.#begin)
      },
      onFrame: (frame) => this.frame(frame),
      onTerminal: (reason) => {
        clearTimeout(this.#retry)
        this.#admissionListener = undefined
        this.#admission = undefined
        const terminalListener = this.#terminalListener
        this.#terminalListener = undefined
        const peer = this.#peer
        this.#peer = undefined
        try {
          try {
            peer?.close(reason)
          } catch {
            this.#peerCloseFailed = true
          }
        } finally {
          this.#reject(Error('Signalling readonly: ' + reason))
          try {
            runSynchronous(() => terminalListener?.(reason))
          } finally {
            runSynchronous(() => this.#options.onTerminal?.(reason))
          }
        }
      },
    })
  }
  start(): Promise<void> {
    if (this.#completion) return this.#completion
    this.#completion = new Promise((resolve, reject) => {
      this.#resolve = resolve
      this.#reject = reject
    })
    void this.#completion.catch(() => {})
    if (!this.#channel.current()) {
      this.#reject(Error('Client terminal'))
      return this.#completion
    }
    this.#channel.connect(
      this.#options.socketFactory ??
        ((attempt) =>
          connectorSocket(
            this.#scope.url,
            undefined,
            this.#options.onApiQuery !== undefined,
            attempt.protocol,
          )),
    )
    return this.#completion
  }
  private validateChallenge(
    c: Extract<
      SignallingServerFrame,
      { t: 'connector.inbox-challenge' }
    >['challenge'],
    connectionId: string,
  ) {
    const s = this.#scope,
      now = this.#channel.wallNow()
    if (
      c.agent_id !== s.agentId ||
      c.farm_id !== s.farmId ||
      c.jti !== s.jti ||
      c.connection_id !== connectionId ||
      c.origin !== s.origin ||
      c.audience !== s.audience ||
      c.purpose !== 'signalling' ||
      c.public_key_spki !== this.#publicKey ||
      c.fingerprint !== this.#fingerprint ||
      c.thumbprint !== this.#thumbprint ||
      c.token_hash !== this.#tokenHash ||
      now < c.issued_at ||
      now >= c.expires_at
    )
      throw Error('Untrusted credential challenge')
  }
  private proof(
    c: Extract<
      SignallingServerFrame,
      { t: 'connector.inbox-challenge' }
    >['challenge'],
    connectionId: string,
  ) {
    return this.#scope.identity.signCredentialProof({
      challenge: c,
      token: this.#scope.token,
      expectedOrigin: this.#scope.origin,
      expectedAudience: this.#scope.audience,
      expectedPurpose: 'signalling',
      expectedConnectionId: connectionId,
      now: this.#channel.wallNow(),
    })
  }
  private async frame(frame: SignallingServerFrame) {
    if (!this.#channel.current()) return
    if (frame.t === 'connector.api-query') {
      if (
        this.#phase === 'open' ||
        this.#phase === 'inbox-challenge' ||
        this.#phase === 'inbox-ready'
      )
        throw Error('Unexpected API query')
      runSynchronous(() =>
        this.#options.onApiQuery?.(frame, (reply) => this.#channel.send(reply)),
      )
      return
    }
    if (frame.t === 'connector.api-command') {
      if (
        this.#phase === 'open' ||
        this.#phase === 'inbox-challenge' ||
        this.#phase === 'inbox-ready'
      )
        throw Error('Unexpected API command')
      runSynchronous(() =>
        this.#options.onApiCommand?.(frame, (wire) => {
          this.#channel.send({
            v: 1,
            t: 'connector.api-result',
            wire: frame.refusal_message ? wire : withoutRefusalMessage(wire),
          })
        }),
      )
      return
    }
    if (
      frame.t === 'connector.authority-confirm' ||
      frame.t === 'connector.authority-revoked'
    ) {
      // Accepted only after the server admitted this inbox's credential proof.
      if (
        this.#phase === 'open' ||
        this.#phase === 'inbox-challenge' ||
        this.#phase === 'inbox-ready'
      )
        throw Error('Unexpected authority frame')
      if (frame.t === 'connector.authority-revoked') {
        runSynchronous(() =>
          this.#options.onAuthorityRevoked?.(frame.server_seq),
        )
        return
      }
      if (
        frame.farm_id !== this.#scope.farmId ||
        frame.agent_id !== this.#scope.agentId ||
        frame.credential_jti !== this.#scope.jti
      )
        throw Error('Authority confirmation scope mismatch')
      runSynchronous(() => this.#options.onAuthorityConfirm?.(frame.server_seq))
      return
    }
    if (frame.t === 'retry') {
      const expected =
        this.#phase === 'inbox-challenge'
          ? 'inbox'
          : this.#phase === 'context-challenge'
            ? 'context'
            : undefined
      if (frame.phase !== expected || this.#retry)
        throw Error('Unexpected retry')
      const end = this.#channel.deadlines().authDeadline
      if (
        end === undefined ||
        this.#channel.now() + frame.retry_after_ms >= end
      )
        throw Error('Retry exceeds original admission')
      this.#retry = setTimeout(() => {
        this.#retry = undefined
        if (this.#channel.current()) {
          try {
            this.#channel.send({ v: 1, t: 'connector.retry' })
          } catch {
            /* send already closed the channel */
          }
        }
      }, frame.retry_after_ms)
      return
    }
    if (
      frame.t === 'connector.inbox-challenge' &&
      this.#phase === 'inbox-challenge' &&
      !this.#inboxId
    ) {
      clearTimeout(this.#retry)
      this.#retry = undefined
      const c = frame.challenge
      this.validateChallenge(c, c.connection_id) // First TLS-authenticated inbox UUID, pinned once.
      this.#channel.beginContext(c.expires_at)
      if (!this.#channel.current()) return
      this.#inboxId = c.connection_id
      this.#inboxGeneration = c.generation
      this.#inboxNonce = c.nonce
      const signature = this.proof(c, this.#inboxId)
      if (!this.#channel.current()) return
      this.#phase = 'inbox-ready'
      this.#channel.send({ v: 1, t: 'connector.inbox-proof', signature })
      return
    }
    if (
      frame.t === 'connector.inbox-ready' &&
      this.#phase === 'inbox-ready' &&
      frame.inbox_id === this.#inboxId
    ) {
      this.#channel.capLease(frame)
      this.#channel.completeAdmission()
      this.#phase = 'context-request'
      runSynchronous(() => this.#options.onInboxReady?.())
      return
    }
    if (
      frame.t === 'connector.context-request' &&
      this.#phase === 'context-request' &&
      frame.transport_id !== this.#inboxId
    ) {
      this.#contextId = frame.transport_id
      this.#channel.beginContext(frame.expires_at)
      if (!this.#channel.current()) return
      this.#phase = 'context-challenge'
      this.#channel.send({
        v: 1,
        t: 'connector.attach',
        token: this.#scope.token,
      })
      return
    }
    if (
      frame.t === 'connector.context-challenge' &&
      this.#phase === 'context-challenge' &&
      this.#contextId
    ) {
      clearTimeout(this.#retry)
      this.#retry = undefined
      const c = frame.challenge
      this.validateChallenge(c, this.#contextId)
      if (c.generation <= this.#inboxGeneration || c.nonce === this.#inboxNonce)
        throw Error('Replayed context challenge')
      this.#channel.beginContext(c.expires_at)
      if (!this.#channel.current()) return
      this.#contextNonce = c.nonce
      const signature = this.proof(c, this.#contextId)
      if (!this.#channel.current()) return
      this.#phase = 'rtc-ready'
      this.#channel.send({ v: 1, t: 'connector.context-proof', signature })
      return
    }
    if (
      frame.t === 'rtc.ready' &&
      this.#phase === 'rtc-ready' &&
      frame.transport_id === this.#contextId
    ) {
      this.#channel.capLease(frame)
      if (!this.#channel.current()) return
      const caps = this.#channel.deadlines()
      const inventory = this.#options.inventoryMount?.(() =>
        this.#phase === 'active' ? this.#contextId : undefined,
      )
      const input: PeerOptions = {
        ...(this.#scope.bindAddress === undefined
          ? {}
          : { bindAddress: this.#scope.bindAddress }),
        identity: this.#scope.identity,
        expectedAgentId: this.#scope.agentId,
        admittedBinding: this.#binding,
        ...caps,
        ...(this.#options.genuineStatus
          ? { genuineStatus: this.#options.genuineStatus }
          : {}),
        ...(this.#options.cameraMedia
          ? {
              cameraMedia: this.#options.cameraMedia((reason) =>
                this.#channel.close(reason),
              ),
            }
          : {}),
        // An explicitly absent mount keeps the peer free of the channel.
        ...(inventory ? { inventory } : {}),
        onVerifiedAdmission: (admission) => {
          if (!this.#channel.current()) return
          if (this.#phase !== 'active' || this.#admission) {
            this.#channel.close('unexpected-admission')
            return
          }
          const copy = immutableAdmission(
            admission.binding,
            Math.min(
              admission.deadlineMonoMs,
              this.#channel.deadlines().lifetimeDeadline,
            ),
          )
          this.#admission = copy
          const listener = this.#admissionListener
          try {
            runSynchronous(() => this.#options.onVerifiedAdmission?.(copy))
            if (this.#channel.current() && listener === this.#admissionListener)
              runSynchronous(() =>
                listener?.(
                  immutableAdmission(copy.binding, copy.deadlineMonoMs),
                ),
              )
          } catch {
            this.#channel.close('admission-callback')
          }
        },
        onVerified: () => {
          if (this.#channel.current()) {
            this.#channel.completeAdmission()
            this.#resolve()
            // Both role proofs now hold; the mount still decides eligibility.
            this.#peer?.mountInventory?.()
          }
        },
        onTerminal: (reason) => this.#channel.close(reason),
      }
      const factory =
        this.#options.peerFactory ??
        (async (options) => {
          const { ReadonlyConnectorPeer } =
            await import('../webrtc/readonly-peer.ts')
          return new ReadonlyConnectorPeer(options)
        })
      const loadingPeer = Promise.resolve()
        .then(() => factory(input))
        .then((peer) => {
          if (!this.#channel.current()) {
            try {
              peer.close('late-peer')
            } catch {
              this.#peerCloseFailed = true
            }
            return undefined
          }
          this.#peer = peer
          return peer
        })
      this.#peerFactorySettlement = loadingPeer.then(
        () => {},
        () => {},
      )
      const peer = await loadingPeer
      if (!peer) return
      if (!this.#channel.current()) {
        if (this.#peer === peer) {
          this.#peer = undefined
          try {
            peer.close('late-peer')
          } catch {
            this.#peerCloseFailed = true
          }
        }
        return
      }
      this.#phase = 'answer'
      const offer = await peer.offer()
      if (!this.#channel.current()) return
      this.#channel.send({
        v: 1,
        t: 'rtc.offer',
        transport_id: frame.transport_id,
        seq: 0,
        p: { sdp: offer },
      })
      return
    }
    if (
      frame.t === 'rtc.answer' &&
      this.#phase === 'answer' &&
      frame.transport_id === this.#contextId &&
      frame.seq === 0 &&
      this.#peer
    ) {
      this.#phase = 'binding'
      this.#peer.answer(frame.p.sdp)
      return
    }
    if (frame.t === 'rtc.binding' && this.#phase === 'binding') {
      const b = RtcSessionBinding.parse(frame.binding),
        s = this.#scope
      if (
        b.transport_id !== this.#contextId ||
        b.agent_id !== s.agentId ||
        b.farm_id !== s.farmId ||
        b.credential_jti !== s.jti ||
        b.origin !== s.origin ||
        b.audience !== s.audience ||
        b.connector_public_key_spki !== this.#publicKey ||
        b.connector_fingerprint !== this.#fingerprint ||
        b.connector_nonce !== this.#contextNonce
      )
        throw Error('Binding scope mismatch')
      if (this.#options.genuineStatus) {
        if (b.v !== 2) throw Error('Assignment binding v2 required')
        const assignments = await assignmentSetDigest(
          { farmId: s.farmId, agentId: s.agentId },
          this.#options.genuineStatus.assignmentRefs,
        )
        if (!this.#channel.current()) return
        if (
          assignments.count !== b.assignment_count ||
          assignments.digest !== b.assignment_digest
        )
          throw Error('Assignment binding mismatch')
      }
      this.#channel.capLease(b)
      if (!this.#channel.current()) return
      this.#phase = 'active'
      this.#resolveBinding(b)
      return
    }
    throw Error('Unexpected signalling frame')
  }
  /** One bounded owner listener, registered once; no socket/peer escape. */
  subscribeVerifiedAdmission(
    listener: (admission: VerifiedRtcAdmission) => void,
  ) {
    if (this.#subscribed) throw Error('Admission listener already registered')
    this.#subscribed = true
    if (!this.#channel.current()) return () => {}
    this.#admissionListener = listener
    if (this.#admission)
      try {
        runSynchronous(() =>
          listener(
            immutableAdmission(
              this.#admission!.binding,
              this.#admission!.deadlineMonoMs,
            ),
          ),
        )
      } catch {
        this.#channel.close('admission-callback')
      }
    return () => {
      this.#admissionListener = undefined
    }
  }
  subscribeTerminal(listener: (reason: string) => void) {
    if (this.#terminalSubscribed)
      throw Error('Terminal listener already registered')
    this.#terminalSubscribed = true
    if (!this.#channel.current()) {
      runSynchronous(() =>
        listener(this.#channel.snapshot().reason ?? 'closed'),
      )
      return () => {}
    }
    this.#terminalListener = listener
    return () => {
      this.#terminalListener = undefined
    }
  }
  sendStatus(input: unknown) {
    return (
      !!this.#options.genuineStatus &&
      !!this.#admission &&
      this.#channel.current() &&
      (this.#peer?.sendStatus?.(input) ?? false)
    )
  }
  /** Parser compatibility of the current verified peer, never disclosure authority. */
  rfidOffersAccepted(): boolean {
    return (
      this.#channel.current() &&
      !!this.#options.genuineStatus &&
      this.#phase === 'active' &&
      !!this.#admission &&
      this.#admission.binding.transport_id === this.#contextId &&
      this.#channel.now() < this.#admission.deadlineMonoMs &&
      this.#channel.wallNow() < this.#admission.binding.expires_at &&
      this.#peer?.rfidOfferSupport?.().accepted === true
    )
  }
  bufferedAmount() {
    return this.#peer?.bufferedStatusAmount?.() ?? 0
  }
  close(reason = 'closed') {
    this.#channel.close(reason)
  }
  /** Confirms socket closure and factory settlement, not native peer destruction. */
  dispose(timeoutMs: number): Promise<void> {
    if (this.#disposal) return this.#disposal
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 10000)
      return Promise.reject(Error('Invalid disposal timeout'))
    const deadline = performance.now() + timeoutMs
    this.#disposal = Promise.resolve().then(async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          (async () => {
            await Promise.all([
              this.#channel.dispose(timeoutMs),
              this.#peerFactorySettlement,
            ])
            if (this.#peerCloseFailed) throw Error('Peer close request failed')
          })(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(Error('Client disposal timed out')),
              Math.max(0, deadline - performance.now()),
            )
          }),
        ])
        if (performance.now() >= deadline)
          throw Error('Client disposal timed out')
      } finally {
        clearTimeout(timer)
      }
    })
    this.close('disposed')
    return this.#disposal
  }
  /** Custom test peer factories cannot supply accepted transport evidence. */
  diagnostics() {
    const actual = this.#options.peerFactory
      ? undefined
      : this.#peer?.diagnostics?.()
    return Object.freeze({
      certificateMatched: actual?.certificateMatched ?? false,
      sentProofs: actual?.sentProofs ?? 0,
      receivedProofs: actual?.receivedProofs ?? 0,
      terminal:
        this.#channel.snapshot().state === 'readonly' ||
        actual?.terminal === true,
      readOnly: true as const,
    })
  }
  snapshot() {
    return { phase: this.#phase, ...this.#channel.snapshot() }
  }
}
