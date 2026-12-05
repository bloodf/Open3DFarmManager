import { createPrinterDetailSession } from '../runtime/printer-detail-session.ts'
import { rtcBindAddress } from '../config/rtc.ts'
import {
  captureEffectiveRtcDescriptions,
  checkEffectiveRtcDescriptions,
  type EffectiveRtcDescriptions,
} from './rtc-descriptions.ts'
import {
  PeerConnection,
  type DataChannel,
  type Video,
  type Track,
} from 'node-datachannel'
import { ConnectorIdentity } from '../identity/store.ts'
import {
  RtcSessionBinding,
  rtcBindingFromDescriptions,
  rtcDtlsFingerprint,
  MAX_RTC_PROOF_WIRE_BYTES,
} from '../../../farm-protocol/src/rtc-session-binding.ts'
import { BrowserDeviceUuid } from '../../../farm-protocol/src/browser-device-proof.ts'
import { RtcProofInbox, boundRtcApplicationFrame } from './rtc-proof-inbox.ts'
import {
  ReadonlyRtcSession,
  RfidOfferNegotiation,
  immutableAdmission,
  projectReadonlyStatusForSession,
  type RfidOfferSupport,
  runSynchronous,
  snapshotAssignmentRefs,
  type VerifiedRtcAdmission,
  type GenuineStatusOptions,
} from './readonly-session.ts'
import { RFID_OFFERS_PROTOCOL } from '../../../farm-protocol/src/rfid-read-negotiation.ts'
import {
  EXPANDED_INVENTORY_CHANNEL_LABEL,
  EXPANDED_INVENTORY_CHANNEL_PROTOCOL,
} from '../../../farm-protocol/src/expanded-inventory-negotiation.ts'
import { InventoryChannelNegotiation } from './readonly-session.ts'

/** Media hooks. Track and channel reservations close before the offer; activate
 * runs only after both RTC role proofs. Fixture hooks grant no camera authority;
 * camera hooks must verify their own camera-purpose proofs before sending media. */
export type FixtureOnlyMediaHooks = Readonly<{
  prepare: (
    capability: Readonly<{
      addVideoTrack: (description: Video) => Track
      createDataChannel: (label: string) => DataChannel
    }>,
  ) => void
  activate: (
    context: Readonly<{ binding: RtcSessionBinding; lifetimeDeadline: number }>,
  ) => void
  stop: () => void
}>

type Options = {
  /** Local ICE bind address from validated runtime config. Default loopback. */
  bindAddress?: string
  /** Earlier owner deadlines only; absolute performance.now() milliseconds. */
  authDeadline?: number | undefined
  lifetimeDeadline?: number
  genuineStatus?: GenuineStatusOptions
  onVerifiedAdmission?: (admission: VerifiedRtcAdmission) => void
  onVerified?: () => void
  onTerminal?: (reason: string) => void
  fixtureOnlyMedia?: FixtureOnlyMediaHooks
  /** Opt-in camera media (see camera/camera-media.ts); exclusive with fixture media. */
  cameraMedia?: FixtureOnlyMediaHooks
  identity: ConnectorIdentity
  /** Trusted enrollment/runtime configuration, never the RTC binding's agent_id. */
  expectedAgentId: string
  /** One-shot authenticated-signalling context, never a received RTC proof. */
  admittedBinding: Promise<unknown>
  /** Expanded inventory mount. Absent keeps this peer free of any inventory channel. */
  inventory?: ConnectorInventoryMount
  /** Test seam: replaces the native peer connection with an ordered fake. */
  createPeerConnection?: (
    label: string,
    options: ConstructorParameters<typeof PeerConnection>[1],
  ) => ConnectorPeerConnection
}

/** The native surface this peer uses. A fake must provide the same contract. */
export type ConnectorPeerConnection = Pick<
  PeerConnection,
  | 'createDataChannel'
  | 'onGatheringStateChange'
  | 'onStateChange'
  | 'setLocalDescription'
  | 'localDescription'
  | 'setRemoteDescription'
  | 'remoteDescription'
  | 'remoteFingerprint'
  | 'state'
  | 'close'
  | 'addTrack'
>

/** One bounded read dispatcher created for one authenticated observation. */
export type ConnectorInventoryDispatcher = Readonly<{
  dispatch(wire: string): Promise<void>
  close(): void
}>

/**
 * Trusted owner-supplied mount for the expanded inventory read channel.
 *
 * Every field is Connector-owned state. No browser frame, role field, ACK,
 * parser result, public metadata or forged callback can populate it. `supported`
 * reports mutual support established on this exact admitted transport's
 * authenticated socket, and `eligible` reports a current authenticated purpose
 * observation plus its qualified pin; either one returning false keeps the
 * channel uncreated and closes an existing one.
 */
export type ConnectorInventoryMount = Readonly<{
  supported: () => boolean
  eligible: () => boolean
  /** Authenticates the opaque observation and returns a bounded dispatcher, or
   * null. The peer supplies the ordered channel port and its own identity. */
  open: (input: {
    attestation: unknown
    port: { emit: (wire: string) => void; close: () => void }
    currentPeer: () => object | null
  }) => Promise<ConnectorInventoryDispatcher | null>
}>
const noop = () => {}
/** Keep a single status frame bounded while allowing short network stalls. */
export const READONLY_PENDING_BYTES = 1_048_576
/** A read-only peer falls back to display-only when congestion persists. */
export const READONLY_BACKPRESSURE_TIMEOUT_MS = 5_000
/** Native queue depth that resumes status delivery after backpressure. */
export const READONLY_STATUS_LOW_WATER_BYTES = 0

/** Native application channel port used by the status queue.
 * A refused write is backpressure, not a failure. */
export type StatusChannelPort = Readonly<{
  sendMessage(wire: string): boolean
  bufferedAmount(): number
  isOpen(): boolean
  onBufferedAmountLow(callback: () => void): void
}>

/** Result of one native status write. */
export type StatusWrite = 'sent' | 'coalesced' | 'rejected'

/** Bounded native status queue for a read-only peer.
 *
 * A refused native write means the bytes are queued natively, not a failure:
 * the read-only session survives, the newest frame wins over the older ones
 * and the frame is delivered once the native channel drains. The #173 bound
 * closes the peer only when the congestion outlives its timeout. */
export class ReadonlyStatusQueue<TFrame> {
  #channel: StatusChannelPort
  #write: (frame: TFrame) => boolean
  #onTerminal: (reason: string) => void
  #pendingBytes: number
  #timeoutMs: number
  #pending: TFrame | undefined
  #congested = false
  #accepted = false
  #terminal: string | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  constructor(options: {
    channel: StatusChannelPort
    /** Writes one frame through the session; the adapter calls `sendWire`. */
    write: (frame: TFrame) => boolean
    /** Congestion outlived the #173 timeout, or the channel is unusable. */
    onTerminal: (reason: string) => void
    pendingBytes?: number
    timeoutMs?: number
  }) {
    this.#channel = options.channel
    this.#write = options.write
    this.#onTerminal = options.onTerminal
    this.#pendingBytes = options.pendingBytes ?? READONLY_PENDING_BYTES
    this.#timeoutMs = options.timeoutMs ?? READONLY_BACKPRESSURE_TIMEOUT_MS
    this.#channel.onBufferedAmountLow(() => this.#drain())
  }
  /** Native queue depth in bytes. */
  bufferedAmount() {
    const buffered = this.#channel.bufferedAmount()
    if (!Number.isSafeInteger(buffered) || buffered < 0) {
      this.#fail('status-buffer-invalid')
      return 0
    }
    if (buffered > this.#pendingBytes) this.#congest()
    return buffered
  }
  /** Native write performed by the session adapter.
   * 'coalesced' means the frame stays queued until the channel drains. */
  sendWire(wire: string): StatusWrite {
    this.#accepted = false
    if (this.#terminal) return 'rejected'
    if (!this.#channel.isOpen()) {
      this.#fail('status-channel-closed')
      return 'rejected'
    }
    const size = new TextEncoder().encode(wire).byteLength
    if (size > this.#pendingBytes) return 'rejected'
    const buffered = this.bufferedAmount()
    if (this.#terminal) return 'rejected'
    if (buffered + size > this.#pendingBytes) {
      this.#congest()
      return 'coalesced'
    }
    if (!this.#channel.sendMessage(wire)) {
      // Native SCTP backpressure: the bytes are queued natively, not lost.
      this.#congest()
      return 'coalesced'
    }
    this.#accepted = true
    return 'sent'
  }
  /** Offer one frame. True when the transport took it. */
  offer(frame: TFrame): boolean {
    this.#accepted = false
    if (this.#terminal) return false
    this.#refresh()
    if (this.#congested) {
      // Coalesce: the newest frame replaces the held one.
      this.#pending = frame
      return false
    }
    if (!this.#write(frame)) return false
    if (!this.#accepted) {
      // The native channel refused the frame: keep it for the next drain.
      this.#pending = frame
      this.#congest()
      return false
    }
    return true
  }
  /** A coalesced frame waiting for the native drain. */
  pending() {
    return this.#pending !== undefined
  }
  close() {
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#terminal = this.#terminal ?? 'closed'
    this.#pending = undefined
  }
  /** Observe the native queue; resumes delivery once it drains. */
  #refresh() {
    if (this.#terminal || !this.#congested) return
    const buffered = this.bufferedAmount()
    if (this.#terminal) return
    if (buffered > READONLY_STATUS_LOW_WATER_BYTES) return
    this.#congested = false
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#flush()
  }
  #drain() {
    this.#refresh()
  }
  #flush() {
    const frame = this.#pending
    if (frame === undefined) return
    this.#pending = undefined
    if (!this.#write(frame)) return
    if (!this.#accepted) {
      // Still congested: keep the frame until the next drain.
      this.#pending = frame
      this.#congest()
    }
  }
  #congest() {
    this.#congested = true
    if (this.#timer) return
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      this.#fail('status-backpressure')
    }, this.#timeoutMs)
  }
  #fail(reason: string) {
    if (this.#terminal) return
    this.#terminal = reason
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#pending = undefined
    this.#onTerminal(reason)
  }
}

/** Coalesced status frame held until the native channel drains. */
type PendingStatus =
  | { readonly kind: 'genuine'; readonly input: unknown }
  | { readonly kind: 'fixture' }
/** Detached read-only prototype. No enrollment, authorization, media or commands. */
export class ReadonlyConnectorPeer {
  #peer: ConnectorPeerConnection
  #proof: DataChannel
  #application: DataChannel
  #rfid: RfidOfferNegotiation
  #status: ReadonlyStatusQueue<PendingStatus>
  #inbox: RtcProofInbox
  #binding: Promise<RtcSessionBinding>
  #closed: Promise<void>
  #resolveClosed: () => void = () => {}
  #options: Readonly<Options>
  #effective: EffectiveRtcDescriptions | undefined
  #admitted: RtcSessionBinding | undefined
  #session: ReadonlyRtcSession | undefined
  #terminal: string | undefined
  #detail: ReturnType<typeof createPrinterDetailSession> | undefined
  #inventory: DataChannel | undefined
  #inventoryNegotiation: InventoryChannelNegotiation | undefined
  #inventoryDispatcher: ConnectorInventoryDispatcher | undefined
  #inventoryPending: string | undefined
  #inventoryOpening = false
  #inventoryReason: string | undefined
  #offerStarted = false
  #offer: string | undefined
  #answer: string | undefined
  #mediaTrackAdded = false
  #mediaChannelAdded = false
  #media: FixtureOnlyMediaHooks | undefined
  #opened = false
  #starting = false
  #stage = 'constructed'
  #closeCount = 0
  #certificateMatched = false
  #sentProofs = 0
  #receivedProofs = 0
  #actualRemote: string | undefined
  #gathered: Promise<void>
  #resolveGathered: () => void = noop
  #authDeadline = performance.now() + 8000
  #lifetimeDeadline = performance.now() + 30000
  #authTimer: ReturnType<typeof setTimeout>
  #lifetimeTimer: ReturnType<typeof setTimeout>
  constructor(options: Options) {
    BrowserDeviceUuid.parse(options.expectedAgentId)
    if (options.fixtureOnlyMedia && options.cameraMedia)
      throw Error('Exclusive media hooks')
    const now = performance.now()
    for (const cap of [options.authDeadline, options.lifetimeDeadline])
      if (cap !== undefined && (!Number.isFinite(cap) || cap <= now))
        throw Error('Expired owner deadline')
    this.#authDeadline = Math.min(
      this.#authDeadline,
      options.authDeadline ?? Infinity,
    )
    this.#lifetimeDeadline = Math.min(
      this.#lifetimeDeadline,
      options.lifetimeDeadline ?? Infinity,
    )

    this.#options = Object.freeze({
      ...options,
      ...(options.genuineStatus
        ? {
            genuineStatus: Object.freeze({
              ...options.genuineStatus,
              assignmentRefs: snapshotAssignmentRefs(
                options.genuineStatus.assignmentRefs,
                options.expectedAgentId,
              ),
            }),
          }
        : {}),
    })
    const media = options.cameraMedia ?? options.fixtureOnlyMedia
    this.#media = media && {
      prepare: media.prepare.bind(media),
      activate: media.activate.bind(media),
      stop: media.stop.bind(media),
    }
    this.#peer = (
      options.createPeerConnection ??
      ((label, config) => new PeerConnection(label, config))
    )('readonly-connector', {
      iceServers: [],
      bindAddress: rtcBindAddress(options.bindAddress),
      enableIceTcp: false,
      disableAutoNegotiation: true,
      disableFingerprintVerification: false,
      maxMessageSize: MAX_RTC_PROOF_WIRE_BYTES,
    })
    this.#proof = this.#peer.createDataChannel('readonly-proof-v1', {
      unordered: false,
    })
    // Genuine status is the only path with the per-session RFID projection, so
    // only it advertises the exact DCEP token. Label, ordering and stream stay.
    const advertiseRfid = options.genuineStatus !== undefined
    this.#application = this.#peer.createDataChannel(
      'readonly-fixture-status-v1',
      advertiseRfid
        ? { unordered: false, protocol: RFID_OFFERS_PROTOCOL }
        : { unordered: false },
    )
    // Trust the channel's own reported protocol, not the requested option.
    this.#rfid = new RfidOfferNegotiation(
      advertiseRfid ? this.#application.getProtocol() : '',
    )
    this.#status = new ReadonlyStatusQueue<PendingStatus>({
      channel: this.#application,
      write: (frame) =>
        frame.kind === 'genuine'
          ? (this.#session?.sendGenuineStatus(
              // Recheck acceptance at the final queue write.
              projectReadonlyStatusForSession(
                frame.input,
                this.#rfid.accepted(),
              ),
            ) ?? false)
          : (this.#session?.sendStatus() ?? false),
      onTerminal: (reason) => this.close(reason),
    })
    this.#application.setBufferedAmountLowThreshold(
      READONLY_STATUS_LOW_WATER_BYTES,
    )
    this.#inbox = new RtcProofInbox({
      paused: true,
      inspect: async (proof) => {
        this.#receivedProofs = Math.min(1024, this.#receivedProofs + 1)
        if (!this.#session || this.#terminal) {
          this.close('session-unavailable')
          return
        }
        await this.#session.inspectProof(proof)
      },
      onReadonly: () => this.close('proof-inbox'),
    })
    this.#closed = new Promise((resolve) => {
      this.#resolveClosed = resolve
    })
    const weak = new WeakRef(this)
    this.#binding = options.admittedBinding.then((input) => {
      const owner = weak.deref()
      if (!owner?.current()) throw Error('Terminal admission')
      const binding = RtcSessionBinding.parse(input)
      Object.freeze(binding.browser_public_key)
      Object.freeze(binding)
      if (binding.agent_id !== owner.#options.expectedAgentId)
        throw Error('Wrong admitted agent')
      return binding
    })
    void this.#binding.catch(() => weak.deref()?.close('admission-rejected'))
    this.#gathered = new Promise((resolve) => {
      this.#resolveGathered = resolve
    })
    this.#authTimer = setTimeout(
      () => this.close('auth-deadline'),
      Math.max(0, this.#authDeadline - performance.now()),
    )
    this.#lifetimeTimer = setTimeout(
      () => this.close('prototype-lifetime'),
      Math.max(0, this.#lifetimeDeadline - performance.now()),
    )
    this.#peer.onGatheringStateChange((state) => {
      if (state === 'complete') this.#resolveGathered()
    })
    this.#peer.onStateChange((state) => {
      if (['closed', 'failed', 'disconnected'].includes(state))
        this.close('transport-' + state)
    })
    this.#proof.onOpen(() => {
      if (this.#terminal) return
      this.#opened = true
      this.start()
    })
    this.#proof.onMessage((raw) => {
      if (!this.#terminal) void this.#inbox.receive(raw)
    })
    this.#proof.onClosed(() => this.close('proof-closed'))
    this.#proof.onError(() => this.close('proof-error'))
    this.#application.onMessage((raw) => {
      if (this.#terminal) return
      try {
        boundRtcApplicationFrame(raw)
      } catch {
        this.close('application-frame')
        return
      }
      if (!this.#session) {
        this.close('application-before-proof')
        return
      }
      // Exact acceptance literal after both proofs; idempotent, no deadline
      // change, no response and no printer query. Otherwise existing rules.
      if (
        typeof raw === 'string' &&
        this.#rfid.receive(raw, this.#session.snapshot().state === 'verified')
      )
        return
      const genuine = this.#options.genuineStatus
      if (
        genuine?.detailSourceFor &&
        this.#session.snapshot().state === 'verified' &&
        typeof raw === 'string'
      ) {
        this.#detail ??= createPrinterDetailSession(
          genuine.detailSourceFor,
          (key) => genuine.assignmentRefs.some((ref) => ref.printerKey === key),
          (wires) => {
            if (!this.current() || !this.#application.isOpen()) return
            const bytes = wires.reduce(
              (total, wire) => total + Buffer.byteLength(wire),
              0,
            )
            if (this.#status.bufferedAmount() + bytes > READONLY_PENDING_BYTES)
              return
            for (const wire of wires) this.#application.sendMessage(wire)
          },
        )
        if (this.#detail.receive(raw)) return
      }
      this.#session.receiveApplication(raw)
    })
    this.#application.onClosed(() => this.close('application-closed'))
    this.#application.onError(() => this.close('application-error'))
    let preparingFixture = true
    try {
      this.#media?.prepare(
        Object.freeze({
          addVideoTrack: (description: Video) => {
            if (
              !preparingFixture ||
              this.#terminal ||
              this.#offerStarted ||
              this.#mediaTrackAdded
            )
              throw Error('Fixture track reservation closed')
            this.#mediaTrackAdded = true
            return this.#peer.addTrack(description)
          },
          createDataChannel: (label: string) => {
            if (
              !preparingFixture ||
              this.#terminal ||
              this.#offerStarted ||
              this.#mediaChannelAdded ||
              label === 'readonly-proof-v1' ||
              label === 'readonly-fixture-status-v1' ||
              label === EXPANDED_INVENTORY_CHANNEL_LABEL
            )
              throw Error('Fixture channel reservation closed')
            this.#mediaChannelAdded = true
            return this.#peer.createDataChannel(label, { unordered: false })
          },
        }),
      )
    } catch (error) {
      this.close('fixture-media-prepare')
      throw error
    } finally {
      preparingFixture = false
    }
  }
  private current() {
    if (this.#terminal) return false
    if (
      performance.now() >= this.#lifetimeDeadline ||
      ((!this.#session || this.#session.snapshot().state === 'pending') &&
        performance.now() >= this.#authDeadline)
    ) {
      this.close('deadline')
      return false
    }
    if (this.#effective) {
      try {
        const current = captureEffectiveRtcDescriptions(
          this.#peer.localDescription(),
          this.#peer.remoteDescription(),
        )
        if (this.#admitted)
          checkEffectiveRtcDescriptions(
            this.#admitted,
            'connector',
            this.#effective,
            current,
          )
        else if (
          current.local.sdp !== this.#effective.local.sdp ||
          current.remote.sdp !== this.#effective.remote.sdp ||
          current.local.type !== this.#effective.local.type ||
          current.remote.type !== this.#effective.remote.type
        )
          throw Error('Description replaced')
      } catch {
        this.close('effective-description-changed')
        return false
      }
    }
    return true
  }
  /**
   * Creates the dedicated inventory read channel. Called only from the owner's
   * mutual-support notification, and only when both mutual support and a current
   * authenticated observation hold. A refusal, an ineligible state or any
   * creation failure closes expanded state only; the base read session stays.
   */
  mountInventory() {
    const mount = this.#options.inventory
    if (!mount || this.#inventory || this.#inventoryOpening || this.#terminal)
      return
    if (
      !this.current() ||
      this.#session?.snapshot().state !== 'verified' ||
      !mount.supported() ||
      !mount.eligible()
    )
      return
    this.#inventoryOpening = true
    let channel: DataChannel
    try {
      channel = this.#peer.createDataChannel(EXPANDED_INVENTORY_CHANNEL_LABEL, {
        unordered: false,
        protocol: EXPANDED_INVENTORY_CHANNEL_PROTOCOL,
      })
    } catch {
      this.#inventoryOpening = false
      this.closeInventory('inventory-create')
      return
    }
    // Trust the channel's own reported protocol, never the requested option.
    const negotiation = new InventoryChannelNegotiation(channel.getProtocol())
    if (!negotiation.advertised()) {
      this.#inventoryOpening = false
      try {
        channel.close()
      } catch {
        // A refused close cannot grant anything; the channel is unusable.
      }
      this.closeInventory('inventory-protocol')
      return
    }
    this.#inventory = channel
    this.#inventoryNegotiation = negotiation
    this.#inventoryOpening = false
    channel.onMessage((raw) => this.receiveInventory(raw))
    channel.onClosed(() => this.closeInventory('inventory-closed'))
    channel.onError(() => this.closeInventory('inventory-error'))
  }
  private receiveInventory(raw: unknown) {
    const channel = this.#inventory
    const negotiation = this.#inventoryNegotiation
    if (!channel || !negotiation || this.#terminal) return
    const verified = this.#session?.snapshot().state === 'verified'
    if (typeof raw !== 'string' || !this.current() || !verified) {
      this.closeInventory('inventory-frame')
      return
    }
    if (!negotiation.accepted()) {
      // Exactly one acceptance literal, consumed once, after both role proofs.
      if (
        !negotiation.accept(raw, verified) ||
        !this.#options.inventory?.eligible()
      ) {
        this.closeInventory('inventory-acceptance')
        return
      }
      return
    }
    if (!negotiation.attested()) {
      if (!negotiation.attest(raw)) {
        this.closeInventory('inventory-attestation')
        return
      }
      const mount = this.#options.inventory
      if (!mount) {
        this.closeInventory('inventory-attestation')
        return
      }
      void this.openInventory(mount, channel, raw)
      return
    }
    const dispatcher = this.#inventoryDispatcher
    if (!dispatcher) {
      // At most one read may wait while the observation is still authenticating;
      // a second one, or any read after the dispatcher is gone, is a refusal.
      if (this.#inventoryPending !== undefined) {
        this.closeInventory('inventory-unavailable')
        return
      }
      this.#inventoryPending = raw
      return
    }
    void dispatcher
      .dispatch(raw)
      .catch(() => this.closeInventory('inventory-read'))
  }
  private async openInventory(
    mount: ConnectorInventoryMount,
    channel: DataChannel,
    attestation: unknown,
  ) {
    const generation = this.#inventoryNegotiation
    try {
      const dispatcher = await mount.open({
        attestation,
        port: {
          emit: (wire) => {
            if (
              this.#inventory === channel &&
              this.#inventoryNegotiation === generation &&
              this.current() &&
              channel.isOpen()
            )
              channel.sendMessage(wire)
          },
          close: () => this.closeInventory('inventory-dispatcher'),
        },
        currentPeer: () => (this.current() ? this : null),
      })
      const pending = this.#inventoryPending
      this.#inventoryPending = undefined
      if (
        !dispatcher ||
        this.#inventory !== channel ||
        this.#inventoryNegotiation !== generation ||
        !generation?.attested() ||
        this.#terminal
      ) {
        dispatcher?.close()
        this.closeInventory('inventory-authority')
        return
      }
      this.#inventoryDispatcher = dispatcher
      // Recheck currentness after the await and immediately before the send.
      if (pending !== undefined && this.current() && generation.attested())
        void dispatcher
          .dispatch(pending)
          .catch(() => this.closeInventory('inventory-read'))
    } catch {
      this.#inventoryPending = undefined
      this.closeInventory('inventory-authority')
    }
  }
  /**
   * Closes expanded state only. Expected inventory refusals never reach the
   * base session's fatal paths; the ordinary status and eight-row reads stay
   * available while base admission remains valid.
   */
  closeInventory(reason: string) {
    if (this.#inventoryReason === reason && !this.#inventory) return
    this.#inventoryReason = reason.slice(0, 64) || 'inventory-closed'
    const dispatcher = this.#inventoryDispatcher
    const channel = this.#inventory
    this.#inventoryDispatcher = undefined
    this.#inventoryPending = undefined
    this.#inventory = undefined
    this.#inventoryNegotiation?.close()
    this.#inventoryNegotiation = undefined
    try {
      dispatcher?.close()
    } catch {
      // A dispatcher that cannot close still cannot deliver anything further.
    }
    if (channel) {
      channel.onMessage(noop)
      channel.onClosed(noop)
      channel.onError(noop)
      try {
        channel.close()
      } catch {
        // The base session already treats a refused close as terminal transport.
      }
    }
  }
  async offer() {
    if (!this.current() || this.#offerStarted) throw Error('Offer unavailable')
    this.#offerStarted = true
    try {
      this.#peer.setLocalDescription('offer')
      await this.#gathered
      if (!this.current()) throw Error('Offer expired')
      const local = this.#peer.localDescription()
      if (!local) throw Error('Missing offer')
      this.#offer = local.sdp
      return this.#offer
    } catch (error) {
      this.close('offer-failed')
      throw error
    }
  }
  answer(sdp: string) {
    if (!this.current() || !this.#offer || this.#answer) {
      this.close('description-replacement')
      throw Error('Answer unavailable')
    }
    try {
      rtcDtlsFingerprint(sdp)
      this.#peer.setRemoteDescription(sdp, 'answer')
      const remote = this.#peer.remoteDescription()
      if (!remote) throw Error('Remote SDP missing')
      this.#effective = captureEffectiveRtcDescriptions(
        this.#peer.localDescription(),
        remote,
      )
      this.#answer = sdp
      this.start()
    } catch (error) {
      this.close('answer-failed')
      throw error
    }
  }
  private start() {
    if (
      !this.current() ||
      !this.#opened ||
      !this.#offer ||
      !this.#answer ||
      this.#starting
    )
      return
    this.#starting = true
    void this.activate(this.#offer, this.#answer).catch(() =>
      this.close('binding-or-certificate'),
    )
  }
  private async activate(local: string, remote: string) {
    this.#stage = 'await-admission'
    const binding = await Promise.race([
      this.#binding,
      this.#closed.then(() => undefined),
    ])
    if (!binding) return
    if (!this.current()) return
    this.#stage = 'validate-wire-descriptions'
    const validated = await rtcBindingFromDescriptions(
      binding,
      'connector',
      local,
      remote,
    )
    this.#stage = 'check-effective-descriptions'
    this.#admitted = validated
    if (!this.current()) return
    this.#stage = 'actual-certificate'
    const actual = this.#peer.remoteFingerprint()
    this.#actualRemote = actual.value.toUpperCase()
    if (
      actual.algorithm !== 'sha-256' ||
      this.#actualRemote !== rtcDtlsFingerprint(remote)
    )
      throw Error('Actual certificate mismatch')
    this.#certificateMatched = true
    this.#stage = 'role-proofs'
    this.#session = new ReadonlyRtcSession({
      binding: validated,
      role: 'connector',
      ...(this.#options.genuineStatus
        ? { genuineStatus: this.#options.genuineStatus }
        : {}),
      authDeadline: this.#authDeadline,
      lifetimeDeadline: this.#lifetimeDeadline,
      signProof: (context) =>
        this.#options.identity.signRtcSessionProof({
          binding: context,
          expectedAgentId: this.#options.expectedAgentId,
        }),
      sendProof: (wire) => {
        if (!this.current() || !this.#proof.sendMessage(wire))
          throw Error('Proof send failed')
        this.#sentProofs++
      },
      sendApplication: (wire) => {
        if (!this.current()) throw Error('Status send failed')
        // A refused native write is backpressure, not a failure: the frame
        // stays queued until the channel drains and the session survives.
        if (this.#status.sendWire(wire) === 'rejected')
          throw Error('Status send failed')
      },
      onVerified: () => {
        clearTimeout(this.#authTimer)
        if (this.current())
          runSynchronous(() =>
            this.#options.onVerifiedAdmission?.(
              immutableAdmission(
                validated,
                Math.min(
                  this.#lifetimeDeadline,
                  performance.now() + validated.expires_at - Date.now(),
                ),
              ),
            ),
          )
        if (this.current()) this.#options.onVerified?.()
        if (this.#media && this.current())
          this.#media.activate(
            Object.freeze({
              binding: validated,
              lifetimeDeadline: this.#lifetimeDeadline,
            }),
          )
      },
      onReadonly: () => this.close('session-readonly'),
    })
    if (!this.current()) {
      this.#session.close()
      return
    }
    this.#inbox.activate()
    await this.#session.start()
    if (this.#session.snapshot().state === 'verified')
      clearTimeout(this.#authTimer)
  }
  sendStatus(input: unknown) {
    return (
      this.current() &&
      this.#application.isOpen() &&
      this.#status.offer({
        kind: 'genuine',
        input: projectReadonlyStatusForSession(input, this.#rfid.accepted()),
      })
    )
  }
  /** Actual advisory RFID offer support of this verified peer only. */
  rfidOfferSupport(): RfidOfferSupport {
    const verified =
      !this.#terminal && this.#session?.snapshot().state === 'verified'
    const support = this.#rfid.support()
    return Object.freeze({
      advertised: support.advertised && !this.#terminal,
      accepted: support.accepted && verified,
    })
  }
  sendFixtureStatus() {
    return this.#application.isOpen() && this.#status.offer({ kind: 'fixture' })
  }
  /** Current native queue size for the Connector's coalescing status sender. */
  bufferedStatusAmount() {
    return this.#status.bufferedAmount()
  }
  close(reason = 'closed') {
    if (this.#terminal) return
    this.#terminal = reason.slice(0, 64) || 'closed'
    this.#resolveClosed()
    try {
      this.#media?.stop()
    } catch {
      this.#stage = 'fixture-media-stop-failed'
    }
    clearTimeout(this.#authTimer)
    clearTimeout(this.#lifetimeTimer)
    this.closeInventory('peer-closed')
    this.#rfid?.close()
    this.#detail?.close()
    this.#status.close()
    this.#inbox.close(reason)
    this.#session?.close(reason)
    this.#proof.onMessage(noop)
    this.#application.onMessage(noop)
    this.#resolveGathered()
    this.#closeCount++
    try {
      this.#proof.close()
      this.#application.close()
    } finally {
      try {
        this.#peer.close()
      } finally {
        this.notifyTerminal()
      }
    }
  }
  private notifyTerminal() {
    try {
      this.#options.onTerminal?.(this.#terminal ?? 'closed')
    } catch {
      this.#stage = 'terminal-notification-failed'
    }
  }
  /** Historical nonsecret observations; no authority or transport handle. */
  diagnostics() {
    return Object.freeze({
      certificateMatched: this.#certificateMatched,
      sentProofs: Math.min(1024, this.#sentProofs),
      receivedProofs: Math.min(1024, this.#receivedProofs),
      terminal: this.#terminal !== undefined,
      readOnly: true as const,
      inventoryChannel: this.#inventory !== undefined,
      inventoryAccepted: this.#inventoryNegotiation?.accepted() === true,
      inventoryReason: this.#inventoryReason,
    })
  }
  snapshot() {
    return {
      ...(this.#session?.snapshot() ?? {
        state: this.#terminal ? 'readonly' : 'pending',
        accepted: [],
        commands_enabled: false,
      }),
      stage: this.#stage,
      terminal: this.#terminal,
      connection: this.#peer.state(),
      closeCount: this.#closeCount,
      proofWork: this.#inbox.snapshot().work,
      sentProofs: this.#sentProofs,
      receivedProofs: this.#receivedProofs,
      actualRemoteFingerprint: this.#actualRemote,
      expectedRemoteFingerprint: this.#answer
        ? rtcDtlsFingerprint(this.#answer)
        : undefined,
    }
  }
}
