// Control for the models of `models.ts`, reachable only through a qualified
// model and firmware pair. Their `info/report` says `free`/`busy` with the job
// in `project` and the targets in `temp`, and nothing pushes a job's phase, so
// this asks with `info/query` (a read) until the printer shows the result.
// Sources: docs/fullfarmmanager/evidence/anycubic-fdm-models.md (H1, K1).
// No command is ever sent twice.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import {
  controlTargetState,
  type ExtendedControlAction,
} from '../../../farm-protocol/src/control-actions.ts'
import { parseBoundedJson } from '../../../farm-protocol/src/json.ts'
import { readKobraClientCertMaterial } from '../config/kobra-x-cert.ts'
import { readPrivateJsonFile } from '../config/local.ts'
import { DriverRefusalError } from '../control/driver-refusal.ts'
import type {
  ControlObservation,
  PauseDriver,
} from '../control/pause-dispatcher.ts'
import {
  readAnycubicPrinterBinding,
  readPrinterBinding,
  type PrinterBinding,
} from '../control/printer-binding.ts'
import { isAnycubicFaultCode } from './alerts.ts'
import {
  buildAnycubicControlCommand,
  anycubicControls,
} from './control-support.ts'
import { createAnycubicControlTransport } from './control-transport.ts'
import {
  ANYCUBIC_QUALIFIED_WRITES,
  anycubicUnqualifiedMessage,
  type AnycubicQualification,
} from './models.ts'
import { decodeAnycubicReport } from './report.ts'

const POLL_MS = 500
const LIMIT = 131072

const number = z.number().finite().optional().catch(undefined)
const Info = z.object({
  type: z.literal('info'),
  data: z.object({
    version: z.string().min(1).max(64),
    fan_speed_pct: number,
    temp: z
      .object({ target_nozzle_temp: number, target_hotbed_temp: number })
      .optional()
      .catch(undefined),
  }),
})
const Lamp = z.object({ type: z.number(), status: z.number() })
const Light = z.object({
  type: z.literal('light'),
  state: z.string().optional(),
  data: z.union([z.object({ lights: z.array(z.unknown()) }), Lamp]),
})
const CHAMBER_LIGHT = 2

function query(type: 'info' | 'light') {
  return {
    type,
    action: 'query',
    timestamp: Date.now(),
    msgid: randomUUID(),
    data: null,
  }
}

function localBinding(binding: PrinterBinding) {
  const local = readAnycubicPrinterBinding(binding)
  if (!local) throw new Error('Anycubic control unavailable')
  return local
}

/** One short-lived authenticated connection that reads one printer. */
function openReader(input: {
  binding: PrinterBinding
  signal: AbortSignal
  onClosed(): void
  onConnected(): void
  onReport(kind: 'info' | 'light', payload: Buffer, value: unknown): void
}) {
  const local = localBinding(input.binding)
  const clientCert = local.clientCertFile
    ? readKobraClientCertMaterial(local.clientCertFile)
    : undefined
  if (clientCert && !clientCert.ok)
    throw new Error('Anycubic control unavailable')
  const serial = `${local.modelId}/${local.deviceId}`
  const prefix = `anycubic/anycubicCloud/v1/printer/public/${serial}/`
  return createAnycubicControlTransport({
    host: local.host,
    port: local.port,
    serial,
    credentials: {
      username: local.username,
      password: z
        .string()
        .min(1)
        .max(2048)
        .parse(readPrivateJsonFile(local.passwordFile, { maxBytes: 4096 })),
    },
    ...(local.caFile ? { caPem: readFileSync(local.caFile, 'utf8') } : {}),
    ...(local.pinSha256 ? { pinSha256: local.pinSha256 } : {}),
    ...(clientCert?.ok
      ? {
          certPem: clientCert.cert.certificatePem,
          keyPem: clientCert.cert.keyPem,
        }
      : {}),
    limits: {
      maxFrameBytes: LIMIT,
      connectTimeoutMs: 5000,
      maxInflight: 16,
      reconnectDelayMs: 1000,
      maxReconnects: 0,
    },
    signal: input.signal,
    onConnection(state) {
      if (state === 'connected') input.onConnected()
      else input.onClosed()
    },
    onReport(payload, topic) {
      const kind =
        topic === `${prefix}info/report`
          ? 'info'
          : topic === `${prefix}light/report`
            ? 'light'
            : undefined
      if (!kind) return
      try {
        input.onReport(
          kind,
          payload,
          parseBoundedJson(payload.toString('utf8'), {
            maxBytes: LIMIT,
            maxDepth: 16,
            maxValues: 8192,
            maxStringChars: 16384,
          }),
        )
      } catch {
        // A malformed report is no evidence.
      }
    },
  })
}

/** The firmware the bound printer reports now. Publishes only `info/query`. */
export async function readAnycubicFirmware(
  binding: PrinterBinding,
  signal?: AbortSignal,
): Promise<string> {
  const controller = new AbortController()
  const done = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(5000),
    ...(signal ? [signal] : []),
  ])
  const found = Promise.withResolvers<string>()
  const abort = () => found.reject(new Error('Anycubic control unavailable'))
  done.addEventListener('abort', abort, { once: true })
  const transport = openReader({
    binding,
    signal: done,
    onClosed: abort,
    onConnected() {
      void transport.publishWeb(query('info'), () => !done.aborted).catch(abort)
    },
    onReport(kind, _payload, value) {
      const info = kind === 'info' ? Info.safeParse(value) : undefined
      if (info?.success) found.resolve(info.data.data.version)
    },
  })
  try {
    if (done.aborted) abort()
    return await found.promise
  } finally {
    done.removeEventListener('abort', abort)
    controller.abort()
    await transport.close()
  }
}

function reportFilename(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return
  const data = (value as { data?: unknown }).data
  if (!data || typeof data !== 'object') return
  const row = data as { filename?: unknown; project?: unknown }
  const project = row.project as { filename?: unknown } | null | undefined
  const filename = row.filename ?? project?.filename
  return typeof filename === 'string' &&
    filename.length > 0 &&
    filename.length <= 1024
    ? filename
    : undefined
}

/**
 * An `info/report` whose job says it was cancelled or stopped without a fault
 * code (`stoped` with one is a job the printer ended itself, see `alerts.ts`).
 * A filename carried by both reports must identify the job we sent the stop for.
 */
function reportsCancelledJob(value: unknown, sentFilename?: string): boolean {
  if (!value || typeof value !== 'object') return false
  const envelope = value as { state?: unknown; code?: unknown; data?: unknown }
  const data = envelope.data as { project?: unknown } | null | undefined
  const project =
    data?.project && typeof data.project === 'object'
      ? (data.project as { state?: unknown; code?: unknown })
      : undefined
  const state = project?.state
  if (
    envelope.state === 'failed' ||
    isAnycubicFaultCode(envelope.code) ||
    isAnycubicFaultCode(project?.code)
  )
    return false
  const filename = reportFilename(value)
  if (
    sentFilename !== undefined &&
    filename !== undefined &&
    filename !== sentFilename
  )
    return false
  return (
    state === 'canceled' ||
    state === 'cancelled' ||
    state === 'stoped' ||
    state === 'stopped'
  )
}

export function openQualifiedAnycubicControl(input: {
  binding: PrinterBinding
  connectionGeneration: number
  clock: { monotonicNow(): number }
  publish(observation: ControlObservation | null): void
  signal: AbortSignal
  timeoutMs?: number
  /** Replaces the shipped list, which is empty. Tests only. */
  anycubicQualifiedWrites?: readonly AnycubicQualification[] | undefined
}) {
  const local = localBinding(input.binding)
  const mapping = readPrinterBinding(input.binding)
  const qualified = input.anycubicQualifiedWrites ?? ANYCUBIC_QUALIFIED_WRITES
  const firmwares = qualified
    .filter((pair) => pair.modelId === local.modelId)
    .map((pair) => pair.firmwareVersion)
  if (
    !mapping ||
    input.signal.aborted ||
    !firmwares.some(
      (firmware) =>
        anycubicControls(local.modelId, firmware, qualified).length > 0,
    )
  )
    throw new DriverRefusalError(
      'unsupported-action',
      'Anycubic control unavailable',
      { userMessage: anycubicUnqualifiedMessage(local.modelId) },
    )
  const timeoutMs = input.timeoutMs ?? 5000
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000)
    throw new Error('Invalid Anycubic control timeout')
  let latest: ControlObservation | undefined
  let firmware: string | undefined
  let sequence = 0
  let attempted = false
  /** One guarded preflight at most, whether or not it reaches a send. */
  let claimed = false
  let prepared = false
  let stopped = false
  let action: ExtendedControlAction | undefined
  let actionArgs: Record<string, unknown> = {}
  let sentSequence = 0
  let sentMono = 0
  let latestFilename: string | undefined
  let sentFilename: string | undefined
  let lamp: { on: boolean; observedMono: number } | undefined
  let notify: (() => void) | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  let stopFailure: { error: unknown } | undefined
  let closing: Promise<void> | undefined
  const pending = new Set<Promise<unknown>>()
  const controller = new AbortController()
  const failure = () => new Error('Anycubic control unavailable')
  /**
   * Every asynchronous child of this attempt is registered here synchronously,
   * so `close()` can prove nothing is still able to settle or write later.
   */
  function retain<T>(work: Promise<T>): Promise<T> {
    pending.add(work)
    const release = () => pending.delete(work)
    void work.then(release, release)
    return work
  }
  function stop() {
    if (stopped) return
    stopped = true
    clearInterval(poll)
    clearTimeout(lifetime)
    input.signal.removeEventListener('abort', stop)
    controller.abort()
    latest = undefined
    try {
      input.publish(null)
    } catch (error) {
      stopFailure = { error }
    } finally {
      notify?.()
    }
  }
  function current() {
    if (
      stopped ||
      input.signal.aborted ||
      readAnycubicPrinterBinding(input.binding) !== local
    )
      throw failure()
  }
  const lifetime = setTimeout(stop, 30000)

  /** The printer's own value for the one requested setting, if it matches. */
  function reportedEffect(
    data: z.infer<typeof Info>['data'],
    observedMono: number,
  ): ControlObservation['effect'] {
    if (!attempted) return
    if (action === 'set_temperature') {
      const heater = actionArgs.heater
      if (heater !== 'extruder' && heater !== 'bed') return
      const target =
        heater === 'extruder'
          ? data.temp?.target_nozzle_temp
          : data.temp?.target_hotbed_temp
      return target === actionArgs.target_c
        ? { kind: 'temperature', heater, target_c: target!, observedMono }
        : undefined
    }
    if (action === 'set_fan')
      return data.fan_speed_pct === actionArgs.percent
        ? {
            kind: 'fan',
            fan: 'part',
            percent: data.fan_speed_pct!,
            observedMono,
          }
        : undefined
    if (action === 'set_light')
      return lamp && lamp.on === actionArgs.on && lamp.observedMono > sentMono
        ? { kind: 'light', on: lamp.on, observedMono: lamp.observedMono }
        : undefined
    return
  }

  function ask(type: 'info' | 'light') {
    void retain(
      transport.publishWeb(query(type), () => !stopped).catch(() => stop()),
    )
  }

  const transport = openReader({
    binding: input.binding,
    signal: controller.signal,
    onClosed: stop,
    onConnected() {
      ask('info')
      poll = setInterval(() => {
        if (attempted && action === 'set_light') ask('light')
        ask('info')
      }, POLL_MS)
    },
    onReport(kind, payload, value) {
      if (stopped) return
      const now = input.clock.monotonicNow()
      if (kind === 'light') {
        const report = Light.safeParse(value)
        if (!report.success || report.data.state === 'failed') return
        const found =
          'lights' in report.data.data
            ? report.data.data.lights
                .map((entry) => Lamp.safeParse(entry))
                .find((entry) => entry.data?.type === CHAMBER_LIGHT)?.data
            : report.data.data
        if (
          found?.type === CHAMBER_LIGHT &&
          (found.status === 0 || found.status === 1)
        )
          lamp = { on: found.status === 1, observedMono: now }
        return
      }
      const info = Info.safeParse(value)
      if (!info.success) return
      firmware = info.data.data.version
      // Another firmware is another printer as far as qualification goes.
      if (!firmwares.includes(firmware)) {
        stop()
        return
      }
      const decoded = decodeAnycubicReport(payload, local.modelId)
      const state = 'state' in decoded ? decoded.state : undefined
      // Only the printer's own word ends a cancel. `idle` alone is also what a
      // job that just finished looks like, so it leaves the outcome unknown.
      const cancelled =
        action === 'cancel' &&
        attempted &&
        reportsCancelledJob(value, sentFilename)
      if (
        !cancelled &&
        state !== 'printing' &&
        state !== 'paused' &&
        state !== 'idle' &&
        state !== 'finished'
      )
        return
      const effect = reportedEffect(info.data.data, now)
      latestFilename = reportFilename(value)
      latest = Object.freeze({
        assignmentId: mapping.assignment_id,
        printerKey: mapping.printer_key,
        connectionGeneration: input.connectionGeneration,
        sequence: ++sequence,
        ready: true,
        printState: cancelled
          ? 'cancelled'
          : state === 'printing' || state === 'paused' || state === 'finished'
            ? state
            : 'idle',
        readyObservedMono: now,
        printStateObservedMono: now,
        receivedMono: now,
        ...(effect ? { effect } : {}),
      })
      input.publish(latest)
      notify?.()
    },
  })
  input.signal.addEventListener('abort', stop, { once: true })
  if (input.signal.aborted) stop()

  function wait(predicate: () => boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        notify = undefined
        reject(
          Object.assign(new Error('Anycubic control report timeout'), {
            code: 'BAMBU_CONTROL_TIMEOUT',
          }),
        )
      }, timeoutMs)
      const check = () => {
        if (!stopped && !predicate()) return
        clearTimeout(timer)
        notify = undefined
        if (stopped) reject(failure())
        else resolve()
      }
      notify = check
      check()
    })
  }
  const lifecycle = (next: ExtendedControlAction) =>
    next === 'pause' || next === 'resume' || next === 'cancel'

  /**
   * The printer's own word after the write: a lifecycle action by its target
   * print state, an extended one by the first report carrying the requested
   * value. Never a status, timestamp, timeout or absence.
   */
  function acknowledge(next: ExtendedControlAction) {
    return wait(
      () =>
        !!latest &&
        latest.sequence > sentSequence &&
        (lifecycle(next)
          ? latest.printState === controlTargetState(next)
          : latest.effect !== undefined),
    ).then(() => ({ acknowledged: true }))
  }

  async function send(
    next: ExtendedControlAction,
    args: Record<string, unknown>,
    request: Parameters<PauseDriver['pauseOnce']>[0],
  ): Promise<{ acknowledged: boolean }> {
    current()
    if (
      !prepared ||
      attempted ||
      claimed ||
      !latest ||
      request.binding !== input.binding ||
      request.signal.aborted
    )
      throw failure()
    // Everything below up to the publish refuses without writing.
    if (!anycubicControls(local.modelId, firmware, qualified).includes(next))
      throw new DriverRefusalError(
        'unsupported-action',
        'Anycubic control unavailable',
      )
    // Temperature and fan are job settings (`print/update`).
    if (
      (next === 'set_temperature' || next === 'set_fan') &&
      latest.printState !== 'printing' &&
      latest.printState !== 'paused'
    )
      throw new DriverRefusalError('state', 'Anycubic printer has no job', {
        userMessage:
          'Esta impressora só aceita esse ajuste durante uma impressão.',
      })
    let payload: ReturnType<typeof buildAnycubicControlCommand>
    try {
      payload = buildAnycubicControlCommand(next, args, local.modelId)
    } catch {
      throw new DriverRefusalError(
        'invalid-command',
        'Anycubic control unavailable',
      )
    }
    attempted = true
    sentFilename = latestFilename
    action = next
    actionArgs = args
    sentSequence = sequence
    sentMono = input.clock.monotonicNow()
    await transport.publishWeb(payload, () => {
      current()
      return !request.signal.aborted && request.beforeSend()
    })
    return acknowledge(next)
  }

  type GuardedExecute = NonNullable<PauseDriver['guardedExecute']>
  type GuardedSend = NonNullable<Awaited<ReturnType<GuardedExecute>>>
  /**
   * The prevalidated, immutable synchronous send closure for the guarded core.
   * Every check and every byte happens here, before the handoff; `send()` only
   * latches what describes a send that happened and writes once, on the
   * caller's stack. It never wraps the asynchronous `send()` above.
   */
  const guardedExecute: GuardedExecute = async (next, args, request) => {
    current()
    if (
      !prepared ||
      attempted ||
      claimed ||
      !latest ||
      request.binding !== input.binding ||
      request.signal.aborted
    )
      throw failure()
    claimed = true
    const { signal } = request
    // Captured before the first await: the caller may still mutate its object.
    const captured = Object.freeze({ ...args })
    return retain(
      Promise.resolve().then(async (): Promise<GuardedSend> => {
        current()
        signal.throwIfAborted()
        if (!latest) throw failure()
        // Everything below up to the prepared write refuses without writing.
        if (
          !anycubicControls(local.modelId, firmware, qualified).includes(next)
        )
          throw new DriverRefusalError(
            'unsupported-action',
            'Anycubic control unavailable',
          )
        if (
          (next === 'set_temperature' || next === 'set_fan') &&
          latest.printState !== 'printing' &&
          latest.printState !== 'paused'
        )
          throw new DriverRefusalError('state', 'Anycubic printer has no job', {
            userMessage:
              'Esta impressora só aceita esse ajuste durante uma impressão.',
          })
        let packet: ReturnType<typeof buildAnycubicControlCommand>
        try {
          packet = buildAnycubicControlCommand(next, captured, local.modelId)
        } catch {
          throw new DriverRefusalError(
            'invalid-command',
            'Anycubic control unavailable',
          )
        }
        // The core cursor records the final clock; the sequence filter dominates.
        const preflightMono = input.clock.monotonicNow()
        current()
        signal.throwIfAborted()
        // Availability and the exact bytes are settled now, not at the handoff.
        const handoff = transport.prepareWebPublish(packet)
        let written: Promise<void> | undefined
        let acknowledgement: Promise<{ acknowledged: boolean }> | undefined
        return Object.freeze({
          send() {
            if (written || stopped) throw failure()
            attempted = true
            sentFilename = latestFilename
            action = next
            actionArgs = captured
            sentSequence = sequence
            sentMono = preflightMono
            written = handoff()
            return undefined
          },
          waitForAcknowledgement() {
            if (!written) return Promise.reject(failure())
            return (acknowledgement ??= retain(
              written.then(() => acknowledge(next)),
            ))
          },
        })
      }),
    )
  }

  const driver: PauseDriver = {
    guardedExecute,
    guardedPauseOnce: (request) =>
      guardedExecute(request.action ?? 'pause', request.args ?? {}, request),
    execute: (next, args, request) => retain(send(next, args, request)),
    pauseOnce: (request) =>
      retain(send(request.action ?? 'pause', {}, request)),
    async waitForPaused(request) {
      current()
      if (
        request.binding !== input.binding ||
        request.signal.aborted ||
        (request.action !== undefined && request.action !== action) ||
        !latest ||
        latest.sequence <= request.after.sequence ||
        latest.connectionGeneration !== request.after.connectionGeneration ||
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
      await retain(
        wait(() => !!latest).then(() => {
          current()
          prepared = true
        }),
      )
    },
    /**
     * Cancels first, then drains: the transport socket and every retained
     * child. Resolving means nothing of this attempt can still write. A
     * failing close stays failed and never reads as a drained attempt.
     */
    close() {
      if (closing) return closing
      stop()
      closing = (async () => {
        const transportClosed = transport.close()
        let outcome: PromiseSettledResult<unknown> | undefined
        // Children registered while an earlier batch drained are awaited too.
        for (;;) {
          outcome = (await Promise.allSettled([transportClosed, ...pending]))[0]
          if (pending.size === 0) break
        }
        if (outcome?.status === 'rejected') throw outcome.reason
        if (stopFailure) throw stopFailure.error
      })()
      return closing
    },
  }
}
