/**
 * Guarded HALOT pause, resume and stop. Reached only through the Connector's
 * signed-command dispatcher. One frame per attempt, never retried; only a later
 * status reply confirms it (docs/protocols/halot.md, "Commands").
 */
import { setTimeout as delay } from 'node:timers/promises'
import {
  controlTargetState,
  type ExtendedControlAction,
} from '../../../farm-protocol/src/control-actions.ts'
import {
  readHalotPrinterBinding,
  readPrinterBinding,
  type PrinterBinding,
} from '../control/printer-binding.ts'
import type {
  ControlObservation,
  PauseDriver,
} from '../control/pause-dispatcher.ts'
import { DriverRefusalError } from '../control/driver-refusal.ts'
import { readHalotPassword } from './config.ts'
import {
  halotControls,
  HALOT_QUALIFIED_WRITES,
  halotUnqualifiedMessage,
  HALOT_START_MESSAGE,
  type HalotQualification,
  type HalotWrite,
} from './qualification.ts'
import {
  HalotCloseError,
  openHalotSession,
  type HalotSession,
} from './session.ts'
import { halotStatus } from './status.ts'

const NOT_SENT =
  'O comando não foi enviado: a impressora não está em condição de recebê-lo.'

/** `PRINT_PAUSE` toggles, so each action requires its own starting words. */
const OPERATIONS: Record<
  HalotWrite,
  {
    command: 'PRINT_PAUSE' | 'PRINT_STOP'
    from: readonly string[]
    /** Words that confirm the effect. */
    reached: readonly string[]
  }
> = {
  pause: {
    command: 'PRINT_PAUSE',
    from: ['PRINT_PROCESSING'],
    reached: ['PRINT_PAUSE', 'PRINT_STOP'],
  },
  resume: {
    command: 'PRINT_PAUSE',
    from: ['PRINT_PAUSE'],
    reached: ['PRINT_PROCESSING'],
  },
  // PRINT_STOP may mean paused, so it never confirms a stop.
  cancel: {
    command: 'PRINT_STOP',
    from: ['PRINT_PROCESSING', 'PRINT_PAUSE', 'PRINT_STOP'],
    reached: [],
  },
}

/** Inside the dispatcher's result window. */
const CONFIRM_TIMEOUT_MS = 4000

/**
 * The status word and job name a command was authorized against, read before its
 * frame left. An identical later observation is stale: it cannot prove an effect.
 */
type PreSendObservation = Readonly<{ wire: string; filename: string }>

export function openFixedHalotControl(input: {
  binding: PrinterBinding
  connectionGeneration: number
  clock: { monotonicNow(): number }
  publish(observation: ControlObservation | null): void
  signal: AbortSignal
  pollMs?: number
  confirmTimeoutMs?: number
  /** Local composition only; the shipped list is empty. */
  halotQualifiedWrites?: readonly HalotQualification[] | undefined
}) {
  const local = readHalotPrinterBinding(input.binding)
  const mapping = readPrinterBinding(input.binding)
  if (!local || !mapping || input.signal.aborted)
    throw new Error('HALOT control unavailable')
  const controller = new AbortController()
  let session: HalotSession | undefined
  let latest: ControlObservation | undefined
  let wire = ''
  let filename = ''
  /** The job seen at preparation: the only one a command may act on. */
  let preparedFile = ''
  let sequence = 0
  let prepared = false
  let preparationStarted = false
  let attempted = false
  let stopped = false
  let confirmed: HalotWrite | undefined
  let sentMono = 0
  let poll: ReturnType<typeof setTimeout> | undefined
  const failure = () => new Error('HALOT control unavailable')
  const children = new Set<Promise<unknown>>()
  let transportClose: Promise<void> | undefined
  function retain<T>(work: () => Promise<T>): Promise<T> {
    // Register before invoking work, including synchronous reentry from callbacks.
    const child = Promise.resolve().then(work)
    children.add(child)
    void child.then(
      () => children.delete(child),
      () => children.delete(child),
    )
    return child
  }
  function closeTransport() {
    if (!session || transportClose) return
    transportClose = session.closeAndDrain()
    // The public close barrier below preserves and rethrows this failure.
    void transportClose.catch(() => {})
  }

  function stop() {
    if (stopped) return
    stopped = true
    clearTimeout(lifetime)
    clearTimeout(poll)
    input.signal.removeEventListener('abort', stop)
    controller.abort()
    closeTransport()
    latest = undefined
    input.publish(null)
  }
  const lifetime = setTimeout(stop, 30_000)
  input.signal.addEventListener('abort', stop, { once: true })

  // One read at a time: the protocol pairs no reply with its request.
  let reading: Promise<unknown> = Promise.resolve()
  function refresh() {
    const readingBefore = reading
    const next = retain(() => readingBefore.then(read))
    reading = next.catch(() => undefined)
    return next
  }
  async function read() {
    if (stopped) throw failure()
    const reply = await session!.readStatus()
    if (stopped) throw failure()
    wire = reply.printStatus
    filename = reply.filename ?? ''
    const state =
      confirmed === 'cancel'
        ? 'cancelled'
        : wire === 'PRINT_STOP' && local!.expect.model !== 'HALOT-MAGE PRO'
          ? 'unknown'
          : halotStatus(reply).state
    const now = input.clock.monotonicNow()
    latest = Object.freeze({
      assignmentId: mapping!.assignment_id,
      printerKey: mapping!.printer_key,
      connectionGeneration: input.connectionGeneration,
      sequence: ++sequence,
      ready: state !== 'unknown' && state !== 'error',
      printState: state,
      readyObservedMono: now,
      printStateObservedMono: now,
      receivedMono: now,
    })
    input.publish(latest)
  }

  function schedule() {
    if (stopped) return
    poll = setTimeout(() => {
      // A failed read withdraws the observation: nothing is sent after it.
      void refresh().then(schedule, stop)
    }, input.pollMs ?? 1000)
  }

  async function send(
    action: ExtendedControlAction,
    request: Parameters<NonNullable<PauseDriver['execute']>>[2],
  ): Promise<{ acknowledged: boolean }> {
    // After a first attempt a frame may already have left.
    if (attempted) throw failure()
    const refuse = (
      refusal: DriverRefusalError['refusal'],
      message: string,
      userMessage = NOT_SENT,
    ) => new DriverRefusalError(refusal, message, { userMessage })
    if (action === 'start_print' || action === 'start_library_print')
      throw refuse(
        'unsupported-action',
        'HALOT upload and start are not implemented',
        HALOT_START_MESSAGE,
      )
    const model = local!.expect.model
    const allowed = halotControls(model, input.halotQualifiedWrites)
    if (!(allowed as readonly string[]).includes(action))
      throw refuse(
        'unsupported-action',
        `HALOT ${action} is not qualified for ${model}`,
        halotUnqualifiedMessage(model),
      )
    // Version and password replies identify neither printer nor job. Until the
    // signed command contract carries operator-confirmed identity and reconnect
    // consent, qualification alone must never authorize a physical write.
    if (!local!.simulated)
      throw refuse('state', 'HALOT printer identity cannot be verified')
    const name = action as HalotWrite
    const operation = OPERATIONS[name]
    if (
      stopped ||
      !prepared ||
      request.binding !== input.binding ||
      request.signal.aborted ||
      readHalotPrinterBinding(input.binding) !== local
    )
      throw refuse('state', 'HALOT control unavailable')
    attempted = true
    try {
      await refresh()
    } catch {
      throw refuse('state', 'HALOT status is unavailable')
    }
    const qualification = (
      input.halotQualifiedWrites ?? HALOT_QUALIFIED_WRITES
    ).find((entry) => entry.model === model && entry.operation === name)
    const from =
      name === 'resume'
        ? (qualification?.resumeFrom ?? operation.from)
        : operation.from
    const reached =
      name === 'cancel'
        ? (qualification?.cancelReached ?? []).filter(
            (word) =>
              word !== 'PRINT_END' &&
              word !== 'PRINT_GENERAL' &&
              word !== 'PRINT_COMPLETE',
          )
        : operation.reached.filter(
            (word) => word !== 'PRINT_STOP' || model === 'HALOT-MAGE PRO',
          )
    if (
      !halotJobIdentity(preparedFile) ||
      filename !== preparedFile ||
      !from.includes(wire) ||
      (name === 'resume' && wire === 'PRINT_STOP' && model !== 'HALOT-MAGE PRO')
    )
      throw refuse('state', `HALOT ${name} does not apply to ${wire}`)
    // The observation this frame is authorized against, read before it leaves.
    const beforeSend: PreSendObservation = { wire, filename }
    let permitted: boolean | undefined
    const sent = session!.write(operation.command, () => {
      if (stopped || request.signal.aborted) return false
      sentMono = input.clock.monotonicNow()
      // The dispatcher journal is the authoritative hold, including after rebinding.
      permitted = request.beforeSend()
      return permitted
    })
    if (!sent) {
      if (permitted === false) throw failure()
      throw refuse('state', 'HALOT command was not sent')
    }
    return acknowledge(name, reached, beforeSend)
  }

  async function acknowledge(
    name: HalotWrite,
    reached: readonly string[],
    before: PreSendObservation,
  ) {
    const deadline =
      performance.now() + (input.confirmTimeoutMs ?? CONFIRM_TIMEOUT_MS)
    // Reads only. A command is never sent again.
    for (;;) {
      await refresh()
      if (
        reached.includes(wire) &&
        // A stopped job keeps its name or none; another name is another job.
        (filename === preparedFile || (name === 'cancel' && !filename)) &&
        // A state already read before the frame proves no effect of that frame.
        (wire !== before.wire || filename !== before.filename)
      )
        break
      if (performance.now() >= deadline)
        throw new Error(`HALOT ${name} uncertain: state unconfirmed`)
      await delay(Math.min(input.pollMs ?? 250, 250), undefined, {
        signal: controller.signal,
      })
    }
    confirmed = name
    await refresh()
    return { acknowledged: true }
  }

  function prepareCancel(
    action: ExtendedControlAction,
    request: Parameters<NonNullable<PauseDriver['guardedExecute']>>[2],
  ) {
    // Capture caller-controlled references and qualification words before await.
    const binding = request.binding
    const signal = request.signal
    const model = local!.expect.model
    const qualified = (
      input.halotQualifiedWrites ?? HALOT_QUALIFIED_WRITES
    ).some((entry) => entry.model === model && entry.operation === 'cancel')
    const reached = Object.freeze(
      [
        ...((input.halotQualifiedWrites ?? HALOT_QUALIFIED_WRITES).find(
          (entry) => entry.model === model && entry.operation === 'cancel',
        )?.cancelReached ?? []),
      ].filter(
        (word) =>
          word !== 'PRINT_END' &&
          word !== 'PRINT_GENERAL' &&
          word !== 'PRINT_COMPLETE',
      ),
    )
    return retain(async () => {
      if (action !== 'cancel' || !qualified)
        throw new DriverRefusalError(
          'unsupported-action',
          'HALOT guarded action is not qualified',
          {
            userMessage: halotUnqualifiedMessage(model),
          },
        )
      if (!local!.simulated)
        throw new DriverRefusalError(
          'state',
          'HALOT printer identity cannot be verified',
        )
      if (
        attempted ||
        stopped ||
        !prepared ||
        binding !== input.binding ||
        signal.aborted ||
        readHalotPrinterBinding(input.binding) !== local
      )
        throw new DriverRefusalError('state', 'HALOT control unavailable')
      attempted = true
      await refresh()
      if (
        stopped ||
        signal.aborted ||
        !halotJobIdentity(preparedFile) ||
        filename !== preparedFile ||
        !OPERATIONS.cancel.from.includes(wire)
      )
        throw new DriverRefusalError('state', 'HALOT cancel does not apply')
      const finalSend = session!.prepareWrite('PRINT_STOP')
      let sent = false
      let beforeSend: PreSendObservation | undefined
      let acknowledgement: Promise<{ acknowledged: boolean }> | undefined
      return Object.freeze({
        send(): undefined {
          if (sent || stopped || signal.aborted) throw failure()
          sent = true
          sentMono = input.clock.monotonicNow()
          // The freshest read that precedes the frame; a later identical one is stale.
          beforeSend = { wire, filename }
          finalSend()
          return undefined
        },
        waitForAcknowledgement() {
          const before = beforeSend
          if (!sent || !before) return Promise.reject(failure())
          acknowledgement ??= retain(() =>
            acknowledge('cancel', reached, before),
          )
          return acknowledgement
        },
      })
    })
  }

  const driver = {
    execute: (action, _values, request) => retain(() => send(action, request)),
    pauseOnce: (request) =>
      retain(() => send(request.action ?? 'pause', request)),
    guardedExecute: (action, _values, request) =>
      prepareCancel(action, request),
    guardedPauseOnce: (request) =>
      prepareCancel(request.action ?? 'pause', request),
    async waitForPaused(request) {
      if (
        stopped ||
        request.binding !== input.binding ||
        request.signal.aborted ||
        !confirmed ||
        (request.action !== undefined && request.action !== confirmed) ||
        !latest ||
        (filename !== preparedFile && !(confirmed === 'cancel' && !filename)) ||
        latest.sequence <= request.after.sequence ||
        latest.connectionGeneration !== request.after.connectionGeneration ||
        latest.receivedMono <= request.after.sentMono ||
        latest.receivedMono < sentMono ||
        latest.printState !== controlTargetState(confirmed)
      )
        return null
      return latest
    },
  } satisfies PauseDriver
  return {
    driver,
    prepare() {
      if (preparationStarted || stopped) return Promise.reject(failure())
      preparationStarted = true
      return retain(async () => {
        if (stopped || prepared) throw failure()
        const origin = new URL(local.origin)
        try {
          session = await openHalotSession({
            host: origin.hostname,
            port: Number(origin.port || 80),
            password: readHalotPassword(local),
            timeoutMs: 2500,
            signal: controller.signal,
          })
        } catch (error) {
          if (error instanceof HalotCloseError) {
            transportClose = Promise.reject(error)
            void transportClose.catch(() => {})
          }
          throw error
        }
        if (stopped) {
          closeTransport()
          throw failure()
        }
        await refresh()
        preparedFile = filename
        prepared = true
        schedule()
      })
    },
    async close() {
      stop()
      while (children.size) await Promise.allSettled([...children])
      closeTransport()
      await transportClose
    },
  }
}

/** A filename is job evidence only; it never identifies the printer. */
export function halotJobIdentity(filename: string): boolean {
  const name = filename.trim()
  return (
    name === filename &&
    name.length > 0 &&
    !/^(?:unknown|untitled|default|file|filename|print|job|none|null)(?:\.[^.]+)?$/i.test(
      name,
    )
  )
}
