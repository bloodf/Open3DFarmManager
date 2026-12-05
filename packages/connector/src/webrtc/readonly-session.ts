import {
  assignmentSetDigest,
  RtcAssignmentRef,
} from '../../../farm-protocol/src/rtc-assignment-set.ts'
import type { SpoolInventory } from '../../../farm-protocol/src/inventory.ts'
import {
  StatusMessage,
  parseStatusMessageTolerant,
} from '../../../farm-protocol/src/channel.ts'
import { BrowserDeviceUuid } from '../../../farm-protocol/src/browser-device-proof.ts'
import {
  RtcSessionBinding,
  type RtcPeerRole,
  encodeRtcProof,
  verifyExpectedRtcProof,
  decodeRtcProof,
} from '../../../farm-protocol/src/rtc-session-binding.ts'
import { boundRtcApplicationFrame } from './rtc-proof-inbox.ts'
import {
  RFID_OFFERS_PROTOCOL,
  isRfidOffersAcceptWire,
} from '../../../farm-protocol/src/rfid-read-negotiation.ts'
import {
  EXPANDED_INVENTORY_ACCEPT_WIRE,
  EXPANDED_INVENTORY_CHANNEL_PROTOCOL,
} from '../../../farm-protocol/src/expanded-inventory-negotiation.ts'

/** Callback contracts are synchronous; a returned promise is rejected and never awaited. */
export function runSynchronous(callback: () => unknown): void {
  const result = callback()
  if (result !== undefined) {
    if (
      result !== null &&
      (typeof result === 'object' || typeof result === 'function') &&
      'then' in result &&
      typeof result.then === 'function'
    )
      void Promise.resolve(result).catch(() => {})
    throw Error('Synchronous callback required')
  }
}
export type AssignmentRef = Readonly<{
  assignmentId: string
  agentId: string
  printerKey: string
}>
export type ReadonlyStatusMessage = Readonly<{
  t: 'snapshot'
  seq: number
  printers: readonly Readonly<
    ReturnType<typeof StatusMessage.parse>['printers'][number]
  >[]
  /** Connector queue storage refuses writes; status stays read-only live. */
  storage?: 'degraded' | undefined
  inventory?:
    | Readonly<
        Omit<SpoolInventory, 'spools'> & {
          spools: readonly Readonly<SpoolInventory['spools'][number]>[]
        }
      >
    | undefined
}>
type ImmutableBinding<B = RtcSessionBinding> = B extends RtcSessionBinding
  ? Readonly<
      Omit<B, 'browser_public_key'> & {
        browser_public_key: Readonly<B['browser_public_key']>
      }
    >
  : never
export type VerifiedRtcAdmission = Readonly<{
  binding: ImmutableBinding
  deadlineMonoMs: number
}>
export function immutableAdmission(
  binding: unknown,
  deadlineMonoMs: number,
): VerifiedRtcAdmission {
  if (!Number.isFinite(deadlineMonoMs) || deadlineMonoMs <= performance.now())
    throw Error('Expired admission')
  const copy = RtcSessionBinding.parse(binding)
  const wall = Date.now(),
    now = performance.now()
  const deadline = Math.min(deadlineMonoMs, now + copy.expires_at - wall)
  if (wall < copy.issued_at || deadline <= now) throw Error('Expired admission')
  Object.freeze(copy.browser_public_key)
  return Object.freeze({
    binding: Object.freeze(copy),
    deadlineMonoMs: deadline,
  })
}
export function snapshotAssignmentRefs(
  refs: readonly AssignmentRef[],
  agentId: string,
): readonly AssignmentRef[] {
  if (!Array.isArray(refs) || refs.length < 1 || refs.length > 16)
    throw Error('Assignment limit')
  const assignments = new Set<string>(),
    printers = new Set<string>()
  return Object.freeze(
    refs.map((input) => {
      const ref = RtcAssignmentRef.parse(input)
      if (
        Object.keys(ref).sort().join(',') !==
          'agentId,assignmentId,printerKey' ||
        BrowserDeviceUuid.parse(ref.agentId) !== agentId ||
        typeof ref.printerKey !== 'string' ||
        ref.printerKey.length < 1 ||
        ref.printerKey.length > 128 ||
        assignments.has(ref.assignmentId) ||
        printers.has(ref.printerKey)
      )
        throw Error('Assignment scope')
      BrowserDeviceUuid.parse(ref.assignmentId)
      assignments.add(ref.assignmentId)
      printers.add(ref.printerKey)
      return Object.freeze({
        assignmentId: ref.assignmentId,
        agentId: ref.agentId,
        printerKey: ref.printerKey,
      })
    }),
  )
}
export function validatedStatusMessage(
  input: unknown,
  refs: readonly AssignmentRef[],
  /** Receiving side only: drop an invalid inventory instead of failing the frame. */
  tolerantInventory = false,
): ReadonlyStatusMessage {
  if (
    typeof input !== 'object' ||
    input === null ||
    !('printers' in input) ||
    !Array.isArray(input.printers) ||
    input.printers.length > 100
  )
    throw Error('Status printer limit')
  const result = tolerantInventory
    ? parseStatusMessageTolerant(input)
    : StatusMessage.safeParse(input)
  if (!result.success) throw result.error
  const parsed = result.data
  if (
    parsed.printers.length !== refs.length ||
    new Set(parsed.printers.map((p) => p.printerKey)).size !== refs.length ||
    parsed.printers.some(
      (p) => !refs.some((ref) => ref.printerKey === p.printerKey),
    )
  )
    throw Error('Incomplete assignment snapshot')
  boundRtcApplicationFrame(JSON.stringify(parsed))
  return Object.freeze({
    ...parsed,
    printers: Object.freeze(parsed.printers.map((p) => Object.freeze(p))),
    ...(parsed.inventory
      ? {
          inventory: Object.freeze({
            ...parsed.inventory,
            spools: Object.freeze(
              parsed.inventory.spools.map((s) => Object.freeze(s)),
            ),
          }),
        }
      : {}),
  })
}
export type GenuineStatusOptions = Readonly<{
  assignmentRefs: readonly AssignmentRef[]
  detailSourceFor?: import('../runtime/printer-detail-session.ts').PrinterDetailSourceFor
  onStatus?: (message: ReadonlyStatusMessage) => void
}>

/** Local interoperability observation only. No executable command or media. */
export const READONLY_FIXTURE_STATUS =
  '{"kind":"readonly-status","value":"fixture-idle"}'
type Options = {
  binding: unknown
  role: RtcPeerRole
  authDeadline: number
  lifetimeDeadline: number
  signProof: (binding: RtcSessionBinding) => unknown | Promise<unknown>
  sendProof: (wire: string) => void
  sendApplication: (wire: string) => void
  genuineStatus?: GenuineStatusOptions
  onVerified: () => void
  onReadonly: () => void
}
/** Role-proof session after the adapter has checked actual DTLS certificates.
 * Trusted binding admission and role proof do not establish registry enrollment,
 * current server authorization, a camera lease or printer-command authority.
 */
export class ReadonlyRtcSession {
  #options: Readonly<Options>
  #binding: RtcSessionBinding
  #state: 'pending' | 'verified' | 'readonly' = 'pending'
  #reason = ''
  #localProof = false
  #remoteProof = false
  #remoteVerified = false
  #started = false
  #genuine: GenuineStatusOptions | undefined
  #lastReceivedSeq = -1
  #lastSentSeq = -1
  #sentStatus = 0
  #sendingStatus = false
  #pendingStatus: string[] = []
  #receivingStatus = false
  #notifyingVerified = false
  #accepted = 0
  #acceptedSamples: string[] = []
  #leaseDeadline: number
  #timer: ReturnType<typeof setTimeout>
  constructor(options: Options) {
    this.#options = Object.freeze({ ...options })
    this.#binding = RtcSessionBinding.parse(options.binding)
    if (options.genuineStatus)
      this.#genuine = Object.freeze({
        ...options.genuineStatus,
        assignmentRefs: snapshotAssignmentRefs(
          options.genuineStatus.assignmentRefs,
          this.#binding.agent_id,
        ),
      })
    Object.freeze(this.#binding.browser_public_key)
    Object.freeze(this.#binding)
    const remaining = this.#binding.expires_at - Date.now()
    this.#leaseDeadline = Math.min(
      performance.now() + remaining,
      options.lifetimeDeadline,
    )
    this.#timer = setTimeout(() => this.close('deadline'), 0)
    this.schedule()
    if (Date.now() < this.#binding.issued_at || remaining <= 0)
      this.close('binding-expired')
  }
  private current() {
    if (this.#state === 'readonly') return false
    if (
      performance.now() >= this.#leaseDeadline ||
      (this.#state === 'pending' &&
        performance.now() >= this.#options.authDeadline) ||
      Date.now() < this.#binding.issued_at ||
      Date.now() >= this.#binding.expires_at
    ) {
      this.close('deadline')
      return false
    }
    return true
  }
  private schedule() {
    clearTimeout(this.#timer)
    const end =
      this.#state === 'pending'
        ? Math.min(this.#leaseDeadline, this.#options.authDeadline)
        : this.#leaseDeadline
    this.#timer = setTimeout(
      () => this.close('deadline'),
      Math.max(0, end - performance.now()),
    )
  }
  async start() {
    if (this.#started || !this.current()) return
    this.#started = true
    try {
      if (this.#genuine) {
        if (this.#binding.v !== 2) throw Error('Assignment binding v2 required')
        const expected = await assignmentSetDigest(
          { farmId: this.#binding.farm_id, agentId: this.#binding.agent_id },
          this.#genuine.assignmentRefs,
        )
        if (!this.current()) return
        if (
          expected.count !== this.#binding.assignment_count ||
          expected.digest !== this.#binding.assignment_digest
        )
          throw Error('Assignment binding mismatch')
      }
      const proof = await this.#options.signProof(this.#binding)
      if (!this.current()) return
      const wire = encodeRtcProof(proof)
      if (
        !(await verifyExpectedRtcProof(this.#binding, this.#options.role, wire))
      ) {
        this.close('local-proof')
        return
      }
      if (!this.current()) return
      this.#options.sendProof(wire)
      this.#localProof = true
      this.finishVerification()
    } catch {
      this.close('local-proof')
    }
  }
  /** Called only by the adapter's bounded canonical proof inbox. */
  async inspectProof(proof: ReturnType<typeof decodeRtcProof>) {
    if (!this.current() || this.#remoteProof || this.#state !== 'pending') {
      this.close('duplicate-or-expired-proof')
      return
    }
    this.#remoteProof = true
    const ok = await verifyExpectedRtcProof(
      this.#binding,
      this.#options.role === 'connector' ? 'browser' : 'connector',
      encodeRtcProof(proof),
    )
    if (!this.current()) return
    if (!ok) {
      this.close('identity-or-binding')
      return
    }
    this.#remoteVerified = true
    this.finishVerification()
  }
  private finishVerification() {
    if (
      !this.current() ||
      this.#state !== 'pending' ||
      !this.#localProof ||
      !this.#remoteVerified
    )
      return
    this.#state = 'verified'
    this.#notifyingVerified = true
    try {
      this.#options.onVerified()
    } finally {
      this.#notifyingVerified = false
    }
    if (this.current()) {
      this.schedule()
      this.drainApplication()
    }
  }
  receiveApplication(raw: unknown) {
    if (!this.current()) return
    try {
      const wire = boundRtcApplicationFrame(raw)
      if (this.#state !== 'verified') {
        if (
          this.#genuine &&
          this.#options.role === 'browser' &&
          this.#pendingStatus.length === 0
        ) {
          this.#pendingStatus.push(wire)
          return
        }
        throw Error('readonly-only')
      }
      // At most two 2 KiB frames, including the active callback's frame.
      if (this.#pendingStatus.length + Number(this.#receivingStatus) >= 2)
        throw Error('Application queue limit')
      this.#pendingStatus.push(wire)
      this.drainApplication()
    } catch {
      this.close('application-frame')
    }
  }
  private drainApplication() {
    if (
      this.#receivingStatus ||
      this.#notifyingVerified ||
      this.#state !== 'verified'
    )
      return
    this.#receivingStatus = true
    try {
      while (this.current()) {
        const wire = this.#pendingStatus.shift()
        if (wire === undefined) break
        this.consumeApplication(wire)
      }
    } finally {
      this.#receivingStatus = false
    }
  }
  private consumeApplication(wire: string) {
    try {
      if (this.#genuine) {
        if (this.#options.role !== 'browser') throw Error('Status direction')
        const message = validatedStatusMessage(
          JSON.parse(wire),
          this.#genuine.assignmentRefs,
          true,
        )
        if (
          !Number.isSafeInteger(message.seq) ||
          message.seq <= this.#lastReceivedSeq ||
          this.#accepted === 1024
        )
          throw Error('Status sequence')
        this.#lastReceivedSeq = message.seq
        this.#accepted++
        if (this.#genuine.onStatus)
          runSynchronous(() => this.#genuine?.onStatus?.(message))
        return
      }
      if (wire !== READONLY_FIXTURE_STATUS) throw Error('readonly-only')
      if (this.#accepted === 1024) throw Error('message-budget')
      this.#accepted++
      if (this.#acceptedSamples.length === 16) this.#acceptedSamples.shift()
      this.#acceptedSamples.push('fixture-idle')
    } catch {
      this.close('application-frame')
    }
  }
  sendGenuineStatus(input: unknown) {
    if (
      !this.current() ||
      this.#state !== 'verified' ||
      !this.#localProof ||
      !this.#genuine ||
      this.#options.role !== 'connector' ||
      this.#sendingStatus
    )
      return false
    try {
      const message = validatedStatusMessage(
        input,
        this.#genuine.assignmentRefs,
      )
      if (
        !Number.isSafeInteger(message.seq) ||
        message.seq <= this.#lastSentSeq ||
        this.#sentStatus === 1024
      )
        throw Error('Status sequence')
      if (!this.current()) return false
      this.#lastSentSeq = message.seq
      this.#sentStatus++
      this.#sendingStatus = true
      this.#options.sendApplication(JSON.stringify(message))
      return this.current()
    } catch {
      this.close('status-frame')
      return false
    } finally {
      this.#sendingStatus = false
    }
  }
  sendStatus() {
    if (
      this.#genuine ||
      !this.current() ||
      this.#state !== 'verified' ||
      !this.#localProof
    )
      return false
    try {
      this.#options.sendApplication(READONLY_FIXTURE_STATUS)
      return true
    } catch {
      this.close('send-failed')
      return false
    }
  }
  close(reason = 'closed') {
    if (this.#state === 'readonly') return
    this.#state = 'readonly'
    this.#pendingStatus = []
    this.#reason = reason.slice(0, 64)
    clearTimeout(this.#timer)
    this.#options.onReadonly()
  }
  snapshot() {
    return {
      state: this.#state,
      reason: this.#reason,
      accepted: [...this.#acceptedSamples],
      acceptedTotal: this.#accepted,
      localProof: this.#localProof,
      remoteProof: this.#remoteProof,
      commands_enabled: false,
    }
  }
}

/** Per-peer advisory RFID offer support. Read-only observation; no authority. */
export type RfidOfferSupport = Readonly<{
  /** The actual application channel reports the exact negotiation token. */
  advertised: boolean
  /** The browser sent the exact acceptance literal after verification. */
  accepted: boolean
}>

/** Instance-local advisory RFID offer negotiation for one application channel.
 * Starts off, never shares state across peers and stays off after close. */
export class RfidOfferNegotiation {
  #advertised: boolean
  #accepted = false
  #closed = false
  /** `actualProtocol` is the channel's own reported DCEP protocol string. */
  constructor(actualProtocol: unknown) {
    this.#advertised = actualProtocol === RFID_OFFERS_PROTOCOL
  }
  /** True when `wire` was the acceptance literal and was consumed here.
   * Duplicates are idempotent; every other frame is left to existing rules. */
  receive(wire: string, verified: boolean): boolean {
    if (
      this.#closed ||
      !this.#advertised ||
      verified !== true ||
      !isRfidOffersAcceptWire(wire)
    )
      return false
    this.#accepted = true
    return true
  }
  accepted(): boolean {
    return !this.#closed && this.#advertised && this.#accepted
  }
  support(): RfidOfferSupport {
    return Object.freeze({
      advertised: !this.#closed && this.#advertised,
      accepted: this.accepted(),
    })
  }
  close() {
    this.#closed = true
    this.#accepted = false
  }
}

/**
 * Expanded inventory read channel acceptance state for one channel instance.
 *
 * `actualProtocol` is the channel's own reported DCEP protocol, never the
 * requested option. The acceptance literal proves parser compatibility only:
 * it cannot populate a role, service, issuer pin, binding or authority, it is
 * consumed at most once, and an acceptance from a previous channel generation
 * is never accepted here because a new channel constructs a new instance.
 */
export class InventoryChannelNegotiation {
  #advertised: boolean
  #accepted = false
  #attested = false
  #closed = false
  constructor(actualProtocol: unknown) {
    this.#advertised = actualProtocol === EXPANDED_INVENTORY_CHANNEL_PROTOCOL
  }
  advertised(): boolean {
    return !this.#closed && this.#advertised
  }
  /** True only when `wire` was the exact acceptance literal, once, after both
   * role proofs. A duplicate, an extra field or any other frame returns false
   * and the caller closes expanded state without touching the base session. */
  accept(wire: unknown, verified: boolean): boolean {
    if (
      this.#closed ||
      !this.#advertised ||
      verified !== true ||
      this.#accepted ||
      wire !== EXPANDED_INVENTORY_ACCEPT_WIRE
    )
      return false
    this.#accepted = true
    return true
  }
  accepted(): boolean {
    return !this.#closed && this.#advertised && this.#accepted
  }
  /** Exactly one opaque authenticated observation frame follows acceptance. The
   * acceptance literal itself is never an observation: a duplicate or replayed
   * acceptance returns false and the caller closes expanded state. */
  attest(wire: unknown): boolean {
    if (
      !this.accepted() ||
      this.#attested ||
      wire === EXPANDED_INVENTORY_ACCEPT_WIRE
    )
      return false
    this.#attested = true
    return true
  }
  attested(): boolean {
    return this.accepted() && this.#attested
  }
  close() {
    this.#closed = true
    this.#accepted = false
    this.#attested = false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function withoutRawRfidEvidence(printer: unknown): unknown {
  if (!isRecord(printer) || !Array.isArray(printer.materials)) return printer
  if (!printer.materials.some((m) => isRecord(m) && 'rfidEvidence' in m))
    return printer
  return {
    ...printer,
    materials: printer.materials.map((material: unknown) => {
      if (!isRecord(material) || !('rfidEvidence' in material)) return material
      const { rfidEvidence: _local, ...rest } = material
      return rest
    }),
  }
}
/** Final per-session status projection, applied before validation, sizing and
 * coalescing. Always removes raw material `rfidEvidence`; removes inventory
 * `rfidOffers` unless this session accepted them. Returns fresh containers and
 * never mutates the shared source. Absent fields keep legacy bytes unchanged. */
export function projectReadonlyStatusForSession(
  input: unknown,
  offersAccepted: boolean,
): unknown {
  if (!isRecord(input)) return input
  const projected: Record<string, unknown> = { ...input }
  if (Array.isArray(input.printers) && input.printers.length <= 100)
    projected.printers = input.printers.map(withoutRawRfidEvidence)
  const inventory = input.inventory
  if (
    offersAccepted !== true &&
    isRecord(inventory) &&
    'rfidOffers' in inventory
  ) {
    const { rfidOffers: _offers, ...legacy } = inventory
    projected.inventory = legacy
  }
  return projected
}
