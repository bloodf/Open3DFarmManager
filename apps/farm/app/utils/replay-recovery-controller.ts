import { z } from 'zod'
import {
  prepareAuthenticatedRecoveryRead,
  verifyAuthenticatedRecoveryRead,
  type AuthenticatedRecoveryRead,
} from './webrtc/pause-control-peer'
import { canonicalize } from '../../../../packages/farm-protocol/src/canonical'
import { SignedCommandV2 } from '../../../../packages/farm-protocol/src/command-v2'
import { ControlSessionBinding } from '../../../../packages/farm-protocol/src/control-session-binding'
import {
  ExtendedControlAction,
  controlRoleAllowed,
} from '../../../../packages/farm-protocol/src/control-actions'
import {
  MAX_REPLAY_RECOVERY_WIRE_BYTES,
  type ReplayAttemptRef,
  type ReplayInspectionReceipt,
  type ReplayOutcomeEvidence,
  type ReplayRecoveryReply,
  type ReplayRecoveryRequest,
  decodeReplayRecoveryReply,
  encodeReplayRecoveryRequest,
  replayRecoveryReplyMatches,
} from '../../../../packages/farm-protocol/src/replay-recovery'
import type {
  ReplayContext,
  createReplayAttemptStore,
} from './replay-attempt-store'

/**
 * Inactive parent-owned recovery controller. It reads or inspects one exact
 * durable attempt only on an explicit user action, over a transport supplied by
 * the parent. It holds no send, retry, resend or hold-release authority: the
 * Connector remains the authority and the local hold reflects only a receipt
 * already committed by the durable store.
 */
export const RECOVERY_DEADLINE_MS = 5000
export const MAX_RECOVERY_REQUESTS_PER_SESSION = 8

/** Fresh verified control facts the parent derives from the current session. Never stored. */
export const VerifiedRecoveryControl = z.strictObject({
  role: z.enum(['owner', 'admin', 'operator']),
  actions: z.array(ExtendedControlAction).min(1).max(64),
  account_id: SignedCommandV2.shape.account_id,
  key_id: SignedCommandV2.shape.key_id,
  browser_thumbprint: ControlSessionBinding.shape.browser_thumbprint,
  origin: ControlSessionBinding.shape.origin,
  farm_id: SignedCommandV2.shape.farm_id,
  agent_id: SignedCommandV2.shape.agent_id,
  assignment_id: SignedCommandV2.shape.assignment_id,
  printer_key: z.string().min(1).max(128),
  transport_id: SignedCommandV2.shape.transport_id,
  connector_fingerprint: ControlSessionBinding.shape.connector_fingerprint,
  issued_at: z.number().int().nonnegative().safe(),
  expires_at: z.number().int().nonnegative().safe(),
  view: z.string().min(1).max(128),
})
export type VerifiedRecoveryControl = z.infer<typeof VerifiedRecoveryControl>

/** Future negotiated recovery channel. The current runtime provides none. */
export type RecoveryTransport = Readonly<{
  negotiated: () => boolean
  transportId: () => string
  nextSeq: () => number
  send: (wire: string) => void
  onReply: (listener: (wire: unknown) => void) => () => void
}>

export const unsupportedRecoveryTransport: RecoveryTransport = Object.freeze({
  negotiated: () => false,
  transportId: () => '',
  nextSeq: () => {
    throw new Error('Recovery is not negotiated')
  },
  send: () => {
    throw new Error('Recovery is not negotiated')
  },
  onReply: () => () => {},
})

type Store = Pick<
  ReturnType<typeof createReplayAttemptStore>,
  'loadReplayAttempts' | 'recordReplayEvidence' | 'recordReplayInspection'
> &
  Partial<
    Pick<
      ReturnType<typeof createReplayAttemptStore>,
      | 'recordReplayRecovery'
      | 'beginReplayRecovery'
      | 'recordAuthorizedTerminalRecovery'
    >
  >
type Timers = Readonly<{
  set: (run: () => void, ms: number) => unknown
  clear: (handle: unknown) => void
}>
export type ReplayRecoveryControllerInput = Readonly<{
  store: Store
  context: ReplayContext
  currentControl: () => VerifiedRecoveryControl | null
  transport?: RecoveryTransport
  now: () => number
  requestId: () => string
  timers?: Timers
}>

export type RecoveryRefusal =
  | 'unsupported'
  | 'disposed'
  | 'busy'
  | 'session-limit'
  | 'unauthorized'
  | 'not-found'
  | 'not-inspectable'
  | 'storage-unavailable'
export type RecoveryOutcome =
  | { status: 'refused'; reason: RecoveryRefusal }
  | { status: 'cancelled' | 'deadline' | 'aborted' | 'commit-failed' }
  | { status: 'unavailable' }
  | {
      status: 'evidence'
      evidence: ReplayOutcomeEvidence
      holdReleased: boolean
    }
  | { status: 'recorded'; holdReleased: boolean }

type Pending = {
  request: ReplayRecoveryRequest
  epoch: number
  identity: string
  resolveMissing: boolean
  timer: unknown
  settle: (outcome: RecoveryOutcome) => void
}

const encoder = new TextEncoder()
const bindingKeys = [
  'account_id',
  'key_id',
  'browser_thumbprint',
  'origin',
  'farm_id',
  'agent_id',
  'assignment_id',
  'printer_key',
] as const
const defaultTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

function wireFits(wire: unknown): wire is string {
  return (
    typeof wire === 'string' &&
    wire.length <= MAX_REPLAY_RECOVERY_WIRE_BYTES &&
    encoder.encode(wire).byteLength <= MAX_REPLAY_RECOVERY_WIRE_BYTES
  )
}

export function createReplayRecoveryController(
  input: ReplayRecoveryControllerInput,
) {
  const { store, now, requestId } = input
  const context = Object.freeze({ ...input.context })
  const transport = input.transport ?? unsupportedRecoveryTransport
  const timers = input.timers ?? defaultTimers
  let epoch = 0
  let disposed = false
  let sent = 0
  let pending: Pending | null = null
  let detach: (() => void) | null = null

  // Revalidated before load, before send and at response time; never cached.
  function verified(
    attempt: ReplayAttemptRef,
    action: 'start_library_print' | 'clear_hold',
  ): VerifiedRecoveryControl | null {
    let raw: unknown
    try {
      raw = input.currentControl()
    } catch {
      return null
    }
    const parsed = VerifiedRecoveryControl.safeParse(raw)
    if (!parsed.success) return null
    const control = parsed.data
    const at = now()
    if (!(control.issued_at <= at && at < control.expires_at)) return null
    if (!control.actions.includes(action)) return null
    if (!controlRoleAllowed(control.role, action)) return null
    if (action === 'clear_hold' && control.role === 'operator') return null
    if (!transport.negotiated()) return null
    if (control.transport_id !== transport.transportId()) return null
    for (const key of bindingKeys) {
      if (control[key] !== attempt[key] || context[key] !== attempt[key])
        return null
    }
    return control
  }
  function identityOf(control: VerifiedRecoveryControl): string {
    return canonicalize({ ...control, actions: [...control.actions].sort() })
  }

  function finish(outcome: RecoveryOutcome) {
    const current = pending
    if (!current) return
    pending = null
    timers.clear(current.timer)
    current.settle(outcome)
  }
  /** Any role, context, capability, peer, account, view or disposal change. */
  function invalidate() {
    epoch++
    finish({ status: 'aborted' })
  }

  async function findAttempt(cmdId: string) {
    const loaded = await store.loadReplayAttempts(context)
    if (loaded.status !== 'available') return 'storage-unavailable' as const
    const row = loaded.records.find(
      (record) => record.prepared.attempt.cmd_id === cmdId,
    )
    return row ?? ('not-found' as const)
  }

  async function committedRelease(attempt: ReplayAttemptRef) {
    const loaded = await store.loadReplayAttempts(context)
    if (loaded.status !== 'available') return false
    const row = loaded.records.find(
      (record) =>
        canonicalize(record.prepared.attempt) === canonicalize(attempt),
    )
    return Boolean(
      row?.receipt &&
      row.receipt.hold === 'released' &&
      row.receipt.original_outcome === 'outcome-unknown' &&
      canonicalize(row.receipt.attempt) === canonicalize(attempt),
    )
  }

  async function commit(
    request: ReplayRecoveryRequest,
    reply: ReplayRecoveryReply,
    startEpoch: number,
    proof: AuthenticatedRecoveryRead | null,
    resolveMissing: boolean,
    currentIdentity: string,
  ): Promise<RecoveryOutcome> {
    const stillAuthorized = () => {
      if (!resolveMissing) return epoch === startEpoch
      const control = verified(
        request.attempt,
        request.t === 'control.recovery-read'
          ? 'start_library_print'
          : 'clear_hold',
      )
      return (
        !disposed &&
        epoch === startEpoch &&
        !!control &&
        identityOf(control) === currentIdentity
      )
    }
    if (!stillAuthorized()) return { status: 'aborted' }
    if (reply.result.status === 'unavailable') return { status: 'unavailable' }
    const receipt: ReplayInspectionReceipt | null =
      reply.t === 'control.recovery-inspection-result'
        ? reply.result.status === 'recorded'
          ? reply.result.receipt
          : null
        : reply.result.status === 'evidence'
          ? reply.result.inspection
          : null
    try {
      if (reply.t === 'control.recovery-result') {
        if (reply.result.status !== 'evidence') return { status: 'unavailable' }
        if (resolveMissing) {
          if (!proof || !store.recordReplayRecovery)
            return { status: 'unavailable' }
          if (reply.result.evidence.outcome === 'outcome-unknown') {
            await store.recordReplayRecovery(
              context,
              request.attempt,
              proof,
              now(),
            )
          } else {
            if (!store.recordAuthorizedTerminalRecovery)
              return { status: 'unavailable' }
            await store.recordAuthorizedTerminalRecovery(
              {
                context,
                attempt: request.attempt,
                outcome: reply.result.evidence.outcome,
                request_id: request.request_id,
                transport_id: request.transport_id,
                seq: request.seq,
                recovered_at: now(),
              },
              now(),
              proof,
            )
          }
        } else
          await store.recordReplayEvidence(
            context,
            request.attempt,
            reply.result.evidence,
          )
      }
      if (!stillAuthorized()) return { status: 'aborted' }
      if (
        resolveMissing &&
        reply.t === 'control.recovery-result' &&
        reply.result.status === 'evidence' &&
        reply.result.evidence.outcome !== 'outcome-unknown'
      ) {
        const loaded = await store.loadReplayAttempts(context)
        if (!stillAuthorized()) return { status: 'aborted' }
        if (loaded.status !== 'available') return { status: 'commit-failed' }
        const row = loaded.records.find(
          (value) =>
            canonicalize(value.prepared.attempt) ===
            canonicalize(request.attempt),
        )
        if (
          !row ||
          !('authorizedTerminalRecovery' in row) ||
          row.originalTransportResult !== null ||
          row.unknownEvidence ||
          row.evidence?.outcome === 'outcome-unknown' ||
          row.authorizedTerminalRecovery.request_id !== request.request_id ||
          row.authorizedTerminalRecovery.transport_id !==
            request.transport_id ||
          row.authorizedTerminalRecovery.seq !== request.seq ||
          row.authorizedTerminalRecovery.outcome !==
            reply.result.evidence.outcome
        )
          return { status: 'aborted' }
      }
      if (receipt) await store.recordReplayInspection(context, receipt)
    } catch {
      return { status: 'commit-failed' }
    }
    if (!stillAuthorized()) return { status: 'aborted' }
    const holdReleased = await committedRelease(request.attempt)
    if (!stillAuthorized()) return { status: 'aborted' }
    if (
      reply.t === 'control.recovery-result' &&
      reply.result.status === 'evidence'
    )
      return {
        status: 'evidence',
        evidence: reply.result.evidence,
        holdReleased,
      }
    return { status: 'recorded', holdReleased }
  }

  function receive(wire: unknown) {
    const current = pending
    if (!current || disposed) return
    if (!wireFits(wire)) return
    let reply: ReplayRecoveryReply
    try {
      reply = decodeReplayRecoveryReply(wire)
    } catch {
      return
    }
    if (!replayRecoveryReplyMatches(current.request, reply)) return
    const action =
      current.request.t === 'control.recovery-read'
        ? 'start_library_print'
        : 'clear_hold'
    const control = verified(current.request.attempt, action)
    if (
      current.epoch !== epoch ||
      !control ||
      identityOf(control) !== current.identity
    ) {
      invalidate()
      return
    }
    const proof = current.resolveMissing
      ? verifyAuthenticatedRecoveryRead(
          transport,
          current.request,
          reply,
          control,
          () =>
            !disposed && current.epoch === epoch
              ? verified(current.request.attempt, 'start_library_print')
              : null,
        )
      : null
    if (current.resolveMissing && !proof) {
      finish({ status: 'unavailable' })
      return
    }
    // Seal before committing: duplicates and late replies are dropped.
    pending = null
    timers.clear(current.timer)
    void commit(
      current.request,
      reply,
      current.epoch,
      proof,
      current.resolveMissing,
      current.identity,
    ).then(current.settle, () => current.settle({ status: 'commit-failed' }))
  }

  async function run(
    cmdId: string,
    kind: 'read' | 'inspect',
    inspectionId?: string,
    resolveMissing = false,
  ): Promise<RecoveryOutcome> {
    const refuse = (reason: RecoveryRefusal): RecoveryOutcome => ({
      status: 'refused',
      reason,
    })
    if (disposed) return refuse('disposed')
    if (!transport.negotiated()) return refuse('unsupported')
    if (pending) return refuse('busy')
    if (sent >= MAX_RECOVERY_REQUESTS_PER_SESSION)
      return refuse('session-limit')
    const startEpoch = epoch
    const row = await findAttempt(cmdId)
    if (disposed) return refuse('disposed')
    if (epoch !== startEpoch) return { status: 'aborted' }
    if (pending) return refuse('busy')
    if (typeof row === 'string') return refuse(row)
    if (
      resolveMissing &&
      (!('version' in row) ||
        row.version !== 2 ||
        row.prepared.originalOutcome !== 'pending' ||
        !('originalTransportResult' in row) ||
        ('recoveryRead' in row && row.recoveryRead) ||
        !('unknownEvidence' in row) ||
        row.originalTransportResult !== null ||
        row.unknownEvidence ||
        row.receipt ||
        row.evidence?.outcome === 'outcome-unknown')
    )
      return { status: 'unavailable' }
    const attempt = row.prepared.attempt
    const action = kind === 'read' ? 'start_library_print' : 'clear_hold'
    const control = verified(attempt, action)
    if (!control) return refuse('unauthorized')
    if (
      kind === 'inspect' &&
      (row.receipt ||
        row.prepared.originalOutcome === 'not-sent' ||
        row.prepared.originalOutcome === 'applied' ||
        (row.evidence &&
          row.evidence.outcome !== 'outcome-unknown' &&
          !('recoveryRead' in row && row.recoveryRead)))
    )
      return refuse('not-inspectable')
    let request: ReplayRecoveryRequest
    let wire: string
    try {
      const correlation = {
        v: 1 as const,
        request_id: requestId(),
        transport_id: control.transport_id,
        seq: transport.nextSeq(),
        attempt,
      }
      request =
        kind === 'read'
          ? { ...correlation, t: 'control.recovery-read' }
          : {
              ...correlation,
              t: 'control.recovery-inspect',
              inspection_id: inspectionId ?? '',
              declaration: 'printer-checked',
            }
      wire = encodeReplayRecoveryRequest(request)
      if (!wireFits(wire)) return refuse('unauthorized')
    } catch {
      return refuse('unauthorized')
    }
    if (
      resolveMissing &&
      (!store.recordReplayRecovery ||
        !store.recordAuthorizedTerminalRecovery ||
        !store.beginReplayRecovery ||
        !prepareAuthenticatedRecoveryRead(transport, request, control))
    )
      return { status: 'unavailable' }
    detach ??= transport.onReply(receive)
    return new Promise<RecoveryOutcome>((settle) => {
      const entry: Pending = {
        request,
        epoch: startEpoch,
        identity: identityOf(control),
        resolveMissing,
        timer: null,
        settle,
      }
      pending = entry
      sent++
      entry.timer = timers.set(() => {
        if (pending === entry) finish({ status: 'deadline' })
      }, RECOVERY_DEADLINE_MS)
      const send = () => {
        if (pending !== entry) return
        const latest = verified(attempt, action)
        if (
          disposed ||
          epoch !== startEpoch ||
          !latest ||
          identityOf(latest) !== entry.identity
        ) {
          finish({ status: 'aborted' })
          return
        }
        try {
          transport.send(wire)
        } catch {
          finish({ status: 'aborted' })
        }
      }
      if (resolveMissing && store.beginReplayRecovery) {
        void store.beginReplayRecovery(context, request).then(send, () => {
          if (pending === entry) finish({ status: 'commit-failed' })
        })
      } else send()
    })
  }

  return {
    /**
     * A pending handoff can only be resolved by a terminal read with
     * authenticated provenance from the actual admitted peer channel.
     */
    async resolvePending(
      cmdId: string,
      trigger: 'user-read',
    ): Promise<RecoveryOutcome> {
      if (trigger !== 'user-read')
        return { status: 'refused', reason: 'unauthorized' }
      if (disposed) return { status: 'refused', reason: 'disposed' }
      return run(cmdId, 'read', undefined, true)
    },
    /** Explicit user read of one exact stored attempt. Never automatic. */
    read(cmdId: string, trigger: 'user-read'): Promise<RecoveryOutcome> {
      if (trigger !== 'user-read')
        return Promise.resolve({ status: 'refused', reason: 'unauthorized' })
      return run(cmdId, 'read')
    },
    /** Owner/admin declared inspection. The receipt comes only from the Connector. */
    inspect(
      cmdId: string,
      inspectionId: string,
      declaration: 'printer-checked',
    ): Promise<RecoveryOutcome> {
      if (declaration !== 'printer-checked')
        return Promise.resolve({ status: 'refused', reason: 'unauthorized' })
      return run(cmdId, 'inspect', inspectionId)
    },
    /** Local hold reflects only an exact durably committed authorized receipt. */
    async holdReleased(attempt: ReplayAttemptRef): Promise<boolean> {
      if (disposed) return false
      const startEpoch = epoch
      const released = await committedRelease(attempt)
      return epoch === startEpoch && !disposed && released
    },
    /** Cancellation infers no outcome and never retries. */
    cancel() {
      finish({ status: 'cancelled' })
    },
    invalidate,
    dispose() {
      if (disposed) return
      disposed = true
      invalidate()
      detach?.()
      detach = null
    },
    get outstanding() {
      return pending !== null
    },
    get requestsSent() {
      return sent
    },
  }
}
export type ReplayRecoveryController = ReturnType<
  typeof createReplayRecoveryController
>
