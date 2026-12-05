import { DriverRefusalError } from '../control/driver-refusal.ts'
import {
  controlSourceState,
  type ExtendedControlAction,
} from '../../../farm-protocol/src/control-actions.ts'
import { readKobraClientCertMaterial } from '../config/kobra-x-cert.ts'
import type {
  ControlObservation,
  PauseDriver,
  PauseRpcResult,
} from '../control/pause-dispatcher.ts'
import {
  readKobraXPrinterBinding,
  readPrinterBinding,
  type PrinterBinding,
} from '../control/printer-binding.ts'
import { record } from './discovery.ts'
import type { KobraXFacts } from './facts.ts'
import { connectKobraX } from './index.ts'
import {
  reportRefusal,
  type KobraXOutcome,
  type KobraXReport,
} from './requests.ts'
import {
  KOBRA_X_REPORT_WAIT_MS,
  KOBRA_X_SIGNED_ACTIONS,
} from './control-support.ts'
import { createKobraXStateEvidence } from './state-evidence.ts'

export { KOBRA_X_SIGNED_ACTIONS }

function reportedEffect(
  action: ExtendedControlAction,
  args: Record<string, unknown>,
  { data, type }: KobraXReport,
  observedMono: number,
): ControlObservation['effect'] {
  switch (action) {
    case 'set_temperature': {
      if (type !== 'tempature' && type !== 'print') return
      const heater = args.heater
      if (heater !== 'extruder' && heater !== 'bed') return
      const target_c =
        heater === 'extruder'
          ? data.target_nozzle_temp
          : data.target_hotbed_temp
      if (typeof target_c === 'number')
        return { kind: 'temperature', heater, target_c, observedMono }
      return
    }
    case 'set_fan': {
      if (type !== 'fan' && type !== 'print') return
      const percent = (type === 'print' ? record(data.settings) : data)
        .fan_speed_pct
      if (typeof percent === 'number')
        return { kind: 'fan', fan: 'part', percent, observedMono }
      return
    }
    case 'set_light':
      if (type === 'light' && (data.status === 0 || data.status === 1))
        return { kind: 'light', on: data.status === 1, observedMono }
      return
    case 'load_filament':
      // The native executor matches both box id and loaded slot before this result.
      if (type === 'multiColorBox' && typeof args.tray === 'number')
        return { kind: 'filament', tray: args.tray, observedMono }
      return
    case 'unload_filament':
      if (type === 'multiColorBox')
        return { kind: 'filament', tray: null, observedMono }
      return
  }
}

/** One signed attempt on one fixed, pinned LAN connection. */
export function openFixedKobraXControl(input: {
  binding: PrinterBinding
  guarded?: boolean
  connectionGeneration: number
  clock: { monotonicNow(): number }
  publish(observation: ControlObservation | null): void
  signal: AbortSignal
  connect?: typeof connectKobraX
}) {
  const local = readKobraXPrinterBinding(input.binding)
  const mapping = readPrinterBinding(input.binding)
  if (!local || !mapping || input.signal.aborted)
    throw new Error('Kobra X control unavailable')
  const { assignment_id: assignmentId, printer_key: printerKey } = mapping
  let adapter: Awaited<ReturnType<typeof connectKobraX>> | undefined
  let closing: Promise<void> | undefined
  let stopped = false
  let guarded = input.guarded === true
  let attempted = false
  let commandSent = false
  let latest: ControlObservation | undefined
  let readConfirmation: (() => ControlObservation | undefined) | undefined
  const stateEvidence = createKobraXStateEvidence()
  let currentFacts: KobraXFacts | undefined
  let sequence = 0
  let notify: (() => void) | undefined
  const otherEffects = new Map<string, { report: KobraXReport; time: number }>()
  let watchEffect: ((report: KobraXReport) => void) | undefined
  const effectReports = new Map<
    string,
    {
      report: KobraXReport
      source: 'query' | 'request'
      time: number
    }
  >()
  const failure = () => new Error('Kobra X control unavailable')
  /**
   * Owns cancellation of everything this attempt started: the setup fetches, a
   * prepared send the core never handed off, and the waits below.
   */
  const owner = new AbortController()
  /** Work this attempt started that can still reach the wire or the transport. */
  const children = new Set<Promise<unknown>>()
  /** Registers the child before it can await anything, so close can drain it. */
  function retain<T>(start: () => Promise<T>): Promise<T> {
    let work: Promise<T>
    try {
      work = Promise.resolve(start())
    } catch (error) {
      work = Promise.reject(error)
    }
    children.add(work)
    void work.then(
      () => children.delete(work),
      () => children.delete(work),
    )
    return work
  }
  /** Cancels the one prepared send that has not reached the core handoff. */
  let unsent: (() => void) | undefined
  function stop() {
    if (stopped) return
    stopped = true
    latest = undefined
    input.publish(null)
    notify?.()
    // Nothing may reach the wire after this. A send the core never authorized
    // is ended here rather than left able to publish later.
    const cancel = unsent
    unsent = undefined
    cancel?.()
    owner.abort()
    if (adapter) closing = adapter.close(guarded)
  }
  input.signal.addEventListener('abort', stop, { once: true })

  function waitFor(predicate: () => boolean) {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        notify = undefined
        reject(failure())
      }, KOBRA_X_REPORT_WAIT_MS)
      notify = () => {
        if (!stopped && !predicate()) return
        clearTimeout(timer)
        notify = undefined
        if (stopped) reject(failure())
        else resolve()
      }
      notify()
    })
  }

  /** Maps a local refusal reason to the one typed pre-write refusal. */
  function refusalError(reason: string) {
    return new DriverRefusalError(
      /^(?:invalid-|unknown-slot|tray-required)/.test(reason)
        ? 'invalid-command'
        : /^unsupported-/.test(reason)
          ? 'unsupported-action'
          : 'state',
      failure().message,
    )
  }

  /**
   * Everything after the command's own outcome is known, shared by the legacy
   * send and the enclosed one: the read-back queries, the wait for fresh
   * correlated evidence, and the typed refusal for a command never written.
   *
   * `authorized` marks the enclosed path, where the core already authorized and
   * permitted before the send. There a refusal can no longer mean "not sent":
   * the one typed pre-write refusal must never be thrown once a write may have
   * started, so an unknown outcome is reported as an unacknowledged result.
   */
  async function afterOutcome(
    action: ExtendedControlAction,
    args: Record<string, unknown>,
    request: { signal: AbortSignal },
    outcome: KobraXOutcome<unknown>,
    sent: boolean,
    baseline: ReturnType<typeof stateEvidence.get>,
    authorized = false,
  ): Promise<PauseRpcResult> {
    if (outcome.kind !== 'confirmed') {
      if (
        !authorized &&
        !sent &&
        outcome.kind === 'refused' &&
        outcome.stage === 'local' &&
        outcome.reason !== 'not-authorized'
      )
        throw refusalError(outcome.reason)
      return { acknowledged: false }
    }
    // Telemetry that changed because the command worked is expected here and
    // may have invalidated the pre-send evidence. Confirmation below never
    // reuses it: it waits for fresh correlated replies to new state queries.
    if (stopped || request.signal.aborted || !baseline)
      return { acknowledged: false }

    const commandReport = outcome.report
    const effectType = commandReport.type
    const stateAction =
      action === 'pause' || action === 'resume' || action === 'cancel'
    const refreshEffect =
      !stateAction &&
      action !== 'start_print' &&
      (effectType === 'tempature' ||
        effectType === 'multiColorBox' ||
        effectType === 'print')
    const initialEffect = effectReports.get(effectType)
    const checkEffect =
      stateAction || action === 'start_print'
        ? undefined
        : outcome.effectMatches
    let effectChanged =
      !!checkEffect &&
      !!initialEffect &&
      (reportRefusal(initialEffect.report) !== null ||
        !checkEffect(initialEffect.report))
    const checkReport = (report: KobraXReport) => {
      if (
        report.type === effectType &&
        checkEffect &&
        (reportRefusal(report) !== null || !checkEffect(report))
      )
        effectChanged = true
    }
    if (!stateAction && action !== 'start_print') {
      const other = otherEffects.get(effectType)
      if (other && initialEffect && other.time >= initialEffect.time)
        checkReport(other.report)
      watchEffect = checkReport
    }

    readConfirmation = () => {
      const job = stateEvidence.get()
      if (!latest || !job || effectChanged || stopped || request.signal.aborted)
        return
      if (action === 'start_print') {
        // The command report only narrows the match (it can block a start, never
        // prove one): the evidence is the post-send idle-to-printing transition.
        const taskId = commandReport.data.taskid
        const wasIdle =
          baseline?.printState === 'idle' ||
          baseline?.printState === 'cancelled'
        if (
          !wasIdle ||
          job.phase !== 'printing' ||
          job.filename !== args.file ||
          (typeof taskId === 'string' &&
            taskId !== '-1' &&
            job.taskId !== taskId)
        )
          return
        return {
          ...latest,
          effect: {
            kind: 'file',
            filename: job.filename!,
            observedMono: latest.receivedMono,
          },
        }
      }
      if (stateAction) {
        const target =
          action === 'pause'
            ? 'paused'
            : action === 'resume'
              ? 'printing'
              : 'idle'
        if (
          job.printState !== target &&
          !(action === 'cancel' && job.printState === 'cancelled')
        )
          return
        if (
          action !== 'cancel' &&
          baseline?.taskId &&
          job.taskId !== baseline.taskId
        )
          return
        return action === 'cancel'
          ? { ...latest, printState: 'cancelled' }
          : latest
      }
      const observation = effectReports.get(effectType)
      if (
        !observation ||
        (refreshEffect && observation.source !== 'query') ||
        !checkEffect?.(observation.report)
      )
        return
      const effect = reportedEffect(
        action,
        args,
        observation.report,
        observation.time,
      )
      if (!effect) return
      return {
        ...latest,
        effect,
        receivedMono: Math.max(latest.receivedMono, observation.time),
      }
    }

    stateEvidence.reset()
    latest = undefined
    if (refreshEffect) effectReports.delete(effectType)
    adapter!.refreshControlState(refreshEffect ? effectType : undefined)
    try {
      await waitFor(
        () =>
          effectChanged ||
          !!readConfirmation?.() ||
          (action === 'start_print' &&
            stateEvidence.get()?.phase === 'printing'),
      )
    } catch {
      return { acknowledged: false }
    }
    return { acknowledged: !!readConfirmation() }
  }

  async function send(
    action: ExtendedControlAction,
    args: Record<string, unknown>,
    request: Parameters<NonNullable<PauseDriver['execute']>>[2],
  ) {
    if (
      !adapter ||
      stopped ||
      attempted ||
      request.binding !== input.binding ||
      request.signal.aborted
    )
      throw failure()
    attempted = true
    if (
      action === 'load_filament' ||
      action === 'unload_filament' ||
      (action === 'start_print' && args.ams_mapping !== undefined)
    )
      await waitFor(() => !!currentFacts?.boxes.length)
    let sent = false
    let baseline: ReturnType<typeof stateEvidence.get>
    const outcome = await adapter.control.execute(action, args, {
      signal: request.signal,
      beforeSend() {
        if (
          stopped ||
          !latest?.ready ||
          !controlSourceState(action, latest.printState) ||
          request.signal.aborted ||
          readKobraXPrinterBinding(input.binding) !== local
        )
          return false
        baseline = stateEvidence.get()
        sent = request.beforeSend()
        commandSent = sent
        // A report from before the write says nothing about its effect. On a
        // printer-assigned printer no exact report replaces it, and a stale
        // query reply would hide the read-back.
        if (sent) {
          effectReports.clear()
          otherEffects.clear()
        }
        return sent
      },
    })
    return afterOutcome(action, args, request, outcome, sent, baseline)
  }

  /**
   * Builds the one enclosed send for this attempt. Everything a send needs is
   * decided and registered before this returns: the gate, the printer claim,
   * the request's own msgid and its wire bytes. The core authorizes last and
   * calls `send` on its own synchronous stack, so no await separates the
   * authorization from the publish and no driver re-check can send instead.
   */
  async function prepareCommand(
    action: ExtendedControlAction,
    args: Record<string, unknown>,
    request: { binding: PrinterBinding; signal: AbortSignal },
  ) {
    if (!KOBRA_X_SIGNED_ACTIONS.includes(action))
      throw refusalError('unsupported-action')
    guarded = true
    if (
      !adapter ||
      stopped ||
      attempted ||
      request.binding !== input.binding ||
      request.signal.aborted
    )
      throw failure()
    attempted = true
    if (action === 'load_filament' || action === 'unload_filament')
      await waitFor(() => !!currentFacts?.boxes.length)
    if (stopped || !adapter || request.signal.aborted) throw failure()
    const prepared = adapter.control.prepare(action, args, request.signal)
    // A refusal here is decided before anything was registered or written, so
    // it stays the one typed pre-write refusal the dispatcher may trust.
    if (prepared.kind === 'refused') throw refusalError(prepared.outcome.reason)
    let sent = false
    let baseline: ReturnType<typeof stateEvidence.get>
    // Registered before any await, so close drains the read-back with it.
    const acknowledgement = retain(() =>
      prepared.completion.then((outcome) =>
        afterOutcome(action, args, request, outcome, sent, baseline, true),
      ),
    )
    const cancel = () => prepared.cancel()
    unsent = cancel
    let used = false
    return Object.freeze({
      send(): undefined {
        if (used) return undefined
        used = true
        if (unsent === cancel) unsent = undefined
        // The core authorized and permitted before calling this, so nothing
        // here may refuse on authorization. Only the two facts its final block
        // does not re-check can still stop the write; either leaves the
        // outcome unknown rather than reporting a command that was not sent.
        if (
          stopped ||
          !adapter ||
          readKobraXPrinterBinding(input.binding) !== local
        ) {
          prepared.cancel()
          return undefined
        }
        baseline = stateEvidence.get()
        sent = true
        commandSent = true
        // A report from before the write says nothing about its effect.
        effectReports.clear()
        otherEffects.clear()
        return prepared.send()
      },
      waitForAcknowledgement: () => acknowledgement,
    })
  }

  const driver: PauseDriver = {
    // Retained as well: a legacy send still owns post-send read queries, which
    // are later writes, so closing must wait for it rather than drop it.
    execute: (action, args, request) =>
      retain(() => send(action, args, request)),
    pauseOnce: (request) =>
      retain(() =>
        send(request.action ?? 'pause', request.args ?? {}, request),
      ),
    guardedExecute: (action, args, request) =>
      retain(() => prepareCommand(action, args, request)),
    guardedPauseOnce: (request) =>
      retain(() =>
        prepareCommand(request.action ?? 'pause', request.args ?? {}, request),
      ),
    async waitForPaused({ binding, after, signal }) {
      const confirmed = readConfirmation?.()
      if (
        binding !== input.binding ||
        signal.aborted ||
        stopped ||
        !confirmed ||
        confirmed.sequence <= after.sequence ||
        confirmed.connectionGeneration !== after.connectionGeneration ||
        confirmed.receivedMono <= after.sentMono
      )
        return null
      // The dispatcher aborts its command signal before persisting a confirmed
      // result. Its explicit closeAttempt still closes this connection.
      input.signal.removeEventListener('abort', stop)
      return confirmed
    },
  }
  return {
    driver,
    prepare() {
      return retain(async () => {
        const identity = readKobraClientCertMaterial(local.clientCertFile)
        if (!identity.ok) throw failure()
        adapter = await (input.connect ?? connectKobraX)({
          address: local.host,
          requireDrainedWrites: input.guarded === true,
          printerKey,
          pinSha256: local.pinSha256,
          expectedIdentity: local,
          // Only a binding qualified for it leaves exact report IDs. The
          // fallback settles the transport wait; confirmation below still needs
          // state read back with our own query IDs.
          ...(local.reportIdentity
            ? { reportIdentity: local.reportIdentity }
            : {}),
          clientIdentity: {
            cert: identity.cert.certificatePem,
            key: identity.cert.keyPem,
          },
          reconnectMs: 0,
          // Closing this attempt cancels setup fetches too, not only commands.
          signal: AbortSignal.any([input.signal, owner.signal]),
          onDisconnect: stop,
          onReport(report, _snapshot, facts, source) {
            if (stopped) return
            currentFacts = facts
            const now = input.clock.monotonicNow()
            watchEffect?.(report)
            if (
              ['print', 'tempature', 'fan', 'light', 'multiColorBox'].includes(
                report.type,
              )
            ) {
              if (source === 'other')
                otherEffects.set(report.type, { report, time: now })
              else effectReports.set(report.type, { report, source, time: now })
            }
            if (
              (source !== 'request' || reportRefusal(report) !== null) &&
              stateEvidence.report(report, source === 'query')
            ) {
              const evidence = stateEvidence.get()
              latest = evidence && {
                assignmentId,
                printerKey,
                printState: evidence.printState,
                connectionGeneration: input.connectionGeneration,
                sequence: ++sequence,
                ready: true,
                readyObservedMono: now,
                printStateObservedMono: now,
                receivedMono: now,
              }
              // After the send, the printer changing state is the command's own
              // effect. Confirmation never reuses the pre-send evidence, so a
              // contradiction only keeps it from confirming. Withdrawing the
              // observation would void a command that was already sent.
              if (latest || (stateEvidence.invalidated() && !commandSent))
                input.publish(latest ?? null)
            }
            notify?.()
          },
        })
        if (stopped || input.signal.aborted) {
          await adapter.close(guarded)
          throw failure()
        }
        await waitFor(() => !!latest)
      })
    },
    async close() {
      input.signal.removeEventListener('abort', stop)
      stop()
      // Every child this attempt started settles before the connection counts
      // as closed: a delayed write callback or a failing transport close keeps
      // this pending instead of letting the core mint a quiescent proof.
      await Promise.allSettled([...children])
      await closing
    },
  }
}
