// SPDX-License-Identifier: MIT
/**
 * Admission boundaries of the Moonraker pause driver.
 *
 * Two properties are exercised against the real driver with a pure in-process
 * fake transport: a refusal that is decided before the transport is touched,
 * and an uncertain outcome that is never retried. Nothing here reaches a
 * printer, a service or the network.
 */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import {
  createPrinterBindingRegistry,
  type PrinterBinding,
} from '../../packages/connector/src/control/printer-binding.ts'
import { openFixedMoonrakerPause } from '../../packages/connector/src/moonraker/pause-driver.ts'
import type { ExtendedControlAction } from '../../packages/farm-protocol/src/control-actions.ts'

interface FakeRequest {
  id: number
  method: string
  params?: { objects?: Record<string, string[]> }
}

interface FakeSocket {
  readonly frames: string[]
  readonly requests: FakeRequest[]
  readyState: number
  terminated: boolean
  reply(result: unknown, id: number): void
  drop(): void
}

type Responder = (request: FakeRequest, socket: FakeSocket) => void

const harness = vi.hoisted(() => ({
  sockets: [] as FakeSocket[],
  onRequest: null as Responder | null,
}))

/**
 * A fake transport that records every frame the driver writes and never opens
 * a socket. The driver builds its own socket, so the mock replaces the `ws`
 * module for this file only.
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
    constructor() {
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
    /** The connection dies before the printer answers. */
    drop() {
      if (this.terminated) return
      this.terminated = true
      this.readyState = FakeWebSocket.CLOSED
      this.emit('close')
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

const origin = 'http://127.0.0.1:7125'
const limits = {
  maxMessageBytes: 4096,
  connectTimeoutMs: 500,
  requestTimeoutMs: 500,
  staleAfterMs: 2000,
  reconnectMinMs: 100,
  reconnectMaxMs: 100,
}

/** Requests that only read; everything else would reach the printer. */
const READ_METHODS = new Set([
  'printer.objects.query',
  'server.job_queue.status',
  'server.timelapse.get_settings',
  'server.files.list',
])

const commands = (socket: FakeSocket) =>
  socket.requests.filter((request) => !READ_METHODS.has(request.method))

/**
 * A printer state reply that carries exactly the members the driver asked
 * for, so a strict reply schema sees what a real Moonraker would send.
 */
function stateResult(
  request: FakeRequest,
  options: {
    eventtime?: number
    printState?: string
    ready?: boolean
    toolhead?: Record<string, unknown> | null
    excludeObjects?: readonly string[]
  } = {},
) {
  const objects = request.params?.objects ?? {}
  const status: Record<string, unknown> = {}
  if (objects.webhooks)
    status.webhooks = {
      state: options.ready === false ? 'startup' : 'ready',
    }
  if (objects.print_stats)
    status.print_stats = { state: options.printState ?? 'printing' }
  if (objects.toolhead)
    status.toolhead =
      options.toolhead === null
        ? {}
        : {
            homed_axes: 'xyz',
            position: [0, 0, 0, 0],
            axis_minimum: [0, 0, 0, 0],
            axis_maximum: [220, 220, 250, 0],
            ...options.toolhead,
          }
  if (objects.exclude_object)
    status.exclude_object = {
      objects: (options.excludeObjects ?? ['fixture']).map((name) => ({
        name,
      })),
      excluded_objects: [],
    }
  if (objects.bed_mesh) status.bed_mesh = { profiles: {}, mesh_matrix: [] }
  return { eventtime: options.eventtime ?? 100, status }
}

/** The default printer: ready, printing, one named print object. */
const respond: Responder = (request, socket) => {
  if (request.method === 'printer.objects.query') {
    socket.reply(stateResult(request), request.id)
    return
  }
  if (request.method === 'server.job_queue.status') {
    socket.reply({ queue_state: 'ready', queued_jobs: [] }, request.id)
    return
  }
  if (request.method === 'server.timelapse.get_settings') {
    socket.reply({ rendering: false }, request.id)
    return
  }
  if (request.method === 'server.files.list') {
    socket.reply([{ path: 'timelapse/other.mp4' }], request.id)
    return
  }
  socket.reply('ok', request.id)
}

interface Attempt {
  driver: ReturnType<typeof openFixedMoonrakerPause>
  binding: PrinterBinding
  socket: FakeSocket
  guards: number[]
  sentMono(): number
  dispatch(action: string, args: Record<string, unknown>): Promise<unknown>
  pauseOnce(): Promise<unknown>
  waitForPaused(): Promise<unknown>
  close(): Promise<void>
}

const open: Attempt[] = []

function openAttempt(
  options: {
    objects?: readonly string[]
    respond?: Responder
  } = {},
): Attempt {
  const registry = createPrinterBindingRegistry({ allowedOrigins: [origin] })
  const binding = registry.provision({
    assignment_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    printer_key: 'admission-boundaries',
    moonraker_origin: origin,
  })
  let monotonic = 0
  const owner = new AbortController()
  const command = new AbortController()
  const guards: number[] = []
  harness.onRequest = options.respond ?? respond
  const driver = openFixedMoonrakerPause({
    binding,
    allowedOrigins: [origin],
    limits,
    connectionGeneration: 3,
    clock: { monotonicNow: () => (monotonic += 1) },
    publish: () => {},
    signal: owner.signal,
    objects: options.objects,
  })
  const socket = harness.sockets.at(-1)
  if (!socket) throw new Error('The driver opened no transport')
  let sent = 0
  const attempt: Attempt = {
    driver,
    binding,
    socket,
    guards,
    sentMono: () => sent,
    dispatch(action, args) {
      return driver.driver.execute!(action as ExtendedControlAction, args, {
        binding,
        beforeSend: () => {
          guards.push(guards.length)
          sent = monotonic
          return true
        },
        signal: command.signal,
      })
    },
    pauseOnce() {
      return driver.driver.pauseOnce({
        binding,
        signal: command.signal,
        beforeSend: () => {
          guards.push(guards.length)
          sent = monotonic
          return true
        },
      })
    },
    waitForPaused() {
      return driver.driver.waitForPaused({
        binding,
        signal: command.signal,
        after: {
          connectionGeneration: 3,
          sequence: 1,
          sentMono: sent,
        },
      })
    },
    async close() {
      await driver.close()
    },
  }
  open.push(attempt)
  return attempt
}

const rejection = async (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (reason: unknown) => reason,
  )

beforeEach(() => {
  harness.sockets.length = 0
  harness.onRequest = null
})

afterEach(async () => {
  for (const attempt of open.splice(0)) await attempt.close()
})

describe('Moonraker pause driver admission boundaries', () => {
  it('refuses malformed arguments of a supported action before the transport', async () => {
    const cases = [
      {
        action: 'jog',
        args: { axis: 'x', distance_mm: 500, feed: 3000 },
        objects: ['webhooks', 'print_stats', 'toolhead'],
      },
      {
        action: 'bed_mesh',
        args: { op: 'load' },
        objects: ['webhooks', 'print_stats', 'bed_mesh'],
      },
      {
        action: 'queue_op',
        args: { op: 'remove', job_ids: ['../etc'] },
        objects: ['webhooks', 'print_stats', 'moonraker_component job_queue'],
      },
      {
        action: 'timelapse',
        args: { op: 'delete', file: '../escape' },
        objects: ['webhooks', 'print_stats', 'moonraker_component timelapse'],
      },
      {
        action: 'exclude_object',
        args: { name: 'bad name' },
        objects: ['webhooks', 'print_stats', 'exclude_object'],
      },
      {
        action: 'set_fan',
        args: { fan: 'part', percent: 101 },
        objects: ['webhooks', 'print_stats', 'fan_generic part'],
      },
      {
        action: 'config_write',
        args: { path: 'printer.cfg', base_sha256: 'nope', sha256: 'nope' },
        objects: ['webhooks', 'print_stats', 'configfile'],
      },
    ]
    for (const entry of cases) {
      const attempt = openAttempt({ objects: entry.objects })
      await attempt.driver.prepare()
      const error = await rejection(attempt.dispatch(entry.action, entry.args))
      expect(error, entry.action).toBeInstanceOf(DriverRefusalError)
      expect((error as DriverRefusalError).refusal, entry.action).toBe(
        'invalid-command',
      )
      // The refusal was decided before any read of its own and before any
      // write: the only frame is the readiness query of the attempt.
      expect(commands(attempt.socket), entry.action).toEqual([])
      expect(attempt.socket.requests.length, entry.action).toBe(1)
      expect(attempt.socket.requests[0]?.method, entry.action).toBe(
        'printer.objects.query',
      )
      expect(attempt.guards, entry.action).toEqual([])
    }
  })

  it('refuses a stale or missing printer state before any command', async () => {
    const cases = [
      {
        name: 'a printing printer refuses a jog',
        action: 'jog',
        args: { axis: 'x', distance_mm: 10, feed: 3000 },
        objects: ['webhooks', 'print_stats', 'toolhead'],
        respond: respond,
        refusal: 'state',
      },
      {
        name: 'an unreadable toolhead refuses a jog',
        action: 'jog',
        args: { axis: 'x', distance_mm: 10, feed: 3000 },
        objects: ['webhooks', 'print_stats', 'toolhead'],
        respond: ((request: FakeRequest, socket: FakeSocket) => {
          if (request.method !== 'printer.objects.query') {
            socket.reply('ok', request.id)
            return
          }
          socket.reply(stateResult(request, { toolhead: null }), request.id)
        }) as Responder,
        refusal: 'state',
      },
      {
        name: 'a printing printer refuses a bed mesh change',
        action: 'bed_mesh',
        args: { op: 'calibrate' },
        objects: ['webhooks', 'print_stats', 'bed_mesh'],
        respond: respond,
        refusal: 'state',
      },
      {
        name: 'an empty queue refuses a job removal',
        action: 'queue_op',
        args: { op: 'remove', job_ids: ['job-1'] },
        objects: ['webhooks', 'print_stats', 'moonraker_component job_queue'],
        respond: respond,
        refusal: 'state',
      },
      {
        name: 'a running render refuses another render',
        action: 'timelapse',
        args: { op: 'render' },
        objects: ['webhooks', 'print_stats', 'moonraker_component timelapse'],
        respond: ((request: FakeRequest, socket: FakeSocket) => {
          if (request.method === 'server.timelapse.get_settings') {
            socket.reply({ rendering: true }, request.id)
            return
          }
          respond(request, socket)
        }) as Responder,
        refusal: 'state',
      },
      {
        name: 'an unknown print object refuses an exclusion',
        action: 'exclude_object',
        args: { name: 'fixture' },
        objects: ['webhooks', 'print_stats', 'exclude_object'],
        respond: ((request: FakeRequest, socket: FakeSocket) => {
          if (request.method !== 'printer.objects.query') {
            socket.reply('ok', request.id)
            return
          }
          socket.reply(
            stateResult(request, { excludeObjects: ['other'] }),
            request.id,
          )
        }) as Responder,
        refusal: 'state',
      },
    ]
    for (const entry of cases) {
      const attempt = openAttempt({
        objects: entry.objects,
        respond: entry.respond,
      })
      await attempt.driver.prepare()
      const error = await rejection(attempt.dispatch(entry.action, entry.args))
      expect(error, entry.name).toBeInstanceOf(DriverRefusalError)
      expect((error as DriverRefusalError).refusal, entry.name).toBe(
        entry.refusal,
      )
      // The state was read once and nothing was written.
      expect(commands(attempt.socket), entry.name).toEqual([])
      expect(attempt.socket.requests.length, entry.name).toBe(2)
      expect(attempt.guards, entry.name).toEqual([])
    }
  })

  it('never arms an attempt on a missing printer state', async () => {
    const attempt = openAttempt({
      objects: ['webhooks', 'print_stats'],
      respond: (request, socket) => {
        if (request.method !== 'printer.objects.query') {
          socket.reply('ok', request.id)
          return
        }
        socket.reply(
          { eventtime: 100, status: { webhooks: { state: 'ready' } } },
          request.id,
        )
      },
    })
    const error = await rejection(attempt.driver.prepare())
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(DriverRefusalError)
    expect(commands(attempt.socket)).toEqual([])
    expect(attempt.socket.requests.length).toBe(1)
  })

  it('reports one unknown outcome when the reply never arrives and never resends', async () => {
    const attempt = openAttempt({
      objects: ['webhooks', 'print_stats'],
      respond: (request, socket) => {
        if (request.method === 'printer.objects.query') {
          socket.reply(stateResult(request), request.id)
          return
        }
        // The printer never answers and the connection drops.
        socket.drop()
      },
    })
    await attempt.driver.prepare()
    const error = await rejection(attempt.dispatch('pause', {}))
    // The command may or may not have reached the printer, so the outcome is
    // unknown rather than a refusal.
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(DriverRefusalError)
    expect(commands(attempt.socket).map((request) => request.method)).toEqual([
      'printer.print.pause',
    ])
    expect(attempt.guards).toEqual([0])
    expect(attempt.socket.terminated).toBe(true)
  })

  it('does not accept a reply that does not acknowledge and never resends', async () => {
    const attempt = openAttempt({
      objects: ['webhooks', 'print_stats'],
      respond: (request, socket) => {
        if (request.method === 'printer.objects.query') {
          socket.reply(stateResult(request), request.id)
          return
        }
        socket.reply('error', request.id)
      },
    })
    await attempt.driver.prepare()
    const error = await rejection(attempt.dispatch('pause', {}))
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(DriverRefusalError)
    expect(commands(attempt.socket).map((request) => request.method)).toEqual([
      'printer.print.pause',
    ])
    expect(attempt.guards).toEqual([0])
  })

  it('leaves a stale read-back unknown and never resends the pause', async () => {
    const attempt = openAttempt({
      objects: ['webhooks', 'print_stats'],
      respond: (request, socket) => {
        if (request.method === 'printer.objects.query') {
          // The same event time never advances, so the read-back is stale.
          socket.reply(stateResult(request, { eventtime: 100 }), request.id)
          return
        }
        socket.reply('ok', request.id)
      },
    })
    await attempt.driver.prepare()
    expect(await attempt.pauseOnce()).toEqual({ acknowledged: true })
    const error = await rejection(attempt.waitForPaused())
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(DriverRefusalError)
    expect(commands(attempt.socket).map((request) => request.method)).toEqual([
      'printer.print.pause',
    ])
    expect(attempt.guards).toEqual([0])
  })
})
