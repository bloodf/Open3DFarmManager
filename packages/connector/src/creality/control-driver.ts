import type { EventEmitter } from 'node:events'
import WebSocket from 'ws'
import { resolveCrealityEndpoint } from '../discovery/creality.ts'
import { decodeCrealityStatus } from './index.ts'
import {
  controlTargetState,
  type ExtendedControlAction,
} from '../../../farm-protocol/src/control-actions.ts'
import {
  readCrealityPrinterBinding,
  readPrinterBinding,
  type PrinterBinding,
} from '../control/printer-binding.ts'
import type {
  ControlObservation,
  PauseDriver,
} from '../control/pause-dispatcher.ts'
import {
  buildCrealityCommand,
  buildCrealitySpeedFrames,
  CREALITY_ACTIONS,
  CREALITY_SPEED_PERCENT,
  CrealityRefused,
  type CrealitySpeedLevel,
} from './commands.ts'
import {
  buildCrealityFilamentCommand,
  checkCrealityFeed,
  CREALITY_BOXES_REQUEST,
  CREALITY_FEED_DONE,
  CREALITY_RETRACT_DONE,
  readCrealityCfsSlots,
} from './filament.ts'
const lifecycle = (action: ExtendedControlAction | undefined) =>
  action === undefined || ['pause', 'resume', 'cancel'].includes(action)
const feeding = (action: ExtendedControlAction | undefined) =>
  action === 'load_filament' || action === 'unload_filament'
/** Actions whose printer reports say whether they took effect. */
const confirmable = (action: ExtendedControlAction) =>
  action === 'set_speed' || feeding(action)
/** Status fields kept across partial frames to guard and confirm commands. */
const TRACKED = [
  'model',
  'speedMode',
  'curFeedratePct',
  'sleepMode',
  'feedState',
  'boxsInfo',
] as const
type Tracked = (typeof TRACKED)[number]
type CrealitySocket = Pick<WebSocket, 'readyState' | 'terminate'> &
  Pick<EventEmitter, 'on' | 'off' | 'once'> & {
    send(bytes: string, callback: (error?: Error) => void): void
  }
export class CrealityControlTimeout extends Error {
  readonly code = 'CREALITY_CONTROL_TIMEOUT'
  constructor() {
    super('Creality control report timeout')
  }
}

/** One guarded request on one local connection. A WebSocket write alone never confirms a command. */
export function openFixedCrealityControl(input: {
  binding: PrinterBinding
  connectionGeneration: number
  clock: { monotonicNow(): number }
  publish(observation: ControlObservation | null): void
  signal: AbortSignal
  timeoutMs?: number
  resolveEndpoint?: typeof resolveCrealityEndpoint
  connectCreality?: (
    url: string,
    options: WebSocket.ClientOptions,
  ) => CrealitySocket
}) {
  const { binding, connectionGeneration, clock, publish, signal } = input
  const resolveEndpoint = input.resolveEndpoint ?? resolveCrealityEndpoint
  const dial =
    input.connectCreality ?? ((url, options) => new WebSocket(url, options))
  const local = readCrealityPrinterBinding(binding)
  const mapping = readPrinterBinding(binding)
  if (!local || !mapping || signal.aborted)
    throw new Error('Creality control unavailable')
  const timeoutMs = input.timeoutMs ?? 5000
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000)
    throw new Error('Invalid Creality control timeout')
  let latest: ControlObservation | undefined
  let sequence = 0
  let attempted = false
  let preparing = false
  let prepared = false
  let stopped = false
  let action: ExtendedControlAction | undefined
  let actionArgs: Record<string, unknown> = {}
  let sentSequence = 0
  let sentMono = 0
  let sent = false
  let reportsSpeedMode = false
  const known: Partial<Record<Tracked, { value: unknown; frame: number }>> = {}
  let frames = 0
  let sentFrame = 0
  let state: { value: ControlObservation['printState']; mono: number }
  let confirmedMono: number | undefined
  let notify: (() => void) | undefined
  const pending = new Set<Promise<unknown>>()
  let closing: Promise<void> | undefined
  let socket: CrealitySocket | undefined
  let failureReason = 'Creality control unavailable'
  const failure = () => new Error(failureReason)
  function current() {
    if (
      stopped ||
      signal.aborted ||
      readCrealityPrinterBinding(binding) !== local
    )
      throw failure()
  }
  function track<T>(child: Promise<T>): Promise<T> {
    pending.add(child)
    const settled = () => pending.delete(child)
    void child.then(settled, settled)
    return child
  }
  function run<T>(start: () => Promise<T>): Promise<T> {
    const child = Promise.withResolvers<T>()
    track(child.promise)
    child.resolve(start())
    return child.promise
  }
  function readySocket(requestSignal: AbortSignal): CrealitySocket {
    current()
    if (requestSignal.aborted || socket?.readyState !== WebSocket.OPEN)
      throw failure()
    return socket
  }
  function writeFrame(peer: CrealitySocket, bytes: string): Promise<void> {
    const callback = Promise.withResolvers<void>()
    track(callback.promise)
    try {
      peer.send(bytes, (error) => {
        if (error) callback.reject(error)
        else callback.resolve()
      })
    } catch (error) {
      callback.reject(error)
      throw error
    }
    return callback.promise
  }
  async function closeSocket() {
    const peer = socket
    if (!peer) return
    peer.off('message', onMessage)
    await new Promise<void>((resolve) => {
      const closed = () => {
        peer.off('close', stop)
        peer.off('error', stop)
        resolve()
      }
      if (peer.readyState === WebSocket.CLOSED) closed()
      else {
        peer.once('close', closed)
        try {
          peer.terminate()
        } catch (error) {
          peer.off('close', closed)
          peer.off('close', stop)
          peer.off('error', stop)
          throw error
        }
      }
    })
  }
  function close(): Promise<void> {
    if (closing) return closing
    const done = Promise.withResolvers<void>()
    closing = done.promise
    stopped = true
    clearTimeout(lifetime)
    signal.removeEventListener('abort', stop)
    latest = undefined
    notify?.()
    const shutdown = Promise.resolve().then(closeSocket)
    const closedStatus = Promise.withResolvers<void>()
    done.resolve(
      Promise.allSettled([shutdown, closedStatus.promise, ...pending]).then(
        ([transport, status]) => {
          if (transport.status === 'rejected') throw transport.reason
          if (status.status === 'rejected') throw status.reason
        },
      ),
    )
    try {
      publish(null)
      closedStatus.resolve()
    } catch (error) {
      closedStatus.reject(error)
    }
    return closing
  }
  function stop() {
    // Event handlers cannot return a rejection. close() retains it for the owner.
    void close().catch(() => {})
  }
  const lifetime = setTimeout(stop, 30000)
  async function connect() {
    try {
      const endpoint = await resolveEndpoint(local!)
      if (stopped) return
      const host = local!.host.includes(':') ? `[${local!.host}]` : local!.host
      socket = dial(
        `${endpoint.secure ? 'wss' : 'ws'}://${host}:${endpoint.port}`,
        {
          ...(endpoint.ca ? { ca: endpoint.ca } : {}),
          maxPayload: 65536,
          handshakeTimeout: timeoutMs,
          perMessageDeflate: false,
        },
      )
      socket.on('error', stop)
      socket.on('close', stop)
      socket.on('message', onMessage)
    } catch (error) {
      failureReason = error instanceof Error ? error.message : String(error)
      stop()
    }
  }
  /** Whether reports received after the send show the requested effect. */
  function confirmed(): boolean {
    const fresh = (field: Tracked, value: unknown) =>
      known[field]?.value === value && known[field]!.frame > sentFrame
    if (action === 'load_filament')
      return fresh('feedState', CREALITY_FEED_DONE)
    if (action === 'unload_filament')
      return fresh('feedState', CREALITY_RETRACT_DONE)
    if (action !== 'set_speed') return false
    const level = actionArgs.level as CrealitySpeedLevel
    if (reportsSpeedMode && level === 'silent') return fresh('speedMode', 1)
    return (
      fresh('curFeedratePct', CREALITY_SPEED_PERCENT[level]) &&
      (!reportsSpeedMode || known.speedMode?.value === 0)
    )
  }
  function effect(): ControlObservation['effect'] {
    if (!sent || !action || !confirmable(action)) return undefined
    if (confirmedMono === undefined) {
      if (!confirmed()) return undefined
      confirmedMono = clock.monotonicNow()
    }
    return action === 'set_speed'
      ? {
          kind: 'speed',
          level: actionArgs.level as CrealitySpeedLevel,
          observedMono: confirmedMono,
        }
      : {
          kind: 'filament',
          tray: action === 'load_filament' ? (actionArgs.tray as number) : null,
          observedMono: confirmedMono,
        }
  }
  function onMessage(data: WebSocket.RawData, binary: boolean) {
    if (stopped || binary) return
    const text = data.toString()
    let raw: Record<string, unknown>
    try {
      raw = JSON.parse(text)
    } catch {
      return
    }
    if (!raw || typeof raw !== 'object') return
    frames++
    for (const field of TRACKED)
      if (Object.hasOwn(raw, field))
        known[field] = { value: raw[field], frame: frames }
    const report = decodeCrealityStatus(text)
    if (report?.state)
      state = { value: report.state, mono: clock.monotonicNow() }
    const done = effect()
    // A frame without a state publishes only to deliver a confirmation.
    if (!state || (!report?.state && !done)) return notify?.()
    const now = clock.monotonicNow()
    if (stopped) return
    latest = Object.freeze({
      assignmentId: mapping!.assignment_id,
      printerKey: mapping!.printer_key,
      connectionGeneration,
      sequence: ++sequence,
      ready: state.value !== 'error',
      printState:
        action === 'cancel' && attempted && state.value === 'idle'
          ? 'cancelled'
          : state.value,
      readyObservedMono: state.mono,
      printStateObservedMono: state.mono,
      receivedMono: now,
      ...(done ? { effect: done } : {}),
    })
    publish(latest)
    notify?.()
  }
  /** Guards `next` against the reports and builds the frames of one command. */
  async function plan(
    next: ExtendedControlAction,
    args: Record<string, unknown>,
    requestSignal: AbortSignal,
  ) {
    if (next === 'set_speed') {
      reportsSpeedMode = known.speedMode !== undefined
      // Maker UI: Sleep Mode blocks speed changes; F022 allows them only
      // while printing.
      if (known.sleepMode?.value === 1)
        throw new CrealityRefused('state', 'Creality Sleep Mode is on')
      if (known.model?.value === 'F022' && latest?.printState !== 'printing')
        throw new CrealityRefused(
          'state',
          'This model changes speed only while printing',
        )
      return buildCrealitySpeedFrames(args, reportsSpeedMode)
    }
    if (feeding(next)) {
      if (local!.cfsFeed !== true)
        throw new CrealityRefused(
          'unsupported-action',
          'Creality CFS feed is not enabled for this printer',
        )
      checkCrealityFeed({
        action: next,
        args,
        model: known.model?.value,
        feedState: known.feedState?.value,
      })
      // A read, not the command: slot reports are only sent when asked.
      const before = frames
      const read = writeFrame(
        readySocket(requestSignal),
        JSON.stringify(CREALITY_BOXES_REQUEST),
      )
      try {
        await Promise.all([
          read,
          wait(() => (known.boxsInfo?.frame ?? 0) > before, requestSignal),
        ])
      } catch (error) {
        if (!(error instanceof CrealityControlTimeout)) throw error
        throw new CrealityRefused('state', 'Creality CFS did not report slots')
      }
      current()
      // The feeder may have started while the slots were being read.
      checkCrealityFeed({
        action: next,
        args,
        model: known.model?.value,
        feedState: known.feedState?.value,
      })
      return [
        buildCrealityFilamentCommand(
          next,
          args,
          readCrealityCfsSlots(known.boxsInfo?.value),
        ),
      ]
    }
    try {
      return [buildCrealityCommand(next, args)]
    } catch (error) {
      if (error instanceof CrealityRefused) throw error
      throw new CrealityRefused(
        'invalid-command',
        error instanceof Error ? error.message : 'Invalid Creality command',
      )
    }
  }
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) stop()
  else void run(connect)
  function wait(predicate: () => boolean, requestSignal: AbortSignal) {
    const child = Promise.withResolvers<void>()
    track(child.promise)
    const timer = setTimeout(
      () => finish(new CrealityControlTimeout()),
      timeoutMs,
    )
    const check = () => {
      if (stopped || requestSignal.aborted) finish(failure())
      else if (predicate()) finish()
    }
    function finish(error?: Error) {
      clearTimeout(timer)
      requestSignal.removeEventListener('abort', check)
      if (notify === check) notify = undefined
      if (error) child.reject(error)
      else child.resolve()
    }
    notify = check
    requestSignal.addEventListener('abort', check, { once: true })
    check()
    return child.promise
  }
  function begin(requestBinding: PrinterBinding, requestSignal: AbortSignal) {
    current()
    if (
      !prepared ||
      attempted ||
      requestBinding !== binding ||
      requestSignal.aborted
    )
      throw failure()
    attempted = true
  }
  function capture(
    next: ExtendedControlAction,
    args: Record<string, unknown>,
    mono: number,
  ) {
    action = next
    actionArgs = args
    sentSequence = sequence
    sentFrame = frames
    sentMono = mono
  }
  /**
   * The single command of this attempt. Lifecycle actions are confirmed by their
   * target print state; speed and CFS feed by their own reports (a feed usually
   * outlasts this wait, which leaves the result unknown). Any other action is
   * acknowledged by the first report received after the send. That proves the
   * printer kept serving this connection, not that the setting took effect.
   */
  async function acknowledge(
    next: ExtendedControlAction,
    requestSignal: AbortSignal,
    writes: readonly Promise<void>[],
  ) {
    await Promise.all([
      ...writes,
      wait(
        () =>
          !!latest &&
          latest.sequence > sentSequence &&
          (!confirmable(next) || !!latest.effect) &&
          (!lifecycle(next) || latest.printState === controlTargetState(next)),
        requestSignal,
      ),
    ])
    return { acknowledged: true }
  }
  function sendLegacy(
    next: ExtendedControlAction,
    callerArgs: Record<string, unknown>,
    request: Parameters<PauseDriver['pauseOnce']>[0],
  ) {
    return run(async () => {
      const { binding: requestBinding, signal: requestSignal } = request
      begin(requestBinding, requestSignal)
      const args = { ...callerArgs }
      const payloads = await plan(next, args, requestSignal)
      current()
      if (requestSignal.aborted) throw failure()
      capture(next, args, clock.monotonicNow())
      const peer = readySocket(requestSignal)
      if (!request.beforeSend() || stopped || requestSignal.aborted)
        throw failure()
      sent = true
      const writes = payloads.map((payload) =>
        writeFrame(peer, JSON.stringify(payload)),
      )
      return acknowledge(next, requestSignal, writes)
    })
  }
  const guardedExecute = (
    next: Parameters<NonNullable<PauseDriver['guardedExecute']>>[0],
    callerArgs: Parameters<NonNullable<PauseDriver['guardedExecute']>>[1],
    {
      binding: requestBinding,
      signal: requestSignal,
    }: Parameters<NonNullable<PauseDriver['guardedExecute']>>[2],
  ) =>
    run(async () => {
      if (!CREALITY_ACTIONS.some((action) => action === next) && !feeding(next))
        throw new CrealityRefused(
          'unsupported-action',
          'Creality control action unavailable',
        )
      begin(requestBinding, requestSignal)
      const args = { ...callerArgs }
      const payloads = await plan(next, args, requestSignal)
      const bytes = payloads.map((payload) => JSON.stringify(payload))
      // The owner samples the final cursor. Keep injected clock calls outside handoff.
      const preflightMono = clock.monotonicNow()
      const peer = readySocket(requestSignal)
      const writes: Promise<void>[] = []
      let acknowledgement: ReturnType<typeof acknowledge> | undefined
      return Object.freeze({
        send(): undefined {
          if (sent || readySocket(requestSignal) !== peer) throw failure()
          capture(next, args, preflightMono)
          sent = true
          for (const frame of bytes) writes.push(writeFrame(peer, frame))
          return undefined
        },
        async waitForAcknowledgement() {
          current()
          if (!sent || requestSignal.aborted) throw failure()
          return (acknowledgement ??= run(() =>
            acknowledge(next, requestSignal, writes),
          ))
        },
      })
    })
  const driver = {
    guardedExecute,
    guardedPauseOnce: (request) =>
      guardedExecute(request.action ?? 'pause', request.args ?? {}, request),
    execute: (next, args, request) => sendLegacy(next, args, request),
    pauseOnce: (request) => sendLegacy(request.action ?? 'pause', {}, request),
    async waitForPaused(request) {
      current()
      if (
        request.binding !== binding ||
        request.signal.aborted ||
        (request.action !== undefined && request.action !== action) ||
        !latest ||
        latest.sequence <= request.after.sequence ||
        latest.connectionGeneration !== request.after.connectionGeneration ||
        (lifecycle(action) &&
          latest.printState !== controlTargetState(action ?? 'pause')) ||
        latest.receivedMono <= request.after.sentMono ||
        latest.receivedMono < sentMono
      )
        return null
      return latest
    },
  } satisfies PauseDriver
  return {
    driver,
    prepare: () =>
      run(async () => {
        current()
        if (prepared || preparing) throw failure()
        preparing = true
        try {
          await wait(() => !!latest, signal)
          current()
          prepared = true
        } finally {
          preparing = false
        }
      }),
    close,
  }
}
