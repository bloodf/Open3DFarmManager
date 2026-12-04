// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests for the U1 fan port (packages/connector/src/moonraker/orca-u1-fans.ts,
// ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee).
// Every fixture here is made up and in-process: the real driver, the real
// object detection and the real router run against a fake `ws` transport, so
// nothing listens, nothing is simulated and no printer, service or network is
// reached.
import { afterEach, describe, expect, it } from 'vitest'
import { beforeEach, vi } from 'vitest'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import { createPrinterBindingRegistry } from '../../packages/connector/src/control/printer-binding.ts'
import { buildMoonrakerCommand } from '../../packages/connector/src/moonraker/commands.ts'
import {
  detectMoonrakerObjects,
  moonrakerControls,
} from '../../packages/connector/src/moonraker/control-support.ts'
import { normalizeMoonrakerSnapshot } from '../../packages/connector/src/moonraker/normalize.ts'
import {
  U1_FAN_OBJECTS,
  u1AuxFanSpeed,
  u1FanCommand,
} from '../../packages/connector/src/moonraker/orca-u1-fans.ts'
import type { ValidatedMoonrakerSnapshot } from '../../packages/connector/src/moonraker/parse.ts'
import { openFixedMoonrakerPause } from '../../packages/connector/src/moonraker/pause-driver.ts'
import {
  SNAPMAKER_U1_MARKER,
  SnapmakerU1CommandRefused,
  snapmakerU1Controls,
} from '../../packages/connector/src/moonraker/u1-marker.ts'
import { declareSnapmakerU1Printers } from '../../packages/connector/src/moonraker/u1-tools.ts'
import { createPauseDriverRouter } from '../../packages/connector/src/runtime/pause-driver-router.ts'
import type { ExtendedControlAction } from '../../packages/farm-protocol/src/control-actions.ts'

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
}

type Responder = (request: FakeRequest, socket: FakeSocket) => void

const harness = vi.hoisted(() => ({
  sockets: [] as FakeSocket[],
  onRequest: null as Responder | null,
}))

/**
 * A fake transport that records every frame the driver, the object detection
 * and the router write, and never opens a socket. The modules under test build
 * their own `ws` client, so the mock replaces that module for this file only.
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
    terminate() {
      if (this.terminated) return
      this.terminated = true
      this.readyState = FakeWebSocket.CLOSED
      queueMicrotask(() => this.emit('close'))
    }
  }
  return { default: FakeWebSocket, WebSocket: FakeWebSocket }
})

const withdrawals: (() => void)[] = []
beforeEach(() => {
  harness.sockets.length = 0
  harness.onRequest = null
})
afterEach(() => {
  for (const withdraw of withdrawals.splice(0)) withdraw()
})

const U1_OBJECTS = [
  'webhooks',
  'print_stats',
  'virtual_sdcard',
  'toolhead',
  'extruder',
  'extruder1',
  'heater_bed',
  'fan',
  'fan_generic cavity_fan',
]
const DECLARED = [...U1_OBJECTS, SNAPMAKER_U1_MARKER]

const refusal = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return error
  }
  return undefined
}

/** Python 3 round(255 * p / 100), computed independently with exact halves. */
function pythonRound255(percent: number): number {
  const doubled = (2 * 255 * percent) / 100 // integer when the value is x.5
  const floor = Math.floor((255 * percent) / 100)
  const exactHalf = Number.isInteger(doubled) && doubled % 2 === 1
  if (!exactHalf) return Math.round((255 * percent) / 100)
  return floor % 2 === 0 ? floor : floor + 1
}

describe('ported fan_command', () => {
  it('writes the exact part and aux lines of the pinned source', () => {
    expect(u1FanCommand('part', 0)).toBe('M106 S0')
    expect(u1FanCommand('part', 100)).toBe('M106 S255')
    expect(u1FanCommand('part', 40)).toBe('M106 S102')
    expect(u1FanCommand('aux', 0)).toBe(
      'SET_FAN_SPEED FAN=cavity_fan SPEED=0.00',
    )
    expect(u1FanCommand('aux', 5)).toBe(
      'SET_FAN_SPEED FAN=cavity_fan SPEED=0.05',
    )
    expect(u1FanCommand('aux', 55)).toBe(
      'SET_FAN_SPEED FAN=cavity_fan SPEED=0.55',
    )
    expect(u1FanCommand('aux', 100)).toBe(
      'SET_FAN_SPEED FAN=cavity_fan SPEED=1.00',
    )
  })

  it('rounds exact halves to even like Python round()', () => {
    // 255 * p / 100 is an exact half for p = 10, 30, 50, 70, 90.
    expect(u1FanCommand('part', 10)).toBe('M106 S26') // 25.5
    expect(u1FanCommand('part', 30)).toBe('M106 S76') // 76.5, not 77
    expect(u1FanCommand('part', 50)).toBe('M106 S128') // 127.5
    expect(u1FanCommand('part', 70)).toBe('M106 S178') // 178.5, not 179
    expect(u1FanCommand('part', 90)).toBe('M106 S230') // 229.5
    for (let percent = 0; percent <= 100; percent++) {
      expect(u1FanCommand('part', percent)).toBe(
        `M106 S${pythonRound255(percent)}`,
      )
      const hundredths = String(percent % 100).padStart(2, '0')
      expect(u1FanCommand('aux', percent)).toBe(
        `SET_FAN_SPEED FAN=cavity_fan SPEED=${Math.floor(percent / 100)}.${hundredths}`,
      )
    }
  })

  it('takes no other fan and no non-integer or out-of-range percent', () => {
    for (const fan of [
      'chamber',
      'cavity_fan',
      'exhaust',
      'Part',
      '',
      undefined,
    ])
      expect(u1FanCommand(fan, 50)).toBeUndefined()
    for (const percent of [
      -1,
      101,
      50.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      '50',
      true,
      null,
      undefined,
    ]) {
      expect(u1FanCommand('part', percent)).toBeUndefined()
      expect(u1FanCommand('aux', percent)).toBeUndefined()
    }
  })

  it('reads the aux speed only from a finite cavity_fan speed', () => {
    expect(U1_FAN_OBJECTS).toEqual({
      part: 'fan',
      aux: 'fan_generic cavity_fan',
    })
    expect(u1AuxFanSpeed({ 'fan_generic cavity_fan': { speed: 0.42 } })).toBe(
      0.42,
    )
    for (const value of [
      undefined,
      null,
      [],
      { speed: 'x' },
      { speed: null },
      { speed: Number.NaN },
      {},
    ])
      expect(u1AuxFanSpeed({ 'fan_generic cavity_fan': value })).toBeUndefined()
    expect(u1AuxFanSpeed({ 'fan_generic aux': { speed: 0.5 } })).toBeUndefined()
  })
})

describe('U1 set_fan admission in the builder', () => {
  it('builds one exact script for an explicit part or aux percent', () => {
    expect(
      buildMoonrakerCommand('set_fan', { fan: 'part', percent: 30 }, DECLARED),
    ).toEqual({
      method: 'printer.gcode.script',
      params: { script: 'M106 S76' },
    })
    expect(
      buildMoonrakerCommand('set_fan', { percent: 30, fan: 'aux' }, DECLARED),
    ).toEqual({
      method: 'printer.gcode.script',
      params: { script: 'SET_FAN_SPEED FAN=cavity_fan SPEED=0.30' },
    })
  })

  it('refuses shortcuts, other names, missing or malformed values with the U1 refusal', () => {
    for (const args of [
      {},
      { on: true },
      { fan: 'part', on: true },
      { fan: 'part' },
      { percent: 50 },
      { fan: 'part', percent: 50, on: true },
      { fan: 'part', percent: 50, extra: 1 },
      { fan: 'chamber', percent: 50 },
      { fan: 'cavity_fan', percent: 50 },
      { fan: 'exhaust', percent: 50 },
      { fan: 'aux', percent: 50.5 },
      { fan: 'aux', percent: 101 },
      { fan: 'aux', percent: -1 },
      { fan: 'part', percent: '50' },
      { fan: 'part', percent: Number.NaN },
      { fan: 'part', percent: null },
      { fan: 'part', percent: true },
    ]) {
      const error = refusal(() =>
        buildMoonrakerCommand('set_fan', args, DECLARED),
      )
      expect(error, JSON.stringify(args)).toBeInstanceOf(
        SnapmakerU1CommandRefused,
      )
      expect(error).toMatchObject({ refusal: 'unsupported-action' })
    }
  })

  it('refuses when the U1 does not list the fan object', () => {
    for (const missing of ['fan', 'fan_generic cavity_fan']) {
      const objects = DECLARED.filter((object) => object !== missing)
      for (const fan of ['part', 'aux']) {
        const error = refusal(() =>
          buildMoonrakerCommand('set_fan', { fan, percent: 20 }, objects),
        )
        expect(error).toBeInstanceOf(SnapmakerU1CommandRefused)
      }
    }
  })

  it('leaves other printers on the generic fan path', () => {
    const generic = ['fan', 'fan_generic cavity_fan', 'fan_generic aux']
    expect(
      buildMoonrakerCommand('set_fan', { fan: 'part', percent: 30 }, generic),
    ).toEqual({
      method: 'printer.gcode.script',
      params: { script: 'M106 S77' },
    })
    expect(
      buildMoonrakerCommand('set_fan', { fan: 'aux', percent: 30 }, generic),
    ).toEqual({
      method: 'printer.gcode.script',
      params: { script: 'SET_FAN_SPEED FAN=aux SPEED=0.3' },
    })
    expect(
      buildMoonrakerCommand('set_fan', { fan: 'part', on: true }, generic),
    ).toEqual({
      method: 'printer.gcode.script',
      params: { script: 'M106 S255' },
    })
  })
})

describe('U1 set_fan capability', () => {
  it('is advertised only when both U1 fan objects are listed', () => {
    expect(snapmakerU1Controls(U1_OBJECTS)).toContain('set_fan')
    expect(moonrakerControls(DECLARED)).toContain('set_fan')
    for (const missing of ['fan', 'fan_generic cavity_fan']) {
      const objects = DECLARED.filter((object) => object !== missing)
      expect(snapmakerU1Controls(objects)).not.toContain('set_fan')
      expect(moonrakerControls(objects)).not.toContain('set_fan')
    }
    expect(snapmakerU1Controls(undefined)).toEqual([])
    // A printer that is not a U1 keeps the generic capability.
    expect(moonrakerControls(['fan', 'gcode'])).toContain('set_fan')
  })
})

describe('U1 aux fan observation', () => {
  const snapshot = (status: Record<string, unknown>) =>
    ({
      eventtime: 1,
      status: {
        webhooks: { state: 'ready' },
        print_stats: { state: 'standby' },
        virtual_sdcard: { progress: 0 },
        ...status,
      },
    }) as unknown as ValidatedMoonrakerSnapshot
  const context = (printerKey: string) => ({ printerKey, observedAt: 1 })

  it('projects cavity_fan into fans.aux for a declared U1 only', () => {
    withdrawals.push(
      declareSnapmakerU1Printers([{ printerKey: 'u1', model: 'Snapmaker U1' }]),
    )
    const status = {
      fan: { speed: 0.4 },
      'fan_generic cavity_fan': { speed: 0.42 },
    }
    expect(
      normalizeMoonrakerSnapshot(snapshot(status), context('u1')).printer.fans,
    ).toEqual({ part: 40, aux: 42 })
    expect(
      normalizeMoonrakerSnapshot(snapshot(status), context('other')).printer
        .fans,
    ).toEqual({ part: 40 })
  })

  it('keeps unknown or malformed cavity_fan speeds unknown', () => {
    withdrawals.push(
      declareSnapmakerU1Printers([{ printerKey: 'u1', model: 'Snapmaker U1' }]),
    )
    for (const value of [{ speed: 'x' }, { speed: null }, {}, null, []]) {
      const fans = normalizeMoonrakerSnapshot(
        snapshot({ 'fan_generic cavity_fan': value }),
        context('u1'),
      ).printer.fans
      expect(fans?.aux, JSON.stringify(value)).toBeUndefined()
    }
    expect(
      normalizeMoonrakerSnapshot(
        snapshot({ 'fan_generic cavity_fan': { speed: 1.7 } }),
        context('u1'),
      ).printer.fans,
    ).toEqual({ aux: 100 })
  })
})

describe('U1 set_fan through the Moonraker driver', () => {
  const limits = {
    maxMessageBytes: 4096,
    connectTimeoutMs: 1000,
    requestTimeoutMs: 1000,
    staleAfterMs: 2000,
    reconnectMinMs: 100,
    reconnectMaxMs: 100,
  }
  let monotonic = 0
  const clock = { monotonicNow: () => (monotonic += 0.001) }

  // No listener exists on this origin: the fake transport above answers it.
  const origin = 'http://127.0.0.1:7125'
  let eventtime = 0
  // A scenario may override the print state the fixture starts in.
  let override: string | undefined

  /**
   * In-process stand-in for the former loopback fixture, with the same call
   * shape: it opens no listener and no socket, and the fake `ws` transport
   * above answers every frame. `gcodeScripts` records what reached the printer.
   */
  async function pauseFixture(
    input: { initialState?: string; objects?: readonly string[] } = {},
  ) {
    const objects = input.objects ?? U1_OBJECTS
    const gcodeScripts: string[] = []
    harness.onRequest = (request, socket) => {
      if (request.method === 'printer.objects.list') {
        socket.reply({ objects }, request.id)
        return
      }
      if (request.method === 'server.info') {
        socket.reply({ components: [] }, request.id)
        return
      }
      if (request.method === 'printer.objects.query') {
        const asked = request.params?.objects ?? {}
        const status: Record<string, unknown> = {}
        if (asked.webhooks) status.webhooks = { state: 'ready' }
        if (asked.print_stats)
          status.print_stats = {
            state: override ?? input.initialState ?? 'standby',
          }
        socket.reply({ eventtime: ++eventtime, status }, request.id)
        return
      }
      if (request.method === 'printer.gcode.script') {
        const script = request.params?.script
        if (typeof script === 'string') gcodeScripts.push(script)
        socket.reply('ok', request.id)
        return
      }
      socket.reply('ok', request.id)
    }
    return {
      origin,
      gcodeScripts,
      async close() {
        harness.onRequest = null
      },
    }
  }

  /** The same attempt against a printer already in `state`. */
  async function attemptIn(args: Record<string, unknown>, state: string) {
    override = state
    try {
      return await attempt(args)
    } finally {
      override = undefined
    }
  }

  async function u1Driver() {
    const remote = await pauseFixture({
      initialState: 'paused',
      objects: U1_OBJECTS,
    })
    withdrawals.push(
      declareSnapmakerU1Printers([{ printerKey: 'u1', model: 'Snapmaker U1' }]),
    )
    const binding = createPrinterBindingRegistry({
      allowedOrigins: [remote.origin],
    }).provision({
      assignment_id: crypto.randomUUID(),
      farm_id: crypto.randomUUID(),
      agent_id: crypto.randomUUID(),
      printer_key: 'u1',
      moonraker_origin: remote.origin,
    })
    const objects = await detectMoonrakerObjects({
      binding,
      allowedOrigins: [remote.origin],
      limits,
      signal: new AbortController().signal,
    })
    return { remote, binding, objects }
  }

  async function attempt(args: Record<string, unknown>) {
    const { remote, binding, objects } = await u1Driver()
    const owner = new AbortController()
    let sends = 0
    const fixed = openFixedMoonrakerPause({
      binding,
      allowedOrigins: [remote.origin],
      limits,
      connectionGeneration: 1,
      clock,
      publish: () => {},
      signal: owner.signal,
      objects,
    })
    try {
      await fixed.prepare()
      const outcome = await fixed.driver.execute!('set_fan', args, {
        binding,
        beforeSend: () => {
          sends++
          return true
        },
        signal: owner.signal,
      } as never).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      )
      return { outcome, sends, scripts: [...remote.gcodeScripts], objects }
    } finally {
      owner.abort()
      await fixed.close()
      await remote.close()
    }
  }

  it('detects the U1 marker and sends the exact ported line once', async () => {
    // An explicit idle printer: the U1 fan port writes only on fresh idle
    // evidence, and the fixture's own initial state is a paused job.
    const aux = await attemptIn({ fan: 'aux', percent: 30 }, 'standby')
    expect(aux.objects).toContain(SNAPMAKER_U1_MARKER)
    expect(aux.outcome.ok).toBe(true)
    expect(aux.sends).toBe(1)
    expect(aux.scripts).toEqual(['SET_FAN_SPEED FAN=cavity_fan SPEED=0.30'])

    const part = await attemptIn({ fan: 'part', percent: 70 }, 'standby')
    expect(part.outcome.ok).toBe(true)
    expect(part.scripts).toEqual(['M106 S178'])
  })

  it('refuses before transport and never retries', async () => {
    for (const args of [
      { fan: 'chamber', percent: 30 },
      { fan: 'part', on: true },
      { fan: 'aux', percent: 30.5 },
    ]) {
      const result = await attempt(args)
      expect(result.outcome.ok, JSON.stringify(args)).toBe(false)
      if (!result.outcome.ok)
        expect(result.outcome.error).toBeInstanceOf(SnapmakerU1CommandRefused)
      expect(result.sends).toBe(0)
      expect(result.scripts).toEqual([])
    }
  })

  it('refuses a paused U1 fan write, writing nothing', async () => {
    for (const args of [
      { fan: 'aux', percent: 30 },
      { fan: 'part', percent: 70 },
    ]) {
      const result = await attempt(args)
      expect(result.outcome.ok, JSON.stringify(args)).toBe(false)
      if (!result.outcome.ok) {
        expect(result.outcome.error).toBeInstanceOf(DriverRefusalError)
        expect(result.outcome.error).toMatchObject({ refusal: 'state' })
      }
      expect(result.sends).toBe(0)
      expect(result.scripts).toEqual([])
    }
  })

  it('advertises set_fan through the router for a declared U1', async () => {
    const { remote, binding } = await u1Driver()
    const router = createPauseDriverRouter({
      allowedOrigins: [remote.origin],
      limits,
      clock,
      observe: () => false,
    })
    try {
      await router.detect(binding)
      const controls = (
        router as unknown as {
          controls(binding: unknown): readonly ExtendedControlAction[]
        }
      ).controls(binding)
      expect(controls).toContain('set_fan')
    } finally {
      await router.closeAttempt(binding)
      await remote.close()
    }
  })
})
