import {
  readKobraLinkPrinterBinding,
  readPrinterBinding,
  type PrinterBinding,
} from '../control/printer-binding.ts'
import type {
  PauseDriver,
  ControlObservation,
} from '../control/pause-dispatcher.ts'
import { DriverRefusalError } from '../control/driver-refusal.ts'
import {
  createKobraLinkClient,
  KobraLinkError,
  type KobraLinkOwnedFetch,
} from './client.ts'
import { readKobraLinkCredential } from './runtime.ts'
import {
  KOBRALINK_CONTROLS,
  KobraLinkExtendedCommand,
} from './extended-control.ts'

/** How long a sent lifecycle action waits for the bridge to report its target state. */
const CONFIRM_WAIT_MS = 4000
const CONFIRM_POLL_MS = 250
const LIBRARY_PREFIX = 'kobralink-library:'
const LIBRARY_ID = /^[A-Za-z0-9_-]{1,128}$/
type ControlAction = Parameters<NonNullable<PauseDriver['execute']>>[0]
type GuardedInput = Parameters<NonNullable<PauseDriver['guardedExecute']>>[2]
type LegacyInput = Parameters<PauseDriver['pauseOnce']>[0]

/** A locally provisioned, single-use attempt. Acceptance never proves physical completion. */
export function openFixedKobraLinkControl(input: {
  binding: PrinterBinding
  allowedOrigins: readonly string[]
  connectionGeneration: number
  clock: { monotonicNow(): number }
  publish(observation: ControlObservation | null): void
  signal: AbortSignal
  fetch?: KobraLinkOwnedFetch | undefined
}) {
  const { binding, connectionGeneration, clock, publish } = input
  const local = readKobraLinkPrinterBinding(binding)
  const mapping = readPrinterBinding(binding)
  if (!local || !mapping) throw new Error('KobraLink control unavailable')
  const credentialBinding = local
  const printer = { id: local.id, deviceId: local.deviceId }
  const { assignment_id: assignmentId, printer_key: printerKey } = mapping
  const controller = new AbortController()
  const signal = AbortSignal.any([input.signal, controller.signal])
  const children = new Set<Promise<void>>()
  let closing: Promise<void> | undefined
  let preparing = false
  let prepared = false
  let attempted = false
  let request: LegacyInput | undefined
  let authorized = false
  async function retain<T>(start: () => Promise<T>) {
    const finished = Promise.withResolvers<void>()
    children.add(finished.promise)
    try {
      return await start()
    } finally {
      children.delete(finished.promise)
      finished.resolve()
    }
  }
  function current() {
    if (signal.aborted || readKobraLinkPrinterBinding(binding) !== local)
      throw new Error('KobraLink control unavailable')
  }
  const client = createKobraLinkClient({
    origin: local.origin,
    allowedOrigins: input.allowedOrigins,
    signal,
    ...(input.fetch ? { fetch: input.fetch } : {}),
    beforeRequest(path, method) {
      current()
      if (method === 'POST' && !path.startsWith('/api/auth/')) {
        if (!request || request.signal.aborted)
          throw new Error('KobraLink control unavailable')
        if (!authorized) {
          if (!request.beforeSend()) throw new Error('KobraLink guard denied')
          authorized = true
        }
      }
    },
  })
  function begin(action: ControlAction, next: GuardedInput) {
    current()
    if (
      !prepared ||
      attempted ||
      next.binding !== binding ||
      next.signal.aborted
    )
      throw new Error('KobraLink control unavailable')
    attempted = true
    sent = action
  }
  async function sendLegacy(
    action: ControlAction,
    args: Record<string, unknown>,
    next: LegacyInput,
  ) {
    begin(action, next)
    request = next
    if (action === 'pause' || action === 'resume' || action === 'cancel')
      await client.controlPrinter(printer.id, action)
    else if (action === 'set_light') {
      const command = KobraLinkExtendedCommand.parse({ action, args })
      if (command.action !== 'set_light')
        throw new Error('KobraLink control unavailable')
      await client.controlBridgePrinter(printer.id, {
        action: 'light',
        args: command.args,
      })
    } else if (
      action === 'start_print' &&
      typeof args.file === 'string' &&
      args.file.startsWith(LIBRARY_PREFIX)
    ) {
      const id = args.file.slice(LIBRARY_PREFIX.length)
      if (!LIBRARY_ID.test(id)) throw new Error('Invalid library file')
      await client.startLibraryFile(printer, id)
    } else
      await client.controlExtendedPrinter(
        printer.id,
        KobraLinkExtendedCommand.parse({ action, args }),
      )
    return { acknowledged: true }
  }
  async function prepareGuarded(
    action: ControlAction,
    args: Record<string, unknown>,
    next: GuardedInput,
  ) {
    begin(action, next)
    if (!KOBRALINK_CONTROLS.includes(action))
      throw new DriverRefusalError(
        'unsupported-action',
        'KobraLink control unavailable',
      )
    const commandSignal = AbortSignal.any([signal, next.signal])
    type GuardedControl = Parameters<typeof client.prepareGuardedControl>[1]
    let command: GuardedControl
    if (action === 'pause' || action === 'resume' || action === 'cancel') {
      command = { kind: 'lifecycle', action }
    } else if (
      action === 'start_print' &&
      typeof args.file === 'string' &&
      args.file.startsWith(LIBRARY_PREFIX)
    ) {
      const fileId = args.file.slice(LIBRARY_PREFIX.length)
      if (!LIBRARY_ID.test(fileId))
        throw new DriverRefusalError('invalid-command', 'Invalid library file')
      command = { kind: 'library', fileId }
    } else {
      const parsed = KobraLinkExtendedCommand.safeParse({ action, args })
      if (!parsed.success)
        throw new DriverRefusalError(
          'invalid-command',
          'Invalid KobraLink control',
        )
      if (parsed.data.action === 'home' && parsed.data.args.axes.length === 2)
        throw new DriverRefusalError(
          'unsupported-action',
          'KobraLink home requires two writes',
        )
      command = { kind: 'extended', command: parsed.data }
    }
    try {
      const send = await client.prepareGuardedControl(
        printer,
        command,
        commandSignal,
      )
      current()
      commandSignal.throwIfAborted()
      return send
    } catch (error) {
      if (error instanceof KobraLinkError)
        throw new DriverRefusalError('state', 'KobraLink preflight refused', {
          cause: error,
        })
      throw error
    }
  }
  let sequence = 1
  let sent: ControlAction | undefined
  function observed(
    observation: Awaited<ReturnType<typeof client.getPrinterObservation>>,
    cancelled: boolean,
  ): ControlObservation {
    const now = clock.monotonicNow()
    return Object.freeze({
      assignmentId,
      printerKey,
      connectionGeneration,
      sequence: ++sequence,
      ready: true,
      printState:
        observation.printState === 'printing' ||
        observation.printState === 'paused'
          ? observation.printState
          : cancelled && observation.lastJob?.outcome === 'cancelled'
            ? 'cancelled'
            : observation.printState === 'standby' ||
                observation.printState === 'complete'
              ? 'idle'
              : observation.printState === 'error'
                ? 'error'
                : 'unknown',
      readyObservedMono: now,
      printStateObservedMono: now,
      receivedMono: now,
    })
  }
  const driver = {
    guardedExecute(action, args, next) {
      return retain(() => prepareGuarded(action, args, next))
    },
    guardedPauseOnce(next) {
      return retain(() =>
        prepareGuarded(next.action ?? 'pause', next.args ?? {}, next),
      )
    },
    execute(action, args, next) {
      return retain(() => sendLegacy(action, args, next))
    },
    pauseOnce(next) {
      return retain(() =>
        sendLegacy(next.action ?? 'pause', next.args ?? {}, next),
      )
    },
    /**
     * The bridge returns acceptance only, so the state is read back from it
     * after the send and never assumed. A lifecycle action waits, bounded,
     * for the bridge to report its target state; any other action is
     * answered by the first available read after the send. No read, or a
     * state that never arrives, stays unconfirmed.
     */
    waitForPaused(request) {
      return retain(async () => {
        const action = sent
        const pollSignal = AbortSignal.any([signal, request.signal])
        if (!action || request.binding !== binding || pollSignal.aborted)
          return null
        const target =
          action === 'pause'
            ? 'paused'
            : action === 'resume'
              ? 'printing'
              : action === 'cancel'
                ? 'cancelled'
                : undefined
        const deadline = clock.monotonicNow() + CONFIRM_WAIT_MS
        for (;;) {
          try {
            current()
            const observation = await client.getPrinterObservation(
              printer,
              pollSignal,
            )
            current()
            if (pollSignal.aborted) return null
            if (observation.availability === 'available') {
              const latest = observed(observation, action === 'cancel')
              if (!target || latest.printState === target) {
                current()
                if (pollSignal.aborted) return null
                await publish(latest)
                return pollSignal.aborted ? null : latest
              }
            }
          } catch {
            return null
          }
          if (clock.monotonicNow() >= deadline) return null
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer)
              pollSignal.removeEventListener('abort', done)
              resolve()
            }
            const timer = setTimeout(done, CONFIRM_POLL_MS)
            pollSignal.addEventListener('abort', done, { once: true })
          })
          if (pollSignal.aborted) return null
        }
      })
    },
  } satisfies PauseDriver
  function prepare() {
    return retain(async () => {
      current()
      if (preparing) throw new Error('KobraLink attempt already prepared')
      preparing = true
      const credential = readKobraLinkCredential(credentialBinding)
      await client.authenticate({
        ownership: 'fresh_owned',
        mode: 'signin',
        name: credential.name,
        email: credential.email,
        password: credential.password,
      })
      current()
      const observation = await client.getPrinterObservation(printer)
      current()
      if (observation.availability !== 'available')
        throw new Error('KobraLink control unavailable')
      const now = clock.monotonicNow()
      current()
      await publish({
        assignmentId,
        printerKey,
        connectionGeneration,
        sequence: 1,
        ready: true,
        printState:
          observation.printState === 'printing' ||
          observation.printState === 'paused'
            ? observation.printState
            : observation.printState === 'standby' ||
                observation.printState === 'complete'
              ? 'idle'
              : observation.printState === 'error'
                ? 'error'
                : 'unknown',
        readyObservedMono: now,
        printStateObservedMono: now,
        receivedMono: now,
      })
      current()
      prepared = true
    })
  }
  function closeAttempt() {
    if (closing) return closing
    const completion = Promise.withResolvers<void>()
    closing = completion.promise
    controller.abort()
    client.clearSession()
    const tasks = [
      client.drainRequests(),
      Promise.resolve().then(client.closeTransport),
      Promise.all(children).then(() => publish(null)),
    ]
    void Promise.allSettled(tasks).then((results) => {
      const failure = results.find((result) => result.status === 'rejected')
      if (failure) completion.reject(failure.reason)
      else completion.resolve()
    })
    return closing
  }
  return { driver, prepare, closeAttempt, close: closeAttempt }
}
