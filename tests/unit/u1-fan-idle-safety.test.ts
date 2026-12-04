// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * U1 fan idle safety.
 *
 * The pinned upstream (bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
 * `service.py` `cmd_fan` and `TempsFansCard.vue`) writes a fan script only
 * while the printer is idle. These tests drive the real Moonraker pause driver
 * through an in-process fake transport and prove that the Connector refuses
 * every fan script unless one fresh read shows a ready printer that no job
 * owns: no write, no guard call and no retry for any unsafe or unproven state,
 * one write for a fresh idle state, and the generic fan path of every other
 * printer untouched. Nothing here listens, simulates or reaches a printer.
 */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import type { ControlObservation } from '../../packages/connector/src/control/pause-dispatcher.ts'
import {
  createPrinterBindingRegistry,
  type PrinterBinding,
} from '../../packages/connector/src/control/printer-binding.ts'
import { detectMoonrakerObjects } from '../../packages/connector/src/moonraker/control-support.ts'
import { openFixedMoonrakerPause } from '../../packages/connector/src/moonraker/pause-driver.ts'
import { SnapmakerU1CommandRefused } from '../../packages/connector/src/moonraker/u1-marker.ts'
import { declareSnapmakerU1Printers } from '../../packages/connector/src/moonraker/u1-tools.ts'

interface FakeRequest {
  id: number
  method: string
  params?: { objects?: Record<string, string[]>; script?: string }
}

interface FakeSocket {
  readonly frames: string[]
  readonly requests: FakeRequest[]
  readyState: number
  terminated: boolean
  reply(result: unknown, id: number): void
  error(id: number): void
}

/** What one query answers: a result, a JSON-RPC error, or nothing at all. */
type AnswerValue = { result: unknown } | { lost: true } | { error: true }
type Answer = (request: FakeRequest) => AnswerValue
type Responder = (request: FakeRequest, socket: FakeSocket) => void

const harness = vi.hoisted(() => ({
  sockets: [] as FakeSocket[],
  onRequest: null as Responder | null,
}))

/**
 * A fake transport that records every frame the driver and the object
 * detection write and never opens a socket. Both modules build their own `ws`
 * client, so the mock replaces that module for this file only.
 */
vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events')
  class FakeWebSocket extends EventEmitter {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3
    readyState = FakeWebSocket.CONNECTING
    bufferedAmount = 0
    terminated = false
    readonly frames: string[] = []
    readonly requests: FakeRequest[] = []
    constructor(_url?: unknown, _options?: unknown) {
      super()
      harness.sockets.push(this as unknown as FakeSocket)
      queueMicrotask(() => {
        if (this.terminated) return
        this.readyState = FakeWebSocket.OPEN
        this.emit('open')
      })
    }
    send(data: unknown, _options: unknown, callback?: (error?: Error) => void) {
      const frame = String(data)
      if (this.terminated) {
        callback?.(new Error('Transport closed'))
        return
      }
      this.frames.push(frame)
      const request = JSON.parse(frame) as FakeRequest
      this.requests.push(request)
      queueMicrotask(() => {
        if (this.terminated) return
        callback?.()
        harness.onRequest?.(request, this as unknown as FakeSocket)
      })
    }
    reply(result: unknown, id: number) {
      this.emit(
        'message',
        Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result }), 'utf8'),
        false,
      )
    }
    /** A JSON-RPC error reply: never a success reply. */
    error(id: number) {
      this.emit(
        'message',
        Buffer.from(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            error: { code: -32000, message: 'fixture' },
          }),
          'utf8',
        ),
        false,
      )
    }
    terminate() {
      if (this.terminated) return
      this.terminated = true
      this.readyState = FakeWebSocket.CLOSED
      queueMicrotask(() => this.emit('close'))
    }
  }
  return { default: FakeWebSocket, WebSocket: FakeWebSocket }
})

// No listener exists on this origin: the fake transport above answers it.
const origin = 'http://127.0.0.1:7125'
const GENERATION = 3
const limits = {
  maxMessageBytes: 4096,
  connectTimeoutMs: 200,
  requestTimeoutMs: 200,
  staleAfterMs: 2000,
  reconnectMinMs: 100,
  reconnectMaxMs: 100,
}
const U1_KEY = 'u1-fan-safety'
const GENERIC_KEY = 'generic-fan-safety'
const U1_OBJECTS = [
  'webhooks',
  'print_stats',
  'virtual_sdcard',
  'toolhead',
  'extruder',
  'heater_bed',
  'fan',
  'fan_generic cavity_fan',
]
const GENERIC_OBJECTS = ['webhooks', 'print_stats', 'fan', 'fan_generic aux']

/**
 * A state reply carrying exactly the members the request asked for, so the
 * driver's strict snapshot sees what a real Moonraker would send.
 */
function state(
  eventtime: number,
  overrides: { webhooks?: string; printState?: string } = {},
): Answer {
  return (request) => {
    const objects = request.params?.objects ?? {}
    const status: Record<string, unknown> = {}
    if (objects.webhooks)
      status.webhooks = { state: overrides.webhooks ?? 'ready' }
    if (objects.print_stats)
      status.print_stats = { state: overrides.printState ?? 'standby' }
    return { result: { eventtime, status } }
  }
}
const raw =
  (result: unknown): Answer =>
  () => ({ result })
const lost: Answer = () => ({ lost: true })
const errored: Answer = () => ({ error: true })

/** Answers the first query with `answers[0]`, the second with `answers[1]`… */
function makePrinter(
  objects: readonly string[],
  answers: readonly Answer[],
): Responder {
  let query = 0
  return (request, socket) => {
    if (request.method === 'printer.objects.list') {
      socket.reply({ objects }, request.id)
      return
    }
    if (request.method === 'server.info') {
      socket.reply({ components: [] }, request.id)
      return
    }
    if (request.method === 'printer.objects.query') {
      const answer = answers[Math.min(query, answers.length - 1)]
      query++
      // An exhausted answer list leaves the read unanswered, never assumed.
      const outcome = answer?.(request) ?? { lost: true as const }
      if ('lost' in outcome) return
      if ('error' in outcome) {
        socket.error(request.id)
        return
      }
      socket.reply(outcome.result, request.id)
      return
    }
    socket.reply('ok', request.id)
  }
}

interface Attempt {
  driver: ReturnType<typeof openFixedMoonrakerPause>
  binding: PrinterBinding
  socket: FakeSocket
  owner: AbortController
  command: AbortController
  guards: number
  published: (ControlObservation | null)[]
  scripts(): (string | undefined)[]
  queries(): number
  dispatch(args: Record<string, unknown>): Promise<unknown>
  audit(): Promise<unknown>
  close(): Promise<void>
}

const open: Attempt[] = []
const withdrawals: (() => void)[] = []

/** A prepared attempt whose printer answers the queries in `answers` order. */
async function prepared(options: {
  printerKey?: string
  objects?: readonly string[]
  answers: (attempt: {
    owner: AbortController
    command: AbortController
  }) => readonly Answer[]
}): Promise<Attempt> {
  const printerKey = options.printerKey ?? U1_KEY
  if (printerKey === U1_KEY)
    withdrawals.push(
      declareSnapmakerU1Printers([
        { printerKey: U1_KEY, model: 'Snapmaker U1' },
      ]),
    )
  const binding = createPrinterBindingRegistry({
    allowedOrigins: [origin],
  }).provision({
    assignment_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    printer_key: printerKey,
    moonraker_origin: origin,
  })
  const owner = new AbortController()
  const command = new AbortController()
  harness.onRequest = makePrinter(
    options.objects ?? U1_OBJECTS,
    options.answers({ owner, command }),
  )
  const objects = await detectMoonrakerObjects({
    binding,
    allowedOrigins: [origin],
    limits,
    signal: new AbortController().signal,
  })
  let monotonic = 0
  const published: (ControlObservation | null)[] = []
  const driver = openFixedMoonrakerPause({
    binding,
    allowedOrigins: [origin],
    limits,
    connectionGeneration: GENERATION,
    clock: { monotonicNow: () => (monotonic += 1) },
    publish: (observation) => {
      published.push(observation)
    },
    signal: owner.signal,
    objects,
  })
  const socket = harness.sockets.at(-1)
  if (!socket) throw new Error('The driver opened no transport')
  let sent = 0
  const attempt: Attempt = {
    driver,
    binding,
    socket,
    owner,
    command,
    guards: 0,
    published,
    scripts: () =>
      socket.requests
        .filter((request) => request.method === 'printer.gcode.script')
        .map((request) => request.params?.script),
    queries: () =>
      socket.requests.filter(
        (request) => request.method === 'printer.objects.query',
      ).length,
    dispatch: (args) =>
      driver.driver.execute!('set_fan', args, {
        binding,
        beforeSend: () => {
          attempt.guards++
          sent = monotonic
          return true
        },
        signal: command.signal,
      }),
    audit: () =>
      driver.driver.waitForPaused({
        binding,
        signal: command.signal,
        after: {
          connectionGeneration: GENERATION,
          sequence: 1,
          sentMono: sent,
        },
      }),
    close: () => driver.close(),
  }
  open.push(attempt)
  await driver.prepare()
  return attempt
}

const rejection = async (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (reason: unknown) => reason,
  )

/** Nothing reached the printer: no guard, no script, and the attempt closed. */
function expectNoWrite(attempt: Attempt) {
  expect(attempt.guards).toBe(0)
  expect(attempt.scripts()).toEqual([])
  expect(
    attempt.socket.requests.filter(
      (request) => request.method === 'printer.gcode.script',
    ),
  ).toEqual([])
}

const FANS = [
  { fan: 'part', percent: 70 },
  { fan: 'aux', percent: 30 },
] as const

beforeEach(() => {
  harness.sockets.length = 0
  harness.onRequest = null
})

afterEach(async () => {
  for (const attempt of open.splice(0)) await attempt.close()
  for (const withdraw of withdrawals.splice(0)) withdraw()
})

describe('U1 fan idle safety', () => {
  it('writes the ported fan script once for a fresh idle U1', async () => {
    for (const args of FANS) {
      const attempt = await prepared({
        answers: () => [state(100), state(200), state(300)],
      })
      const value = await attempt.dispatch({ ...args })
      expect(value).toEqual({ acknowledged: true })
      expect(attempt.guards).toBe(1)
      expect(attempt.scripts()).toEqual([
        args.fan === 'part'
          ? 'M106 S178'
          : 'SET_FAN_SPEED FAN=cavity_fan SPEED=0.30',
      ])
      // The state read of the gate publishes nothing, so the dispatcher keeps
      // the single observation it admitted the command with.
      expect(
        attempt.published
          .filter((entry) => entry !== null)
          .map((e) => e?.sequence),
      ).toEqual([1])
      // The acknowledged audit still works after that read.
      const observation = (await attempt.audit()) as ControlObservation
      expect(observation.ready).toBe(true)
      expect(observation.printState).toBe('idle')
      expect(observation.sequence).toBe(2)
    }
  })

  it('accepts the other stopped states the U1 guards admit', async () => {
    for (const printState of ['complete', 'cancelled']) {
      const attempt = await prepared({
        answers: () => [state(100), state(200, { printState }), state(300)],
      })
      const value = await attempt.dispatch({ fan: 'aux', percent: 30 })
      expect(value, printState).toEqual({ acknowledged: true })
      expect(attempt.guards, printState).toBe(1)
      expect(attempt.scripts()).toEqual([
        'SET_FAN_SPEED FAN=cavity_fan SPEED=0.30',
      ])
    }
  })

  it('refuses malformed fan arguments before any state read', async () => {
    for (const args of [
      { fan: 'chamber', percent: 30 },
      { fan: 'part', on: true },
      { fan: 'aux', percent: 30.5 },
    ]) {
      const label = JSON.stringify(args)
      const attempt = await prepared({
        answers: () => [state(100), state(200)],
      })
      const error = await rejection(attempt.dispatch({ ...args }))
      expect(error, label).toBeInstanceOf(SnapmakerU1CommandRefused)
      expect(error, label).toMatchObject({ refusal: 'unsupported-action' })
      expectNoWrite(attempt)
      // Only the readiness read of the attempt: the argument refusal is decided
      // before the gate's own state read.
      expect(attempt.queries(), label).toBe(1)
    }
  })

  it('writes nothing for a busy, failed or unready printer', async () => {
    const unsafe = [
      {
        name: 'a printing job',
        answer: state(200, { printState: 'printing' }),
      },
      { name: 'a paused job', answer: state(200, { printState: 'paused' }) },
      { name: 'a print error', answer: state(200, { printState: 'error' }) },
      { name: 'a Klippy startup', answer: state(200, { webhooks: 'startup' }) },
      {
        name: 'a Klippy shutdown',
        answer: state(200, { webhooks: 'shutdown' }),
      },
      { name: 'a Klippy error', answer: state(200, { webhooks: 'error' }) },
    ]
    for (const entry of unsafe) {
      for (const args of FANS) {
        const label = `${entry.name} / ${args.fan}`
        const attempt = await prepared({
          answers: () => [state(100), entry.answer],
        })
        const error = await rejection(attempt.dispatch({ ...args }))
        expect(error, label).toBeInstanceOf(DriverRefusalError)
        expect(error, label).toMatchObject({ refusal: 'state' })
        expectNoWrite(attempt)
        // One readiness read and one fresh state read; the command is never
        // repeated and the attempt is closed.
        expect(attempt.queries(), label).toBe(2)
        expect(attempt.socket.terminated, label).toBe(true)
      }
    }
  })

  it('writes nothing for missing or malformed state evidence', async () => {
    const ready = {
      webhooks: { state: 'ready' },
      print_stats: { state: 'standby' },
    }
    const unproven: readonly { name: string; answer: Answer }[] = [
      {
        name: 'no print state',
        answer: raw({
          eventtime: 200,
          status: { webhooks: { state: 'ready' } },
        }),
      },
      {
        name: 'no readiness',
        answer: raw({
          eventtime: 200,
          status: { print_stats: { state: 'standby' } },
        }),
      },
      { name: 'no source time', answer: raw({ status: ready }) },
      {
        name: 'an unknown print state',
        answer: raw({
          eventtime: 200,
          status: {
            webhooks: { state: 'ready' },
            print_stats: { state: 'bogus' },
          },
        }),
      },
      {
        name: 'an unknown readiness',
        answer: raw({
          eventtime: 200,
          status: {
            webhooks: { state: 'busy' },
            print_stats: { state: 'standby' },
          },
        }),
      },
      {
        name: 'a negative source time',
        answer: raw({ eventtime: -1, status: ready }),
      },
      {
        name: 'a string source time',
        answer: raw({ eventtime: '200', status: ready }),
      },
      {
        name: 'a null source time',
        answer: raw({ eventtime: null, status: ready }),
      },
      {
        name: 'a status that is not an object',
        answer: raw({ eventtime: 200, status: 'ready' }),
      },
      { name: 'a result that is not an object', answer: raw('ok') },
      { name: 'a null result', answer: raw(null) },
      {
        name: 'an unexpected status member',
        answer: raw({ eventtime: 200, status: { ...ready, extra: 1 } }),
      },
      { name: 'an error reply', answer: errored },
    ]
    for (const entry of unproven) {
      for (const args of FANS) {
        const label = `${entry.name} / ${args.fan}`
        const attempt = await prepared({
          answers: () => [state(100), entry.answer],
        })
        const error = await rejection(attempt.dispatch({ ...args }))
        expect(error, label).toBeInstanceOf(DriverRefusalError)
        expect(error, label).toMatchObject({ refusal: 'state' })
        expectNoWrite(attempt)
        expect(attempt.queries(), label).toBe(2)
      }
    }
  })

  it('writes nothing for stale state evidence', async () => {
    for (const eventtime of [100, 50]) {
      for (const args of FANS) {
        const label = `source time ${eventtime} / ${args.fan}`
        const attempt = await prepared({
          answers: () => [state(100), state(eventtime)],
        })
        const error = await rejection(attempt.dispatch({ ...args }))
        expect(error, label).toBeInstanceOf(DriverRefusalError)
        expect(error, label).toMatchObject({ refusal: 'state' })
        expectNoWrite(attempt)
        expect(attempt.queries(), label).toBe(2)
      }
    }
  })

  it('never accepts a cached idle state and never caches a refusal', async () => {
    // Prepared idle, busy when the command arrives: the cached observation of
    // the attempt is not evidence for the fan script.
    const busy = await prepared({
      answers: () => [state(100), state(200, { printState: 'printing' })],
    })
    const refused = await rejection(busy.dispatch({ fan: 'part', percent: 70 }))
    expect(refused).toBeInstanceOf(DriverRefusalError)
    expectNoWrite(busy)

    // Prepared busy, idle when the command arrives: one fresh read decides it.
    const idle = await prepared({
      answers: () => [
        state(100, { printState: 'printing' }),
        state(200),
        state(300),
      ],
    })
    expect(await idle.dispatch({ fan: 'part', percent: 70 })).toEqual({
      acknowledged: true,
    })
    expect(idle.guards).toBe(1)
    expect(idle.scripts()).toEqual(['M106 S178'])
  })

  it('writes nothing for a cancelled command and reads nothing for it', async () => {
    const attempt = await prepared({ answers: () => [state(100), state(200)] })
    attempt.command.abort()
    const error = await rejection(attempt.dispatch({ fan: 'aux', percent: 30 }))
    expect(error).toBeInstanceOf(DriverRefusalError)
    expect(error).toMatchObject({ refusal: 'state' })
    expectNoWrite(attempt)
    // The cancelled command never reached the state read.
    expect(attempt.queries()).toBe(1)
  })

  it('writes nothing when the command is cancelled while the state is read', async () => {
    for (const cancel of ['command', 'owner'] as const) {
      const attempt = await prepared({
        answers: ({ owner, command }) => [
          state(100),
          (request) => {
            if (cancel === 'command') command.abort()
            else owner.abort()
            return state(200)(request)
          },
        ],
      })
      const error = await rejection(
        attempt.dispatch({ fan: 'part', percent: 70 }),
      )
      expect(error, cancel).toBeInstanceOf(DriverRefusalError)
      expect(error, cancel).toMatchObject({ refusal: 'state' })
      expectNoWrite(attempt)
    }
  })

  it('never retries a lost state read', async () => {
    const attempt = await prepared({ answers: () => [state(100), lost] })
    const error = await rejection(attempt.dispatch({ fan: 'aux', percent: 30 }))
    expect(error).toBeInstanceOf(DriverRefusalError)
    expect(error).toMatchObject({ refusal: 'state' })
    expectNoWrite(attempt)
    expect(attempt.queries()).toBe(2)
    expect(attempt.socket.terminated).toBe(true)
  })

  it('leaves the generic fan path of other printers untouched', async () => {
    for (const [args, script] of [
      [{ fan: 'part', percent: 30 }, 'M106 S77'],
      [{ fan: 'part', on: true }, 'M106 S255'],
      [{ fan: 'aux', percent: 30 }, 'SET_FAN_SPEED FAN=aux SPEED=0.3'],
    ] as const) {
      const attempt = await prepared({
        printerKey: GENERIC_KEY,
        objects: GENERIC_OBJECTS,
        answers: () => [
          state(100, { printState: 'printing' }),
          state(200, { printState: 'printing' }),
          state(300, { printState: 'printing' }),
        ],
      })
      // A printing printer that is not a declared U1 keeps its generic fan
      // write: one guard, one script, and no state read of its own.
      expect(await attempt.dispatch({ ...args })).toEqual({
        acknowledged: true,
      })
      expect(attempt.guards).toBe(1)
      expect(attempt.scripts()).toEqual([script])
      expect(attempt.queries()).toBe(1)
    }
  })
})
