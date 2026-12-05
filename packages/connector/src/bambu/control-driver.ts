import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { parseBoundedJson } from '../../../farm-protocol/src/json.ts'
import {
  controlTargetState,
  type ExtendedControlAction,
} from '../../../farm-protocol/src/control-actions.ts'
import {
  readBambuPrinterBinding,
  readPrinterBinding,
  type PrinterBinding,
} from '../control/printer-binding.ts'
import type {
  ControlObservation,
  PauseDriver,
} from '../control/pause-dispatcher.ts'
import { readBambuCredentials } from './credentials.ts'
import { bambuChamberMaxC, buildBambuCommand } from './commands.ts'
import { bambuTrayAddress } from './ams.ts'
import { createBambuControlTransport } from './control-transport.ts'
import {
  BambuAuthorizationRequired,
  bambuAuthorizationRequired,
  classifyBambuReply,
  mergeBambuReply,
  sentBambuRequest,
  type BambuReply,
  type BambuSentRequest,
} from './control-authorization.ts'

const lifecycle = (action: ExtendedControlAction | undefined) =>
  action === undefined || ['pause', 'resume', 'cancel'].includes(action)
const Report = z.object({
  print: z.object({
    gcode_state: z.enum([
      'RUNNING',
      'PREPARE',
      'SLICING',
      'INIT',
      'PAUSE',
      'IDLE',
      'FINISH',
      'FAILED',
    ]),
  }),
})
export class BambuControlTimeout extends Error {
  readonly code = 'BAMBU_CONTROL_TIMEOUT'
  constructor() {
    super('Bambu control report timeout')
  }
}

/** One guarded request on one local connection. MQTT delivery alone never confirms a command. */
export function openFixedBambuControl(input: {
  binding: PrinterBinding
  connectionGeneration: number
  clock: { monotonicNow(): number }
  publish(observation: ControlObservation | null): void
  signal: AbortSignal
  timeoutMs?: number
}) {
  const local = readBambuPrinterBinding(input.binding)
  const mapping = readPrinterBinding(input.binding)
  if (!local?.control || !mapping || input.signal.aborted)
    throw new Error('Bambu control unavailable')
  const timeoutMs = input.timeoutMs ?? 5000
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000)
    throw new Error('Invalid Bambu control timeout')
  const chamberMaxC = bambuChamberMaxC(local.model)
  let targetTemperature: number | undefined
  let nozzleTemperature: number | undefined
  let gcodeState: string | undefined
  // Capabilities and loaded unit, from the live report only.
  let mqttBed = false
  let airduct = false
  let loadedAmsId: number | undefined
  let latest: ControlObservation | undefined
  let sequence = 0
  let attempted = false
  let prepared = false
  let stopped = false
  let action: ExtendedControlAction | undefined
  let sentSequence = 0
  let sentMono = 0
  let sent: BambuSentRequest | null = null
  let reply: BambuReply = 'none'
  let notify: (() => void) | undefined
  const children = new Set<Promise<unknown>>()
  let closing: Promise<void> | undefined
  const controller = new AbortController()
  const failure = () => new Error('Bambu control unavailable')
  function current() {
    if (
      stopped ||
      input.signal.aborted ||
      readBambuPrinterBinding(input.binding) !== local
    )
      throw failure()
  }
  function stop() {
    if (stopped) return
    stopped = true
    clearTimeout(lifetime)
    input.signal.removeEventListener('abort', stop)
    controller.abort()
    latest = undefined
    input.publish(null)
    notify?.()
  }
  const lifetime = setTimeout(stop, 30000)
  let transport: ReturnType<typeof createBambuControlTransport>
  try {
    transport = createBambuControlTransport({
      host: local.host,
      port: local.port,
      serial: local.serial,
      credentials: readBambuCredentials(local),
      ...(local.caFile ? { caPem: readFileSync(local.caFile, 'utf8') } : {}),
      ...(local.pinSha256 ? { pinSha256: local.pinSha256 } : {}),
      limits: {
        maxFrameBytes: 131072,
        connectTimeoutMs: timeoutMs,
        maxInflight: 16,
        reconnectDelayMs: 1000,
        maxReconnects: 0,
      },
      signal: controller.signal,
      onConnection(state) {
        if (state !== 'connected') stop()
      },
      onReport(payload) {
        if (stopped) return
        try {
          const report = parseBoundedJson(payload.toString('utf8'), {
            maxBytes: 131072,
            maxDepth: 16,
            maxValues: 8192,
            maxStringChars: 16384,
          })
          const temperature = (
            report as { print?: { nozzle_target_temper?: unknown } }
          ).print?.nozzle_target_temper
          const nozzle = (report as { print?: { nozzle_temper?: unknown } })
            .print?.nozzle_temper
          if (typeof nozzle === 'number' && Number.isFinite(nozzle))
            nozzleTemperature = nozzle
          const reportedState = (
            report as { print?: { gcode_state?: unknown } }
          ).print?.gcode_state
          if (typeof reportedState === 'string') gcodeState = reportedState
          const print = (
            report as {
              print?: {
                cfg?: unknown
                fun?: unknown
                aux?: unknown
                stat?: unknown
                device?: { airduct?: unknown }
                ams?: { tray_now?: unknown }
              }
            }
          ).print
          // BambuStudio reads `fun` and `device` only from reports of
          // firmware that sends all of cfg, fun, aux and stat.
          if (
            typeof print?.cfg === 'string' &&
            typeof print.fun === 'string' &&
            /^[0-9a-f]{1,16}$/i.test(print.fun) &&
            typeof print.aux === 'string' &&
            typeof print.stat === 'string'
          ) {
            mqttBed = ((BigInt(`0x${print.fun}`) >> 39n) & 1n) === 1n
            const duct = print.device?.airduct
            if (duct !== null && typeof duct === 'object') airduct = true
          }
          const trayNow = print?.ams?.tray_now
          if (typeof trayNow === 'string' && /^\d{1,3}$/.test(trayNow))
            loadedAmsId = bambuTrayAddress(Number(trayNow))?.amsId
          if (
            typeof temperature === 'number' &&
            Number.isFinite(temperature) &&
            temperature >= 0 &&
            temperature <= 300
          )
            targetTemperature = temperature
          if (sent) {
            reply = mergeBambuReply(reply, classifyBambuReply(report, sent))
            if (reply === 'authorization-required') notify?.()
          }
          const parsed = Report.safeParse(report)
          if (!parsed.success) return
          const now = input.clock.monotonicNow()
          const state = parsed.data.print.gcode_state
          latest = Object.freeze({
            assignmentId: mapping.assignment_id,
            printerKey: mapping.printer_key,
            connectionGeneration: input.connectionGeneration,
            sequence: ++sequence,
            ready: state !== 'FAILED',
            printState:
              state === 'RUNNING' || state === 'PREPARE'
                ? 'printing'
                : state === 'PAUSE'
                  ? 'paused'
                  : state === 'FAILED'
                    ? 'error'
                    : action === 'cancel' && attempted
                      ? 'cancelled'
                      : 'idle',
            readyObservedMono: now,
            printStateObservedMono: now,
            receivedMono: now,
          })
          input.publish(latest)
          notify?.()
        } catch {
          stop()
        }
      },
    })
  } catch {
    stop()
    throw failure()
  }
  input.signal.addEventListener('abort', stop, { once: true })
  if (input.signal.aborted) stop()
  function wait(predicate: () => boolean): Promise<void> {
    const child = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        notify = undefined
        reject(
          bambuAuthorizationRequired({
            reply,
            lifecycle: lifecycle(action),
            timedOut: true,
            targetReached: predicate(),
          })
            ? new BambuAuthorizationRequired()
            : new BambuControlTimeout(),
        )
      }, timeoutMs)
      const check = () => {
        const refused = !stopped && reply === 'authorization-required'
        if (!stopped && !refused && !predicate()) return
        clearTimeout(timer)
        notify = undefined
        if (stopped) reject(failure())
        else if (refused) reject(new BambuAuthorizationRequired())
        else resolve()
      }
      notify = check
      check()
    })
    children.add(child)
    void child.then(
      () => children.delete(child),
      () => children.delete(child),
    )
    return child
  }
  /**
   * The single request of this attempt. Lifecycle actions are confirmed by their
   * target print state; an extended action has no print-state target, so it is
   * acknowledged by the first report received after the send. That proves the
   * printer kept serving this connection, not that the setting took effect.
   */
  function preflight(
    next: ExtendedControlAction,
    args: Record<string, unknown>,
    request: { binding: PrinterBinding; signal: AbortSignal },
  ) {
    current()
    if (
      !prepared ||
      attempted ||
      request.binding !== input.binding ||
      request.signal.aborted
    )
      throw failure()
    attempted = true
    let payload: unknown
    try {
      payload = buildBambuCommand(next, {
        ...args,
        ...(['load_filament', 'unload_filament'].includes(next)
          ? { target_c: targetTemperature }
          : {}),
        ...(next === 'unload_filament' && loadedAmsId !== undefined
          ? { ams_id: loadedAmsId }
          : {}),
        ...(next === 'set_temperature'
          ? {
              mqtt_bed: mqttBed,
              chamber_max_c: chamberMaxC,
            }
          : {}),
        ...(next === 'set_fan' ? { airduct } : {}),
        ...(next === 'extrude' ? { nozzle_c: nozzleTemperature } : {}),
        ...((next as string) === 'gcode' ? { print_state: gcodeState } : {}),
        sequence_id: String(input.connectionGeneration),
      })
    } catch {
      throw failure()
    }
    const preparedSend = transport.preparePublish(payload)
    const capturedSent = sentBambuRequest(payload)
    const capturedMono = input.clock.monotonicNow()
    const acknowledgement = async () => {
      await preparedSend.completion
      await wait(
        () =>
          !!latest &&
          latest.sequence > sentSequence &&
          (!lifecycle(next) || latest.printState === controlTargetState(next)),
      )
      return { acknowledged: true }
    }
    let resolveCompletion!: (result: { acknowledged: boolean }) => void
    let rejectCompletion!: (error: unknown) => void
    const completion = new Promise<{ acknowledged: boolean }>(
      (resolve, reject) => {
        resolveCompletion = resolve
        rejectCompletion = reject
      },
    )
    children.add(completion)
    void acknowledgement().then(resolveCompletion, rejectCompletion)
    void completion.then(
      () => children.delete(completion),
      () => children.delete(completion),
    )
    let used = false
    return Object.freeze({
      send(): undefined | 'not-sent' {
        if (used) throw failure()
        used = true
        if (preparedSend.cancelled) return 'not-sent'
        action = next
        sent = capturedSent
        reply = 'none'
        sentSequence = sequence
        sentMono = capturedMono
        return preparedSend.send()
      },
      waitForAcknowledgement: () => completion,
    })
  }
  async function send(
    next: ExtendedControlAction,
    args: Record<string, unknown>,
    request: Parameters<PauseDriver['pauseOnce']>[0],
  ) {
    const preparedSend = preflight(next, args, request)
    current()
    if (request.signal.aborted || !request.beforeSend()) throw failure()
    if (preparedSend.send() === 'not-sent') throw failure()
    return preparedSend.waitForAcknowledgement()
  }
  const driver: PauseDriver = {
    async guardedExecute(next, args, request) {
      return preflight(next, args, request)
    },
    async guardedPauseOnce(request) {
      return preflight(request.action ?? 'pause', request.args ?? {}, request)
    },
    execute: (next, args, request) => send(next, args, request),
    pauseOnce: (request) => send(request.action ?? 'pause', {}, request),
    async waitForPaused(request) {
      current()
      if (
        request.binding !== input.binding ||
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
  }
  return {
    driver,
    async prepare() {
      current()
      if (prepared) throw failure()
      await wait(() => !!latest)
      current()
      prepared = true
    },
    close() {
      if (closing) return closing
      stop()
      const retained = [...children]
      closing = (async () => {
        // Cancellation rejects acknowledgement waits; transport failure still fails close.
        const closed = transport.close()
        await Promise.all([closed, Promise.allSettled(retained)])
      })()
      void closing.catch(() => {})
      return closing
    },
  }
}
