import {
  isLoopbackBindAddress,
  DEFAULT_RTC_BIND_ADDRESS,
} from '../config/rtc.ts'
import { connectorVersionMetadata } from '../status/version.ts'
import { assignmentSetDigest } from '../../../farm-protocol/src/rtc-assignment-set.ts'
import {
  immutableAdmission,
  projectReadonlyStatusForSession,
  runSynchronous,
  snapshotAssignmentRefs,
  validatedStatusMessage,
  type AssignmentRef,
  type ReadonlyStatusMessage,
  type VerifiedRtcAdmission,
} from './readonly-session.ts'
import type { PrinterState } from '../../../farm-protocol/src/state.ts'

/** Bound queued read-only status data to a small number of recent frames. */
export const FARM_STATUS_PENDING_BYTES = 1_048_576
/** Close a read-only session when its native send queue stays congested. */
export const FARM_STATUS_BACKPRESSURE_TIMEOUT_MS = 5_000

/** Trusted provider evidence uses this Connector's performance.now() clock.
 * The provider owns current assignment authority and complete aggregation.
 * StatusMessage itself carries neither assignment IDs nor freshness evidence.
 */
export type CompleteFarmSnapshot = Readonly<{
  assignmentRefs: readonly AssignmentRef[]
  complete: true
  printers: readonly PrinterState[]
  inventory?: ReadonlyStatusMessage['inventory']
  capturedAtMonoMs: number
  validUntilMonoMs: number
}>
export type FarmSnapshotProvider = (
  input: Readonly<{
    binding: VerifiedRtcAdmission['binding']
    deadlineMonoMs: number
    assignmentRefs: readonly AssignmentRef[]
    signal: AbortSignal
    onComplete: (snapshot: CompleteFarmSnapshot) => void
    /** Partial/unavailable data or changed assignment authority is terminal. */
    onUnavailable: () => void
  }>,
) => { close(): void }
type Client = {
  start(): Promise<void>
  subscribeVerifiedAdmission(
    listener: (admission: VerifiedRtcAdmission) => void,
  ): () => void
  subscribeTerminal(listener: (reason: string) => void): () => void
  sendStatus(message: unknown): boolean
  bufferedAmount?(): number
  /** This verified peer accepted advisory RFID offers; absent means off. */
  rfidOffersAccepted?(): boolean
  close(reason?: string): void
}
/** Display-only sender. No production provider is installed by this module.
 * A changed mapping requires a new authenticated session, never a stale replay.
 */
export class FarmStatusSender {
  #rtcScope: 'loopback' | 'lan'
  #client: Client
  #refs: readonly AssignmentRef[]
  #open: FarmSnapshotProvider
  #signal: AbortSignal
  #storageDegraded: () => boolean
  #controller = new AbortController()
  #unsubscribe = () => {}
  #unsubscribeTerminal = () => {}
  #provider: { close(): void } | undefined
  #admission: VerifiedRtcAdmission | undefined
  #terminal = false
  #seq = 0
  /** Frames the client accepted. Congested attempts stay out of the budget. */
  #delivered = 0
  #captured = -1
  #sourceDeadline = Infinity
  #sending = false
  #timer: ReturnType<typeof setTimeout> | undefined
  #backpressureTimer: ReturnType<typeof setTimeout> | undefined
  #abort = () => this.close('aborted')
  constructor(options: {
    client: Client
    bindAddress?: string
    assignmentRefs: readonly AssignmentRef[]
    openSnapshots: FarmSnapshotProvider
    signal: AbortSignal
    /** Read per frame; true marks the snapshot `storage: 'degraded'`. */
    storageDegraded?: () => boolean
  }) {
    this.#storageDegraded = options.storageDegraded ?? (() => false)
    this.#rtcScope = isLoopbackBindAddress(
      options.bindAddress ?? DEFAULT_RTC_BIND_ADDRESS,
    )
      ? 'loopback'
      : 'lan'
    this.#client = options.client
    this.#refs = snapshotAssignmentRefs(
      options.assignmentRefs,
      options.assignmentRefs[0]?.agentId ?? '',
    )
    this.#open = options.openSnapshots
    this.#signal = options.signal
    this.#signal.addEventListener('abort', this.#abort, { once: true })
    if (this.#signal.aborted) {
      this.close('aborted')
      return
    }
    try {
      const unsubscribeTerminal = this.#client.subscribeTerminal((reason) =>
        this.close(reason),
      )
      if (this.#terminal) {
        unsubscribeTerminal()
        return
      }
      this.#unsubscribeTerminal = unsubscribeTerminal
      const unsubscribe = this.#client.subscribeVerifiedAdmission(
        (admission) => void this.admit(admission),
      )
      if (this.#terminal) unsubscribe()
      else this.#unsubscribe = unsubscribe
    } catch {
      this.close('subscription-failed')
      throw Error('Sender subscription failed')
    }
  }
  start() {
    return this.#client.start()
  }
  private current() {
    if (this.#terminal) return false
    const admission = this.#admission
    if (
      admission &&
      (performance.now() >=
        Math.min(admission.deadlineMonoMs, this.#sourceDeadline) ||
        Date.now() >= admission.binding.expires_at)
    ) {
      this.close('lease-expired')
      return false
    }
    return true
  }
  private async admit(input: VerifiedRtcAdmission) {
    if (!this.current()) return
    if (this.#admission) {
      this.close('admission-replacement')
      return
    }
    try {
      const admission = immutableAdmission(input.binding, input.deadlineMonoMs)
      this.#refs = snapshotAssignmentRefs(
        this.#refs,
        admission.binding.agent_id,
      )
      this.#admission = admission
      this.schedule(admission.deadlineMonoMs)
      if (admission.binding.v !== 2)
        throw Error('Assignment binding v2 required')
      const assignments = await assignmentSetDigest(
        {
          farmId: admission.binding.farm_id,
          agentId: admission.binding.agent_id,
        },
        this.#refs,
      )
      if (!this.current()) return
      if (
        admission.binding.assignment_count !== assignments.count ||
        admission.binding.assignment_digest !== assignments.digest
      )
        throw Error('Assignment binding mismatch')
      if (!this.current()) return
      this.schedule(admission.deadlineMonoMs)
      const provider = this.#open(
        Object.freeze({
          binding: admission.binding,
          deadlineMonoMs: admission.deadlineMonoMs,
          assignmentRefs: this.#refs,
          signal: this.#controller.signal,
          onComplete: (value) => this.complete(value),
          onUnavailable: () => this.close('source-unavailable'),
        }),
      )
      if (!provider || typeof provider.close !== 'function')
        runSynchronous(() => provider)
      const owned = Object.freeze({ close: provider.close.bind(provider) })
      if (!this.current()) owned.close()
      else this.#provider = owned
    } catch {
      this.close('source-invalid')
    }
  }
  private schedule(deadline: number) {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(
      () => this.close('source-expired'),
      Math.max(0, deadline - performance.now()),
    )
  }
  private complete(input: CompleteFarmSnapshot) {
    if (!this.current() || !this.#admission) return
    if (this.#sending) {
      this.close('source-reentrancy')
      return
    }
    try {
      const refs = snapshotAssignmentRefs(
        input.assignmentRefs,
        this.#admission.binding.agent_id,
      )
      const same =
        refs.length === this.#refs.length &&
        refs.every((ref) =>
          this.#refs.some(
            (expected) =>
              ref.assignmentId === expected.assignmentId &&
              ref.agentId === expected.agentId &&
              ref.printerKey === expected.printerKey,
          ),
        )
      const captured = input.capturedAtMonoMs,
        until = input.validUntilMonoMs,
        now = performance.now()
      if (
        input.complete !== true ||
        !same ||
        !Number.isFinite(captured) ||
        captured < 0 ||
        captured > now ||
        captured < this.#captured ||
        !Number.isFinite(until) ||
        until < 0 ||
        now >= until ||
        until > this.#admission.deadlineMonoMs ||
        this.#delivered >= 1024
      )
        throw Error('Incomplete or stale source')
      // Per-session projection before validation and sizing: raw evidence
      // never leaves, and offers only reach a peer that accepted them.
      const offersAccepted = this.#client.rfidOffersAccepted?.() === true
      const message = validatedStatusMessage(
        projectReadonlyStatusForSession(
          {
            t: 'snapshot',
            ...(this.#seq === 0
              ? { ...connectorVersionMetadata, rtcScope: this.#rtcScope }
              : {}),
            seq: this.#seq,
            printers: input.printers,
            ...(input.inventory ? { inventory: input.inventory } : {}),
            ...(this.#storageDegraded() === true
              ? { storage: 'degraded' as const }
              : {}),
          },
          offersAccepted,
        ),
        this.#refs,
      )
      // Parsed copies precede the external send callback; no caller array survives.
      if (!this.current()) return
      if (performance.now() >= until) throw Error('Expired source')
      const buffered = this.#client.bufferedAmount?.() ?? 0
      if (!Number.isSafeInteger(buffered) || buffered < 0)
        throw Error('Invalid status buffer')
      const wireBytes = new TextEncoder().encode(
        JSON.stringify(message),
      ).byteLength
      if (
        wireBytes > FARM_STATUS_PENDING_BYTES ||
        buffered + wireBytes > FARM_STATUS_PENDING_BYTES
      ) {
        this.#armBackpressure()
        return
      }
      this.#captured = captured
      this.#seq++
      this.#sending = true
      this.#sourceDeadline = until
      const outcome = this.#client.sendStatus(message)
      if (outcome !== true) {
        // Native backpressure: the peer coalesces the frame until its channel
        // drains. The newest snapshot wins, nothing is lost and the session
        // stays open until the #173 timeout.
        this.#armBackpressure()
        if (this.current()) this.schedule(until)
        return
      }
      this.#delivered++
      clearTimeout(this.#backpressureTimer)
      this.#backpressureTimer = undefined
      if (this.current()) this.schedule(until)
    } catch {
      this.close('source-invalid')
    } finally {
      this.#sending = false
    }
  }
  /** Close a read-only session whose status queue stays congested. */
  #armBackpressure() {
    if (this.#backpressureTimer) return
    this.#backpressureTimer = setTimeout(
      () => this.close('status-backpressure'),
      FARM_STATUS_BACKPRESSURE_TIMEOUT_MS,
    )
  }
  close(reason = 'closed') {
    if (this.#terminal) return
    this.#terminal = true
    clearTimeout(this.#timer)
    clearTimeout(this.#backpressureTimer)
    this.#controller.abort()
    this.#signal.removeEventListener('abort', this.#abort)
    try {
      this.#unsubscribe()
    } catch {}
    try {
      this.#unsubscribeTerminal()
    } catch {}
    try {
      this.#provider?.close()
    } catch {}
    try {
      this.#client.close(reason)
    } catch {}
  }
}
