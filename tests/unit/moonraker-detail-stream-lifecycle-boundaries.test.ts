// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PrinterDetailStreamGcodeResponse } from '../../packages/farm-protocol/src/printer-detail-stream.ts'
import {
  createMoonrakerDetailStream,
  DETAIL_MIN_INTERVAL_MS,
  MoonrakerRpcError,
  type MoonrakerDetailStream,
} from '../../packages/connector/src/moonraker/detail-stream.ts'
import type { MoonrakerLimits } from '../../packages/connector/src/config/moonraker.ts'

type SocketModule =
  typeof import('../../packages/connector/src/moonraker/socket.ts')
type MoonrakerSession = ReturnType<
  typeof import('../../packages/connector/src/moonraker/auth.ts').createMoonrakerSession
>
type FakeSocket = InstanceType<typeof harness.FakeSocket>

/**
 * An in-process Moonraker peer. The detail connection is exercised against this
 * fake socket only: no listener, no printer, no network.
 */
const harness = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => void
  type JsonRpc = { id?: unknown; method?: unknown; params?: unknown }

  /** Results for the read-only calls the detail connection makes on open. */
  const results: Record<string, unknown> = {
    'server.connection.identify': {},
    'printer.objects.list': {
      objects: [
        'toolhead',
        'print_stats',
        'virtual_sdcard',
        'heater_bed',
        'extruder',
      ],
    },
    'printer.objects.subscribe': {
      eventtime: 1,
      status: {
        toolhead: { position: [0, 0, 0, 0], homed_axes: '' },
        print_stats: {
          state: 'standby',
          filename: '',
          message: '',
          print_duration: 0,
        },
        virtual_sdcard: {
          is_active: false,
          progress: 0,
          file_position: 0,
          file_size: 0,
        },
        heater_bed: { temperature: 21, target: 0, power: 0 },
        extruder: { temperature: 20, target: 0, power: 0 },
      },
    },
    'machine.proc_stats': {
      system_cpu_usage: { cpu: 5 },
      system_memory: { used: 10 },
      cpu_temp: 30,
    },
    'machine.update.status': { version_info: {} },
    'server.info': { klippy_state: 'ready' },
    'machine.device_power.devices': { devices: [] },
    'server.webcams.list': { webcams: [] },
  }

  class FakeSocket {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3
    readonly CONNECTING = 0
    readonly OPEN = 1
    readonly CLOSING = 2
    readonly CLOSED = 3
    readyState = 0
    terminated = false
    /** Keeps the close event pending so a stale close can be delivered late. */
    holdClose = false
    sendError: Error | undefined = undefined
    origin = ''
    limits: unknown = undefined
    extra: Record<string, unknown> = {}
    readonly sent: string[] = []
    /** Methods that are never answered automatically. */
    readonly held = new Set<string>()
    /** Unanswered requests per method, in arrival order. */
    readonly awaiting = new Map<
      string,
      Array<{ id: unknown; params: unknown }>
    >()
    private readonly handlers = new Map<string, Set<Handler>>()

    on(event: string, handler: Handler) {
      const set = this.handlers.get(event) ?? new Set<Handler>()
      set.add(handler)
      this.handlers.set(event, set)
      return this
    }

    once(event: string, handler: Handler) {
      const wrapped = (...args: unknown[]) => {
        this.off(event, wrapped)
        handler(...args)
      }
      return this.on(event, wrapped)
    }

    off(event: string, handler: Handler) {
      this.handlers.get(event)?.delete(handler)
    }

    has(event: string) {
      return (this.handlers.get(event)?.size ?? 0) > 0
    }

    emit(event: string, ...args: unknown[]) {
      for (const handler of [...(this.handlers.get(event) ?? [])])
        handler(...args)
    }

    send(data: string, callback?: (error?: Error) => void) {
      this.sent.push(data)
      let frame: JsonRpc
      try {
        frame = JSON.parse(data) as JsonRpc
      } catch {
        callback?.(new Error('invalid json-rpc frame'))
        return
      }
      if (this.sendError) {
        callback?.(this.sendError)
        return
      }
      const method = String(frame.method)
      if (this.held.has(method) || !(method in results)) {
        const list = this.awaiting.get(method) ?? []
        list.push({ id: frame.id, params: frame.params })
        this.awaiting.set(method, list)
        return
      }
      this.reply(frame.id, results[method])
    }

    /** Stop answering a method automatically so the test can answer it later. */
    hold(method: string) {
      this.held.add(method)
    }

    reply(id: unknown, result: unknown) {
      queueMicrotask(() =>
        this.emit(
          'message',
          Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result })),
          false,
        ),
      )
    }

    /** Answer one still-pending request of a method, oldest first by default. */
    answer(method: string, result: unknown, index = 0) {
      const list = this.awaiting.get(method) ?? []
      const entry = list.splice(index, 1)[0]
      if (!entry) throw new Error(`no pending request for ${method}`)
      this.reply(entry.id, result)
    }

    notify(method: string, params: unknown[]) {
      this.emit(
        'message',
        Buffer.from(JSON.stringify({ jsonrpc: '2.0', method, params })),
        false,
      )
    }

    open() {
      this.readyState = this.OPEN
      this.emit('open')
    }

    close() {
      this.readyState = this.CLOSED
      this.emit('close')
    }

    terminate() {
      if (this.readyState === this.CLOSED) return
      this.terminated = true
      this.readyState = this.CLOSED
      if (this.holdClose) return
      setTimeout(() => this.emit('close'), 0)
    }

    methods() {
      return this.sent.map((raw) => String((JSON.parse(raw) as JsonRpc).method))
    }
  }

  const sockets: FakeSocket[] = []
  let session: MoonrakerSession | undefined
  return {
    FakeSocket,
    sockets,
    get session() {
      return session
    },
    set session(value: MoonrakerSession | undefined) {
      session = value
    },
    reset() {
      sockets.length = 0
      session = undefined
    },
  }
})

vi.mock('../../packages/connector/src/moonraker/socket.ts', () => ({
  createMoonrakerSocket: ((
    origin: string,
    limits: unknown,
    extra: Record<string, unknown>,
  ) => {
    const socket = new harness.FakeSocket()
    socket.origin = origin
    socket.limits = limits
    socket.extra = extra ?? {}
    harness.sockets.push(socket)
    return socket
  }) as unknown as SocketModule['createMoonrakerSocket'],
}))

vi.mock('../../packages/connector/src/config/moonraker.ts', async (load) => {
  const actual =
    await load<
      typeof import('../../packages/connector/src/config/moonraker.ts')
    >()
  return { ...actual, moonrakerSession: () => harness.session }
})

const KEY = 'printer-a'
const ORIGIN = 'http://printer.local:7125'
const limits: MoonrakerLimits = {
  maxMessageBytes: 1_048_576,
  connectTimeoutMs: 1500,
  requestTimeoutMs: 1500,
  staleAfterMs: 5000,
  reconnectMinMs: 40,
  reconnectMaxMs: 160,
}

/** The detail stream is read-only: it never sends a command to the printer. */
const READ_ONLY_METHODS = new Set([
  'server.connection.identify',
  'printer.objects.list',
  'printer.objects.subscribe',
  'server.files.metadata',
  'machine.proc_stats',
  'machine.update.status',
  'server.info',
  'machine.device_power.devices',
  'server.webcams.list',
])

type Frame = {
  t: string
  v?: number
  seq?: number
  printerKey?: string
  lines?: string[]
  capabilities?: string[]
  detail?: Record<string, unknown>
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until<T>(
  read: () => T | undefined | false | null,
  ms = 4000,
): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const value = read()
    if (value) return value
    if (Date.now() > end) throw new Error('Timed out')
    await sleep(5)
  }
}

const stops: Array<() => void> = []

afterEach(() => {
  for (const stop of stops.splice(0).reverse()) stop()
  harness.reset()
})

function createStream() {
  return createMoonrakerDetailStream({
    printerKey: KEY,
    origin: ORIGIN,
    limits,
  })
}

function watch(stream: MoonrakerDetailStream) {
  const frames: Frame[] = []
  const stop = stream.subscribe((frame) => frames.push(frame as Frame))
  stops.push(stop)
  return {
    frames,
    stop,
    updates: () => frames.filter((frame) => frame.t === 'detail.update'),
    console: () =>
      frames.filter((frame) => frame.t === 'detail.gcode_response'),
  }
}

const printOf = (frame: Frame) =>
  (frame.detail?.print ?? {}) as {
    file?: string
    estimatedSeconds?: number
    filamentTotalMm?: number
  }

const heaterOf = (frame: Frame, name: string) =>
  (
    (frame.detail?.heaters ?? []) as Array<{
      name: string
      temperature: number
    }>
  ).find((heater) => heater.name === name)

const powerOf = (frame: Frame) =>
  (frame.detail?.powerDevices ?? []) as Array<{
    name: string
    status: string
  }>

/** Open the fake peer and wait until the detail connection is ready. */
async function connect(
  stream: MoonrakerDetailStream,
  index = 0,
): Promise<FakeSocket> {
  const socket = await until(() => harness.sockets[index])
  await until(() => socket.has('open'))
  socket.open()
  return socket
}

describe('Moonraker detail stream lifecycle boundaries', () => {
  it('keeps one connection while a subscription remains and ends it on the last stop', async () => {
    const stream = createStream()
    const first = watch(stream)
    const second = watch(stream)
    const socket = await connect(stream)
    await until(() => first.updates()[0] && second.updates()[0])
    expect(harness.sockets).toHaveLength(1)

    first.stop()
    await sleep(30)
    expect(socket.terminated).toBe(false)
    expect(stream.active).toBe(true)

    const seen = second.updates().length
    socket.notify('notify_status_update', [
      { heater_bed: { temperature: 55 } },
      2,
    ])
    await until(() => second.updates().length > seen)
    expect(heaterOf(second.updates().at(-1)!, 'heater_bed')?.temperature).toBe(
      55,
    )

    second.stop()
    await until(() => socket.terminated)
    expect(stream.active).toBe(false)
  })

  it('spends a stopped subscription once and keeps a later one alive', async () => {
    const stream = createStream()
    const first = watch(stream)
    const socket = await connect(stream)
    await until(() => first.updates()[0])

    first.stop()
    first.stop()
    await until(() => socket.terminated)
    expect(stream.active).toBe(false)

    const second = watch(stream)
    const live = await connect(stream, 1)
    await until(() => second.updates()[0])
    expect(stream.active).toBe(true)

    // The spent stop must not release the live subscription.
    first.stop()
    expect(stream.active).toBe(true)
    expect(live.terminated).toBe(false)

    const seen = second.updates().length
    live.notify('notify_status_update', [
      { heater_bed: { temperature: 61 } },
      4,
    ])
    await until(() => second.updates().length > seen)

    // The live stop must still end the connection exactly once.
    second.stop()
    expect(stream.active).toBe(false)
    await until(() => live.terminated)
  })

  it('counts subscriptions, not distinct listeners, before tearing down', async () => {
    const stream = createStream()
    const frames: Frame[] = []
    const listener = (frame: unknown) => frames.push(frame as Frame)
    const first = stream.subscribe(listener)
    stops.push(first)
    const socket = await connect(stream)
    await until(() => frames.length > 0)

    // The same listener subscribed twice is two subscriptions.
    const second = stream.subscribe(listener)
    stops.push(second)
    first()
    await sleep(30)

    // The connection must survive while the second subscription is live.
    expect(socket.terminated).toBe(false)
    expect(stream.active).toBe(true)

    const seen = frames.length
    socket.notify('notify_status_update', [
      { heater_bed: { temperature: 44 } },
      5,
    ])
    await until(() => frames.length > seen)
    expect(heaterOf(frames.at(-1)!, 'heater_bed')?.temperature).toBe(44)

    second()
    await until(() => socket.terminated)
    expect(stream.active).toBe(false)
  })

  it('keeps the live connection when the previous socket closes late', async () => {
    const stream = createStream()
    const first = watch(stream)
    const stale = await connect(stream)
    await until(() => first.updates()[0])

    // Hold the close so the previous connection reports it after the next one
    // is already serving.
    stale.holdClose = true
    first.stop()
    await until(() => stale.terminated)

    const second = watch(stream)
    const live = await connect(stream, 1)
    await until(() => second.updates()[0])

    stale.close()
    await sleep(30)

    expect(stream.active).toBe(true)
    await expect(stream.request('server.info')).resolves.toMatchObject({
      klippy_state: 'ready',
    })
    const seen = second.updates().length
    live.notify('notify_status_update', [
      { heater_bed: { temperature: 71 } },
      6,
    ])
    await until(() => second.updates().length > seen)
    expect(heaterOf(second.updates().at(-1)!, 'heater_bed')?.temperature).toBe(
      71,
    )
  })

  it('drops notifications and the scheduled update after the last stop', async () => {
    const stream = createStream()
    const watched = watch(stream)
    const socket = await connect(stream)
    await until(() => watched.updates()[0])
    const seen = watched.frames.length

    // Hold the close so the aborted connection still reports itself ready:
    // only the abort itself may stop the pending publish.
    socket.holdClose = true
    // The throttled publish is still pending when the last subscription ends.
    socket.notify('notify_status_update', [
      { heater_bed: { temperature: 33 } },
      3,
    ])
    watched.stop()
    // Late traffic on the aborted connection must not reach the listener.
    socket.notify('notify_status_update', [
      { heater_bed: { temperature: 99 } },
      4,
    ])
    socket.notify('notify_gcode_response', ['late console line'])
    await sleep(DETAIL_MIN_INTERVAL_MS * 2)

    expect(watched.frames).toHaveLength(seen)
    expect(stream.active).toBe(false)

    // A later subscription must not inherit a frame from the aborted
    // connection.
    const revived = watch(stream)
    expect(revived.frames).toHaveLength(0)
  })

  it('caps the requests in flight and refuses the one over the cap', async () => {
    const stream = createStream()
    const watched = watch(stream)
    const socket = await connect(stream)
    await until(() => watched.updates()[0])
    // Let the start-up reads settle so the cap counts only live requests.
    await sleep(50)

    let accepted = 0
    let refusal: unknown
    const failures: unknown[] = []
    for (let index = 0; index < 32 && !refusal; index++) {
      const before = failures.length
      const pending = stream.request('server.history.list', { limit: 1 })
      pending.then(
        () => undefined,
        (error: unknown) => {
          failures.push(error)
        },
      )
      await sleep(0)
      if (failures.length > before) refusal = failures.at(-1)
      else accepted++
    }
    expect(refusal).toBeInstanceOf(MoonrakerRpcError)
    expect((refusal as MoonrakerRpcError).message).toBe('Moonraker unavailable')
    expect(accepted).toBe(16)
    expect(
      socket.methods().filter((method) => method === 'server.history.list'),
    ).toHaveLength(16)
  })

  it('rejects a request whose write fails and releases its slot', async () => {
    const stream = createStream()
    const watched = watch(stream)
    const socket = await connect(stream)
    await until(() => watched.updates()[0])

    socket.sendError = new Error('socket write failed')
    await expect(stream.request('server.history.list')).rejects.toThrow(
      MoonrakerRpcError,
    )
    socket.sendError = undefined

    // The refused request must not hold its slot in the cap.
    await expect(stream.request('server.info')).resolves.toMatchObject({
      klippy_state: 'ready',
    })
  })

  it('rejects the requests still pending when the connection closes', async () => {
    // A long request timeout keeps the answer away from the timeout path, so
    // only the close can settle these requests.
    const stream = createMoonrakerDetailStream({
      printerKey: KEY,
      origin: ORIGIN,
      limits: { ...limits, requestTimeoutMs: 10_000 },
    })
    const watched = watch(stream)
    const socket = await connect(stream)
    await until(() => watched.updates()[0])

    const pending = stream.request('server.history.list')
    socket.close()
    const outcome = await Promise.race([
      pending.then(
        () => 'resolved',
        (error: unknown) => error,
      ),
      sleep(1000).then(() => 'still-pending'),
    ])
    expect(outcome).toBeInstanceOf(MoonrakerRpcError)
  })

  it('ignores a metadata answer that belongs to an earlier file', async () => {
    const stream = createStream()
    const watched = watch(stream)
    const socket = await connect(stream)
    await until(() => watched.updates()[0])
    socket.hold('server.files.metadata')

    socket.notify('notify_status_update', [
      { print_stats: { filename: 'first.gcode' } },
      2,
    ])
    await until(
      () => (socket.awaiting.get('server.files.metadata')?.length ?? 0) >= 1,
    )
    socket.notify('notify_status_update', [
      { print_stats: { filename: 'second.gcode' } },
      3,
    ])
    await until(
      () => (socket.awaiting.get('server.files.metadata')?.length ?? 0) >= 2,
    )

    // The stale answer arrives after the newer file took over.
    socket.answer(
      'server.files.metadata',
      { estimated_time: 999, filament_total: 999 },
      0,
    )
    await sleep(DETAIL_MIN_INTERVAL_MS * 2)
    expect(
      watched
        .updates()
        .some((frame) => printOf(frame).estimatedSeconds === 999),
    ).toBe(false)

    socket.answer('server.files.metadata', { estimated_time: 42 }, 0)
    await until(() =>
      watched.updates().some((frame) => printOf(frame).estimatedSeconds === 42),
    )
    expect(
      watched.updates().some((frame) => printOf(frame).filamentTotalMm === 999),
    ).toBe(false)
  })

  it('keeps the newest power reading when an older answer lands late', async () => {
    const stream = createStream()
    const watched = watch(stream)
    const socket = await connect(stream)
    await until(() => watched.updates()[0])
    socket.hold('machine.device_power.devices')

    socket.notify('notify_power_changed', [])
    socket.notify('notify_power_changed', [])
    await until(
      () =>
        (socket.awaiting.get('machine.device_power.devices')?.length ?? 0) >= 2,
    )

    const devices = (status: string) => ({
      devices: [{ device: 'relay', status, locked_while_printing: false }],
    })
    // The newest read answers first; the older one lands afterwards.
    socket.answer('machine.device_power.devices', devices('on'), 1)
    await until(() =>
      watched.updates().some((frame) => powerOf(frame)[0]?.status === 'on'),
    )

    socket.answer('machine.device_power.devices', devices('off'), 0)
    await sleep(DETAIL_MIN_INTERVAL_MS * 2)
    expect(
      watched.updates().some((frame) => powerOf(frame)[0]?.status === 'off'),
    ).toBe(false)
  })

  it('bounds the console output of one notification', async () => {
    const stream = createStream()
    const watched = watch(stream)
    const socket = await connect(stream)
    await until(() => watched.updates()[0])

    const lines = Array.from({ length: 300 }, (_, index) => `line ${index}`)
    socket.notify('notify_gcode_response', [lines.join('\n')])

    const frames = watched.console()
    expect(frames).toHaveLength(4)
    for (const frame of frames)
      expect(frame.lines?.length).toBeLessThanOrEqual(64)
    expect(frames.flatMap((frame) => frame.lines ?? [])).toHaveLength(256)
    for (const frame of frames)
      expect(PrinterDetailStreamGcodeResponse.safeParse(frame).success).toBe(
        true,
      )
  })

  it('truncates an over-long console line to the frame limit', async () => {
    const stream = createStream()
    const watched = watch(stream)
    const socket = await connect(stream)
    await until(() => watched.updates()[0])

    socket.notify('notify_gcode_response', ['x'.repeat(5000)])
    const frames = watched.console()
    expect(frames).toHaveLength(1)
    expect(frames[0]?.lines?.[0]).toHaveLength(2048)
    expect(PrinterDetailStreamGcodeResponse.safeParse(frames[0]).success).toBe(
      true,
    )
  })

  it('keeps the update rate inside the frame window', async () => {
    const stream = createStream()
    const watched = watch(stream)
    const socket = await connect(stream)
    await until(() => watched.updates()[0])

    const stamps: number[] = []
    const stop = stream.subscribe((frame) => {
      const update = frame as Frame
      if (update.t === 'detail.update') stamps.push(performance.now())
    })
    stops.push(stop)

    for (let index = 0; index < 20; index++) {
      socket.notify('notify_status_update', [
        { heater_bed: { temperature: 20 + index } },
        10 + index,
      ])
      await sleep(10)
    }
    await until(() => stamps.length >= 2)
    await sleep(DETAIL_MIN_INTERVAL_MS)
    for (let index = 1; index < stamps.length; index++)
      expect(stamps[index]! - stamps[index - 1]!).toBeGreaterThanOrEqual(
        DETAIL_MIN_INTERVAL_MS - 15,
      )
  })

  it('uses the authenticated websocket url and never a plain one', async () => {
    harness.session = {
      getAuthHeaders: async () => ({ Authorization: 'Bearer test-token' }),
      getWebsocketUrl: async () =>
        'ws://printer.local:7125/websocket?token=oneshot-token',
    }
    const stream = createStream()
    watch(stream)
    const socket = await until(() => harness.sockets[0])
    expect(socket.extra).toEqual({
      allowSynchronousEvents: false,
      authenticatedUrl: 'ws://printer.local:7125/websocket?token=oneshot-token',
    })
    expect(socket.origin).toBe(ORIGIN)
  })

  it('opens a plain read-only connection without a session', async () => {
    const stream = createStream()
    watch(stream)
    const socket = await until(() => harness.sockets[0])
    expect(socket.extra).toEqual({ allowSynchronousEvents: false })
    expect(socket.extra).not.toHaveProperty('authenticatedUrl')
  })

  it('only ever sends read-only calls over the detail connection', async () => {
    const stream = createStream()
    const watched = watch(stream)
    const socket = await connect(stream)
    await until(() => watched.updates()[0])
    const seen = watched.updates().length
    socket.notify('notify_power_changed', [])
    await until(() => watched.updates().length > seen)
    for (const method of socket.methods())
      expect(READ_ONLY_METHODS.has(method)).toBe(true)
  })
})
