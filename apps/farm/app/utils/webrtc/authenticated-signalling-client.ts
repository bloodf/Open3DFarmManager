import type { WebcamDetailOptions } from './readonly-peer.ts'
import { assignmentSetDigest } from '../../../../../packages/farm-protocol/src/rtc-assignment-set.ts'
import {
  immutableAdmission,
  runSynchronous,
  snapshotAssignmentRefs,
  validatedStatusMessage,
  type VerifiedRtcAdmission,
  type GenuineStatusOptions,
} from '../../../../../packages/connector/src/webrtc/readonly-session.ts'
import {
  BrowserTransportProofChallenge,
  signBrowserTransportProof,
} from '../../../../../packages/farm-protocol/src/browser-transport-proof.ts'
import {
  BrowserDeviceUuid,
  validateBrowserDevicePublicKey,
} from '../../../../../packages/farm-protocol/src/browser-device-proof.ts'
import { RtcSessionBinding } from '../../../../../packages/farm-protocol/src/rtc-session-binding.ts'
import type { SignallingServerFrame } from '../../../../../packages/farm-protocol/src/signalling-socket.ts'
import {
  SignallingClientChannel,
  type SocketPort,
  type ReadonlyInventoryAdapter,
  type SignallingSocketAttempt,
  LEGACY_SIGNALLING_PROTOCOL,
} from '../../../../../packages/connector/src/webrtc/signalling-client-channel.ts'
import { ReadonlyBrowserPeer } from './readonly-peer.ts'
import {
  ExpandedInventoryClientControl,
  type ExpandedInventoryServerControl,
} from '../../../../../packages/farm-protocol/src/expanded-inventory-negotiation.ts'
import {
  decodeExpandedInventoryAttestation,
  expandedInventoryBindingDigest,
  type ExpandedInventoryAttestationClaims,
} from '../../../../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import {
  SpoolInventoryReadRequest,
  type SpoolInventoryReadReply,
} from '../../../../../packages/farm-protocol/src/spool-inventory-read.ts'

export type BrowserInventoryGrant = Readonly<{
  wire: string
  claims: Readonly<ExpandedInventoryAttestationClaims>
  binding: VerifiedRtcAdmission['binding']
  context: Extract<
    ExpandedInventoryServerControl,
    { t: 'browser.inventory-role-observation' }
  >['context']
}>

import type { BrowserInventoryMount } from './readonly-peer.ts'
import type { BrowserInventoryChannel } from './browser-inventory-read.ts'
import type { BrowserCameraHooks } from './camera-media.ts'

export function browserSocket(
  url: string,
  protocol = LEGACY_SIGNALLING_PROTOCOL,
): SocketPort {
  const expected = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const base = new URL(location.href)
  base.protocol = expected
  const target = new URL(url, base)
  if (
    target.protocol !== expected ||
    target.host !== location.host ||
    target.pathname !== '/api/signalling/browser' ||
    target.search ||
    target.hash ||
    target.username ||
    target.password
  )
    throw Error('Invalid signalling destination')
  const socket = new WebSocket(target, protocol)
  const closed = new Promise<void>((resolve) =>
    socket.addEventListener('close', () => resolve(), { once: true }),
  )
  return {
    selectedProtocol: () => socket.protocol,
    waitClosed: () => closed,
    isOpen: () => socket.readyState === WebSocket.OPEN,
    bufferedBytes: () => socket.bufferedAmount,
    send: (wire, done) => {
      socket.send(wire)
      done()
    },
    bind: (handlers) => {
      const open = () =>
        socket.protocol === protocol ? handlers.open() : handlers.error()
      const message = (event: MessageEvent) => handlers.message(event.data)
      socket.addEventListener('open', open)
      socket.addEventListener('message', message)
      socket.addEventListener('error', handlers.error)
      socket.addEventListener('close', handlers.close)
      return () => {
        socket.removeEventListener('open', open)
        socket.removeEventListener('message', message)
        socket.removeEventListener('error', handlers.error)
        socket.removeEventListener('close', handlers.close)
      }
    },
    close: () => socket.close(),
  }
}
type Scope = {
  farmId: string
  agentId: string
  keyId: string
  accountId: string
  origin: string
  audience: string
  publicKey: unknown
  privateKey: CryptoKey
  cameraPrinterId?: string
}
type Peer = Partial<
  Pick<
    ReadonlyBrowserPeer,
    'diagnostics' | 'closeInventory' | 'requestInventoryRead'
  >
> & {
  answer(sdp: string): Promise<string>
  close(reason?: string): void
}
type PeerOptions = {
  privateKey: CryptoKey
  expectedAgentId: string
  admittedBinding: Promise<unknown>
  authDeadline?: number | undefined
  lifetimeDeadline?: number
  genuineStatus?: GenuineStatusOptions
  onVerifiedAdmission?: (admission: VerifiedRtcAdmission) => void
  onVerified?: () => void
  onTerminal?: (reason: string) => void
  webcamDetail?: WebcamDetailOptions
  cameraMedia?: BrowserCameraHooks
  inventory?: BrowserInventoryMount
}
type CameraFactory = (
  onViolation: (reason: string) => void,
) => BrowserCameraHooks
export class AuthenticatedBrowserSignallingClient {
  #inventorySelection:
    | Readonly<{ assignmentId: string; printerKey: string; serviceId: string }>
    | undefined
  #inventoryGrant: BrowserInventoryGrant | undefined
  #inventoryAttempted = false
  #inventoryObservation = false
  #inventoryPending: SpoolInventoryReadRequest | undefined
  #inventoryReadTimer: ReturnType<typeof setTimeout> | undefined
  #inventoryEpoch = 0
  #inventoryClosed = false
  #inventoryRevoking = false
  #inventoryDeadline = 0
  #inventoryTimer: ReturnType<typeof setTimeout> | undefined
  #inventoryListeners = new Set<() => void>()
  #inventoryReplies = new Set<(reply: SpoolInventoryReadReply) => void>()
  #channel: SignallingClientChannel
  #scope: Readonly<Scope>
  #phase: 'open' | 'challenge' | 'ready' | 'offer' | 'binding' | 'active' =
    'open'
  #transport: string | undefined
  #nonce: string | undefined
  #thumbprint: string | undefined
  #admission: VerifiedRtcAdmission | undefined
  #options: Readonly<{
    genuineStatus?: GenuineStatusOptions
    onVerifiedAdmission?: (admission: VerifiedRtcAdmission) => void
    onTerminal?: (reason: string) => void
    webcamDetail?: WebcamDetailOptions
    cameraMedia?: CameraFactory
    inventoryMount?: (
      transportId: () => string | undefined,
    ) => BrowserInventoryMount | undefined
  }>
  #peer: Peer | undefined
  #resolveBinding: (value: unknown) => void = () => {}
  #binding = new Promise<unknown>((resolve) => {
    this.#resolveBinding = resolve
  })
  #defaultPeerFactory: boolean
  #peerFactory: (options: PeerOptions) => Peer
  #inventoryEnabled: boolean
  #started = false
  #resolveStart: () => void = () => {}
  #rejectStart: (error: Error) => void = () => {}
  #startPromise = new Promise<void>((resolve, reject) => {
    this.#resolveStart = resolve
    this.#rejectStart = reject
  })
  constructor(
    scope: Scope,
    options: {
      inventory?: ReadonlyInventoryAdapter
      /**
       * Browser-owned expanded inventory read client for one admitted
       * transport. Absent keeps the peer refusing the channel without ending
       * the session. It cannot populate any authority by itself.
       */
      inventoryMount?: (
        transportId: () => string | undefined,
      ) => BrowserInventoryMount | undefined
      peerFactory?: (options: PeerOptions) => Peer
      genuineStatus?: GenuineStatusOptions
      onVerifiedAdmission?: (admission: VerifiedRtcAdmission) => void
      onTerminal?: (reason: string) => void
      /** Opt-in camera media per peer; violations close this session. */
      webcamDetail?: WebcamDetailOptions
      cameraMedia?: CameraFactory
    } = {},
  ) {
    if (
      scope.privateKey.type !== 'private' ||
      scope.privateKey.extractable ||
      scope.privateKey.algorithm.name !== 'ECDSA' ||
      !('namedCurve' in scope.privateKey.algorithm) ||
      scope.privateKey.algorithm.namedCurve !== 'P-256'
    )
      throw Error('Nonextractable P-256 browser key required')
    void this.#startPromise.catch(() => {})
    BrowserDeviceUuid.parse(scope.farmId)
    BrowserDeviceUuid.parse(scope.agentId)
    BrowserDeviceUuid.parse(scope.keyId)
    this.#scope = Object.freeze({
      ...scope,
      publicKey: structuredClone(scope.publicKey),
    })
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
    const inventoryAdapter = options.inventory
      ? Object.freeze({ ...options.inventory })
      : undefined
    this.#inventoryEnabled = !!inventoryAdapter
    this.#defaultPeerFactory = options.peerFactory === undefined
    this.#peerFactory =
      options.peerFactory ?? ((input) => new ReadonlyBrowserPeer(input))
    this.#channel = new SignallingClientChannel({
      ...(inventoryAdapter
        ? {
            inventory: {
              adapter: {
                onControl: (control) => {
                  if (control.t === 'browser.inventory-role-observation') {
                    void this.acceptInventoryGrant(control).catch(() =>
                      this.revokeInventory('inventory-observation'),
                    )
                  } else if (control.t !== 'rtc.inventory-support') {
                    this.revokeInventory('inventory-unavailable')
                  }
                  inventoryAdapter.onControl(control)
                  if (!this.#channel.current()) return
                  // Withdrawal of mutual support closes expanded state only;
                  // the base read session and its proofs are untouched.
                  if (
                    control.t !== 'rtc.inventory-support' &&
                    control.t !== 'browser.inventory-role-observation'
                  )
                    this.#peer?.closeInventory?.('inventory-unavailable')
                },
              },
              transportId: () =>
                this.#phase === 'active' ? this.#transport : undefined,
            },
          }
        : {}),
      onOpen: () => {
        if (this.#phase !== 'open') throw Error('Unexpected open')
        this.#phase = 'challenge'
        this.#channel.send({
          v: 1,
          t: 'browser.begin',
          farm_id: this.#scope.farmId,
          agent_id: this.#scope.agentId,
          key_id: this.#scope.keyId,
          ...(this.#scope.cameraPrinterId
            ? { camera_printer_id: this.#scope.cameraPrinterId }
            : {}),
        })
      },
      onFrame: (frame) => this.frame(frame),
      onTerminal: (reason) => {
        this.revokeInventory(reason)
        this.#admission = undefined
        this.#rejectStart(Error(reason))
        try {
          this.#peer?.close(reason)
        } finally {
          runSynchronous(() => this.#options.onTerminal?.(reason))
        }
      },
    })
  }
  start(
    factory: (
      attempt: SignallingSocketAttempt,
    ) => SocketPort | Promise<SocketPort> = (attempt) =>
      browserSocket('/api/signalling/browser', attempt.protocol),
  ) {
    if (!this.#started) {
      this.#started = true
      this.#channel.connect(factory)
    }
    return this.#startPromise
  }
  /** One selected intent on this exact authenticated transport; never authority. */
  requestInventory(input: {
    assignmentId: string
    printerKey: string
    serviceId: string
  }): boolean {
    const selection = Object.freeze(structuredClone(input))
    const admission = this.#admission
    if (
      !this.#inventoryEnabled ||
      this.#inventoryClosed ||
      this.#inventoryAttempted ||
      !admission ||
      admission.binding.v !== 2 ||
      !this.#peer ||
      !this.#channel.current() ||
      this.#phase !== 'active' ||
      !this.#options.genuineStatus?.assignmentRefs.some(
        (ref) =>
          ref.assignmentId === selection.assignmentId &&
          ref.printerKey === selection.printerKey,
      )
    )
      return false
    const control = ExpandedInventoryClientControl.safeParse({
      v: 1,
      t: 'browser.inventory-request',
      transport_id: admission.binding.transport_id,
      assignment_id: selection.assignmentId,
      printer_key: selection.printerKey,
      service_id: selection.serviceId,
    })
    if (!control.success) return false
    this.#inventoryAttempted = true
    this.#inventorySelection = selection
    try {
      this.#channel.sendInventory(control.data)
      return true
    } catch {
      this.revokeInventory('inventory-request')
      return false
    }
  }
  /** Current peer-verified admission, never a decoded binding frame alone. */
  admittedBinding(): VerifiedRtcAdmission | null {
    return this.#channel.current() &&
      this.#admission &&
      performance.now() < this.#admission.deadlineMonoMs
      ? this.#admission
      : null
  }
  inventoryGrant(): BrowserInventoryGrant | null {
    const grant = this.#inventoryGrant
    if (!grant) return null
    if (
      !this.admittedBinding() ||
      this.#admission?.binding !== grant.binding ||
      this.#channel.wallNow() >=
        Math.min(grant.claims.expires_at, grant.context.statement.expires_at) ||
      performance.now() >= this.#inventoryDeadline
    ) {
      this.revokeInventory('inventory-expired')
      return null
    }
    return grant
  }
  onInventoryChange(listener: () => void): () => void {
    this.#inventoryListeners.add(listener)
    return () => {
      this.#inventoryListeners.delete(listener)
    }
  }
  /**
   * Narrow inventory surface of this exact transport. Absent when negotiation
   * was never enabled, so a parent cannot read through an unnegotiated client.
   */
  inventoryChannel(): BrowserInventoryChannel | undefined {
    if (!this.#inventoryEnabled) return undefined
    return Object.freeze({
      requestInventory: (input: {
        assignmentId: string
        printerKey: string
        serviceId: string
      }) => this.requestInventory(input),
      inventoryGrant: () => this.inventoryGrant(),
      onInventoryChange: (listener: () => void) =>
        this.onInventoryChange(listener),
      onInventoryReply: (listener: (reply: SpoolInventoryReadReply) => void) =>
        this.onInventoryReply(listener),
      requestInventoryRead: (input: unknown) =>
        this.requestInventoryRead(input),
    })
  }
  onInventoryReply(
    listener: (reply: SpoolInventoryReadReply) => void,
  ): () => void {
    this.#inventoryReplies.add(listener)
    return () => {
      this.#inventoryReplies.delete(listener)
    }
  }
  requestInventoryRead(input: unknown): boolean {
    const request = SpoolInventoryReadRequest.safeParse(structuredClone(input)),
      grant = this.inventoryGrant()
    if (!request.success || !grant || this.#inventoryPending) return false
    const q = request.data,
      c = grant.claims
    if (
      q.farmId !== c.farm_id ||
      q.agentId !== c.agent_id ||
      q.assignmentId !== c.assignment_id ||
      q.printerKey !== c.printer_key ||
      q.serviceId !== c.service_id
    ) {
      this.revokeInventory('inventory-scope')
      return false
    }
    this.#inventoryPending = q
    const sent = this.#peer?.requestInventoryRead?.(q) === true
    if (!sent) {
      this.#inventoryPending = undefined
      return false
    }
    this.#inventoryReadTimer = setTimeout(
      () => this.revokeInventory('inventory-read-timeout'),
      5000,
    )
    return true
  }
  private waitForInventoryGrant(): Promise<boolean> {
    if (this.inventoryGrant()) return Promise.resolve(true)
    const admission = this.admittedBinding(),
      epoch = this.#inventoryEpoch
    if (this.#inventoryClosed || !this.#inventorySelection || !admission)
      return Promise.resolve(false)
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout>
      const done = (ready: boolean) => {
        clearTimeout(timer)
        this.#inventoryListeners.delete(changed)
        resolve(ready)
      }
      const changed = () =>
        done(
          !this.#inventoryClosed &&
            this.#inventoryEpoch === epoch &&
            !!this.inventoryGrant(),
        )
      this.#inventoryListeners.add(changed)
      timer = setTimeout(
        () => done(false),
        Math.max(
          0,
          Math.min(5000, admission.deadlineMonoMs - performance.now()),
        ),
      )
    })
  }
  private revokeInventory(reason: string) {
    if (this.#inventoryRevoking) return
    this.#inventoryRevoking = true
    this.#inventoryEpoch++
    this.#inventoryClosed = true
    try {
      clearTimeout(this.#inventoryTimer)
      clearTimeout(this.#inventoryReadTimer)
      this.#inventoryPending = undefined
      this.#inventoryGrant = undefined
      this.#peer?.closeInventory?.(reason)
      for (const listener of this.#inventoryListeners) runSynchronous(listener)
    } finally {
      this.#inventoryRevoking = false
    }
  }
  private async acceptInventoryGrant(
    input: Extract<
      ExpandedInventoryServerControl,
      { t: 'browser.inventory-role-observation' }
    >,
  ) {
    const epoch = this.#inventoryEpoch
    const control = structuredClone(input),
      admission = this.#admission,
      selection = this.#inventorySelection,
      peer = this.#peer
    if (
      this.#inventoryClosed ||
      this.#inventoryObservation ||
      !admission ||
      !selection ||
      !peer ||
      !this.admittedBinding()
    )
      throw Error('Unexpected inventory observation')
    this.#inventoryObservation = true
    const b = admission.binding,
      statement = control.context.statement,
      { claims } = decodeExpandedInventoryAttestation(control.wire)
    if (b.v !== 2) throw Error('Inventory v2 binding required')
    const digest = await expandedInventoryBindingDigest(b)
    if (
      this.#inventoryClosed ||
      this.#inventoryEpoch !== epoch ||
      !this.#channel.current() ||
      this.#admission !== admission ||
      this.#peer !== peer ||
      this.#inventorySelection !== selection ||
      !this.admittedBinding() ||
      b.v !== 2 ||
      control.transport_id !== b.transport_id ||
      statement.transport_id !== b.transport_id ||
      statement.binding_digest !== digest ||
      statement.farm_id !== b.farm_id ||
      statement.agent_id !== b.agent_id ||
      statement.credential_jti !== b.credential_jti ||
      statement.connector_fingerprint !== b.connector_fingerprint ||
      statement.assignment_id !== selection.assignmentId ||
      statement.printer_key !== selection.printerKey ||
      statement.current_service_id !== selection.serviceId ||
      claims.binding_digest !== digest ||
      claims.transport_id !== b.transport_id ||
      claims.account_id !== b.account_id ||
      claims.browser_key_id !== b.key_id ||
      claims.browser_thumbprint !== b.browser_thumbprint ||
      claims.farm_id !== b.farm_id ||
      claims.agent_id !== b.agent_id ||
      claims.credential_jti !== b.credential_jti ||
      claims.connector_fingerprint !== b.connector_fingerprint ||
      claims.assignment_id !== selection.assignmentId ||
      claims.printer_key !== selection.printerKey ||
      claims.service_id !== selection.serviceId ||
      claims.issued_at > this.#channel.wallNow() ||
      statement.issued_at > claims.issued_at ||
      this.#channel.wallNow() >= statement.expires_at ||
      this.#channel.wallNow() >= claims.expires_at ||
      claims.expires_at > b.expires_at
    )
      throw Error('Inventory observation mismatch')
    // Authority comes from the authenticated server carrier after its final SQL
    // read. Service context explicitly records the verified Connector assertion.
    this.#inventoryGrant = Object.freeze({
      wire: control.wire,
      claims: Object.freeze(claims),
      binding: b,
      context: Object.freeze({
        ...control.context,
        statement: Object.freeze(statement),
      }),
    })
    this.#inventoryDeadline = Math.min(
      admission.deadlineMonoMs,
      performance.now() +
        Math.min(claims.expires_at, statement.expires_at) -
        this.#channel.wallNow(),
    )
    this.#inventoryTimer = setTimeout(
      () => this.revokeInventory('inventory-expired'),
      Math.max(0, this.#inventoryDeadline - performance.now()),
    )
    for (const listener of this.#inventoryListeners) runSynchronous(listener)
  }
  private async frame(frame: SignallingServerFrame) {
    if (!this.#channel.current()) return
    if (frame.t === 'browser.challenge' && this.#phase === 'challenge') {
      const c = BrowserTransportProofChallenge.parse(frame.challenge),
        scope = this.#scope
      if (
        c.farm_id !== scope.farmId ||
        c.agent_id !== scope.agentId ||
        c.key_id !== scope.keyId ||
        c.account_id !== scope.accountId ||
        c.origin !== scope.origin ||
        c.audience !== scope.audience
      )
        throw Error('Challenge scope mismatch')
      this.#channel.beginContext(c.expires_at)
      if (this.#channel.wallNow() < c.issued_at || !this.#channel.current())
        throw Error('Challenge expired')
      const key = await validateBrowserDevicePublicKey(scope.publicKey)
      if (!this.#channel.current()) return
      if (key.thumbprint !== c.thumbprint) throw Error('Challenge key mismatch')
      const signature = await signBrowserTransportProof(c, scope.privateKey)
      if (!this.#channel.current()) return
      this.#transport = c.transport_id
      this.#nonce = c.nonce
      this.#thumbprint = key.thumbprint
      this.#phase = 'ready'
      this.#channel.send({ v: 1, t: 'browser.proof', signature })
      return
    }
    if (
      frame.t === 'rtc.ready' &&
      this.#phase === 'ready' &&
      frame.transport_id === this.#transport
    ) {
      this.#channel.capLease(frame)
      if (!this.#channel.current()) return
      const deadlines = this.#channel.deadlines()
      const inventory =
        this.#options.inventoryMount?.(() =>
          this.#phase === 'active' ? this.#transport : undefined,
        ) ??
        (this.#inventoryEnabled
          ? {
              eligible: () => this.inventoryGrant() !== null,
              waitForGrant: () => this.waitForInventoryGrant(),
              attestation: () => this.inventoryGrant()?.wire,
              onReply: (reply: SpoolInventoryReadReply) => {
                const pending = this.#inventoryPending,
                  grant = this.inventoryGrant()
                if (
                  !pending ||
                  !grant ||
                  reply.requestId !== pending.requestId ||
                  reply.farmId !== pending.farmId ||
                  reply.agentId !== pending.agentId ||
                  reply.assignmentId !== pending.assignmentId ||
                  reply.printerKey !== pending.printerKey ||
                  reply.serviceId !== pending.serviceId
                ) {
                  this.revokeInventory('inventory-reply')
                  return
                }
                clearTimeout(this.#inventoryReadTimer)
                this.#inventoryPending = undefined
                for (const listener of this.#inventoryReplies)
                  runSynchronous(() => listener(reply))
              },
              onClose: (reason: string) => this.revokeInventory(reason),
            }
          : undefined)
      this.#peer = this.#peerFactory({
        privateKey: this.#scope.privateKey,
        expectedAgentId: this.#scope.agentId,
        admittedBinding: this.#binding,
        ...deadlines,
        ...(this.#options.webcamDetail
          ? { webcamDetail: this.#options.webcamDetail }
          : {}),
        // An explicitly absent mount keeps the peer refusing the channel.
        ...(inventory ? { inventory } : {}),
        ...(this.#options.cameraMedia
          ? {
              cameraMedia: this.#options.cameraMedia((reason) =>
                this.#channel.close(reason),
              ),
            }
          : {}),
        ...(this.#options.genuineStatus
          ? {
              genuineStatus: {
                assignmentRefs: this.#options.genuineStatus.assignmentRefs,
                onStatus: (message) => {
                  if (this.#channel.current() && this.#admission) {
                    try {
                      const status = validatedStatusMessage(
                        message,
                        this.#options.genuineStatus!.assignmentRefs,
                      )
                      runSynchronous(() =>
                        this.#options.genuineStatus?.onStatus?.(status),
                      )
                    } catch {
                      this.#channel.close('status-callback')
                    }
                  }
                },
              },
            }
          : {}),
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
          try {
            runSynchronous(() => this.#options.onVerifiedAdmission?.(copy))
          } catch {
            this.#channel.close('admission-callback')
          }
        },
        onVerified: () => {
          if (this.#phase !== 'active' || !this.#channel.current()) {
            this.#channel.close('unexpected-verification')
            return
          }
          this.#channel.completeAdmission()
          if (this.#channel.current()) this.#resolveStart()
        },
        onTerminal: (reason) => this.#channel.close(reason),
      })
      this.#phase = 'offer'
      return
    }
    if (
      frame.t === 'rtc.offer' &&
      this.#phase === 'offer' &&
      frame.transport_id === this.#transport &&
      frame.seq === 0 &&
      this.#peer
    ) {
      this.#phase = 'binding'
      const answer = await this.#peer.answer(frame.p.sdp)
      if (!this.#channel.current()) return
      this.#channel.send({
        v: 1,
        t: 'rtc.answer',
        transport_id: frame.transport_id,
        seq: 0,
        p: { sdp: answer },
      })
      return
    }
    if (frame.t === 'rtc.binding' && this.#phase === 'binding') {
      const b = RtcSessionBinding.parse(frame.binding),
        s = this.#scope
      if (
        b.transport_id !== this.#transport ||
        b.farm_id !== s.farmId ||
        b.agent_id !== s.agentId ||
        b.account_id !== s.accountId ||
        b.key_id !== s.keyId ||
        (b.v === 2 && b.camera_printer_id !== s.cameraPrinterId) ||
        b.origin !== s.origin ||
        b.audience !== s.audience ||
        b.browser_thumbprint !== this.#thumbprint ||
        b.browser_nonce !== this.#nonce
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
  close() {
    this.#channel.close('closed')
  }
  /** Custom test peer factories cannot supply accepted transport evidence. */
  diagnostics() {
    const actual = this.#defaultPeerFactory
      ? this.#peer?.diagnostics?.()
      : undefined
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
    return this.#channel.snapshot()
  }
}
