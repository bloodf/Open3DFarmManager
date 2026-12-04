// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import { createPrinterBindingRegistry } from '../../packages/connector/src/control/printer-binding.ts'
import {
  TIMELAPSE_COMPONENT_MARKER,
  TIMELAPSE_MAX_FILES,
  TimelapseRefused,
  parseTimelapseOp,
  parseTimelapseStatus,
  refuseTimelapseOp,
  timelapseMarkers,
  timelapseReplyAccepted,
  timelapseStatusWire,
  timelapseSupported,
} from '../../packages/connector/src/moonraker/control-timelapse.ts'
import { openFixedMoonrakerPause } from '../../packages/connector/src/moonraker/pause-driver.ts'

type Frame = { id: number; method: string; params?: unknown }
type Answer = { result: unknown } | { error: unknown }

/** In-process stand-in for `ws`: nothing connects or listens. */
const wire = vi.hoisted(() => ({
  sent: [] as Frame[],
  answer: (_frame: Frame): Answer => ({ result: 'ok' }),
}))

vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events')
  class FakeSocket extends EventEmitter {
    static OPEN = 1
    readyState = 1
    bufferedAmount = 0
    constructor() {
      super()
      queueMicrotask(() => this.emit('open'))
    }
    send(data: string, _options: unknown, done: (error?: Error) => void) {
      const frame = JSON.parse(data) as Frame
      wire.sent.push(frame)
      const reply = { jsonrpc: '2.0', id: frame.id, ...wire.answer(frame) }
      queueMicrotask(() => {
        done()
        this.emit('message', Buffer.from(JSON.stringify(reply)), false)
      })
    }
    terminate() {
      if (this.readyState !== 1) return
      this.readyState = 3
      queueMicrotask(() => this.emit('close'))
    }
  }
  return { default: FakeSocket }
})

const render = { op: 'render' } as const
const remove = { op: 'delete', file: 'a.mp4' } as const

const refusal = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(TimelapseRefused)
    return (error as TimelapseRefused).refusal
  }
  return undefined
}

describe('timelapse support detection boundaries', () => {
  it.each([
    undefined,
    null,
    [],
    {},
    { components: null },
    { components: 'timelapse' },
    { components: ['timelapse', 1] },
    { components: ['Timelapse', 'timelapse '] },
    { components: [...Array(512).fill('x'), 'timelapse'] },
  ])('adds no marker for %j', (reply) => {
    expect(timelapseMarkers(reply)).toEqual([])
  })

  it('reads a component list at its bound', () => {
    expect(
      timelapseMarkers({ components: [...Array(511).fill('x'), 'timelapse'] }),
    ).toEqual([TIMELAPSE_COMPONENT_MARKER])
  })

  it('needs the exact marker, not a look-alike object', () => {
    for (const objects of [
      [],
      ['timelapse'],
      ['gcode_macro TIMELAPSE_RENDER'],
      [`${TIMELAPSE_COMPONENT_MARKER} `],
    ])
      expect(timelapseSupported(objects)).toBe(false)
  })
})

describe('timelapse argument boundaries', () => {
  it('keeps the longest file name inside the timelapse root', () => {
    const file = 'x'.repeat(255)
    expect(parseTimelapseOp({ op: 'delete', file }).call).toEqual({
      method: 'server.files.delete_file',
      params: { path: `timelapse/${file}` },
    })
  })

  it.each([
    undefined,
    null,
    'render',
    [render],
    { op: 'Render' },
    { op: 'delete', file: null },
    { op: 'delete', file: ['a.mp4'] },
    { op: 'delete', file: '.' },
    { op: 'delete', file: '/etc/passwd' },
    { op: 'delete', file: 'a\0.mp4' },
    { op: 'delete', file: 'a\x7f.mp4' },
  ])('refuses %j as invalid', (args) => {
    expect(refusal(() => parseTimelapseOp(args))).toBe('invalid-command')
  })

  it('reads only what each operation depends on', () => {
    expect(JSON.parse(timelapseStatusWire(11, render))).toEqual({
      jsonrpc: '2.0',
      id: 11,
      method: 'server.timelapse.get_settings',
    })
    expect(JSON.parse(timelapseStatusWire(11, remove))).toEqual({
      jsonrpc: '2.0',
      id: 11,
      method: 'server.files.list',
      params: { root: 'timelapse' },
    })
  })
})

describe('timelapse state boundaries', () => {
  it.each([
    undefined,
    null,
    [],
    'ok',
    { rendering: null },
    { rendering: 'false' },
    { rendering: 0 },
  ])('treats render settings %j as unknown state', (reply) => {
    expect(refusal(() => parseTimelapseStatus(render, reply))).toBe('state')
  })

  it.each([
    undefined,
    null,
    {},
    { files: [{ path: 'a.mp4' }] },
    ['a.mp4'],
    [{}],
    [{ path: '' }],
    [{ path: 1 }],
    [{ path: 'x'.repeat(513) }],
    [{ path: 'a.mp4' }, {}],
  ])('treats listing %j as unknown state', (reply) => {
    expect(refusal(() => parseTimelapseStatus(remove, reply))).toBe('state')
  })

  it('refuses a listing over the file bound instead of truncating it', () => {
    const listing = (count: number) => [
      { path: 'a.mp4' },
      ...Array.from({ length: count - 1 }, (_, i) => ({ path: `${i}.mp4` })),
    ]
    const full = parseTimelapseStatus(remove, listing(TIMELAPSE_MAX_FILES))
    expect(() => refuseTimelapseOp(remove, full)).not.toThrow()
    expect(
      refusal(() =>
        parseTimelapseStatus(remove, listing(TIMELAPSE_MAX_FILES + 1)),
      ),
    ).toBe('state')
  })

  it('deletes only on an exact match in a status of the right kind', () => {
    const status = parseTimelapseStatus(remove, [
      { path: 'A.mp4' },
      { path: 'old/a.mp4' },
      { path: 'a.mp4.jpg' },
    ])
    expect(refusal(() => refuseTimelapseOp(remove, status))).toBe('state')
    expect(refusal(() => refuseTimelapseOp(remove, undefined))).toBe('state')
    expect(
      refusal(() =>
        refuseTimelapseOp(remove, parseTimelapseStatus(render, {})),
      ),
    ).toBe('state')
  })

  it.each([
    undefined,
    null,
    '',
    'OK',
    {},
    { status: 'skipped' },
    { status: 'error' },
    { action: 'create_dir' },
  ])('does not take %j as an acknowledgement', (reply) => {
    expect(timelapseReplyAccepted(render, reply)).toBe(false)
    expect(timelapseReplyAccepted(remove, reply)).toBe(false)
  })

  it('does not accept one operation’s reply for the other', () => {
    expect(timelapseReplyAccepted(render, { status: 'started' })).toBe(true)
    expect(timelapseReplyAccepted(remove, { status: 'started' })).toBe(false)
    expect(timelapseReplyAccepted(render, { action: 'delete_file' })).toBe(
      false,
    )
  })
})

const limits = {
  maxMessageBytes: 4096,
  connectTimeoutMs: 500,
  requestTimeoutMs: 500,
  staleAfterMs: 2000,
  reconnectMinMs: 100,
  reconnectMaxMs: 100,
}
const origin = 'http://printer.invalid'
const ready = {
  eventtime: 1,
  status: { webhooks: { state: 'ready' }, print_stats: { state: 'standby' } },
}

/** One prepared driver attempt over the fake socket. */
async function attempt(
  args: Record<string, unknown>,
  answers: Record<string, Answer>,
  objects: readonly string[] = ['toolhead', TIMELAPSE_COMPONENT_MARKER],
) {
  wire.sent.length = 0
  wire.answer = ({ method }) =>
    method === 'printer.objects.query'
      ? { result: ready }
      : (answers[method] ?? { error: { code: -32601, message: 'unknown' } })
  const binding = createPrinterBindingRegistry({
    allowedOrigins: [origin],
  }).provision({
    assignment_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    printer_key: 'printer-timelapse',
    moonraker_origin: origin,
  })
  let monotonic = 0
  const owner = new AbortController()
  const fixed = openFixedMoonrakerPause({
    binding,
    allowedOrigins: [origin],
    limits,
    connectionGeneration: 1,
    clock: { monotonicNow: () => (monotonic += 1) },
    publish: () => {},
    signal: owner.signal,
    objects,
  })
  let guarded = 0
  const execute = () =>
    fixed.driver.execute!('timelapse', args, {
      binding,
      beforeSend: () => {
        guarded++
        return true
      },
      signal: owner.signal,
    }).then(
      () => undefined,
      (error: unknown) => error,
    )
  try {
    await fixed.prepare()
    const error = await execute()
    const again = await execute()
    return {
      error,
      again,
      guarded,
      methods: wire.sent.slice(1).map(({ method }) => method),
    }
  } finally {
    await fixed.close()
  }
}

const refusedAs = (error: unknown) =>
  error instanceof DriverRefusalError ? error.refusal : undefined

const settings = 'server.timelapse.get_settings'
const list = 'server.files.list'
const renderCall = 'server.timelapse.render'
const deleteCall = 'server.files.delete_file'

describe('timelapse requests sent by the Moonraker driver', () => {
  it.each([render, remove])(
    'sends nothing for $op without the plugin',
    async (args) => {
      const result = await attempt(args, {}, ['toolhead'])
      expect(refusedAs(result.error)).toBe('unsupported-action')
      expect(result).toMatchObject({ guarded: 0, methods: [] })
    },
  )

  it('sends nothing for invalid arguments', async () => {
    const result = await attempt({ op: 'delete', file: '../a.gcode' }, {})
    expect(refusedAs(result.error)).toBe('invalid-command')
    expect(result).toMatchObject({ guarded: 0, methods: [] })
  })

  it.each([
    ['an RPC error', render, settings, { error: { code: 404 } }],
    ['a malformed flag', render, settings, { result: { rendering: 'no' } }],
    ['a running render', render, settings, { result: { rendering: true } }],
    ['an RPC error', remove, list, { error: { code: 404 } }],
    ['a malformed listing', remove, list, { result: { path: 'a.mp4' } }],
    ['no such video', remove, list, { result: [{ path: 'b.mp4' }] }],
  ])(
    'stops after the read on %s (%j)',
    async (_name, args, method, answer: Answer) => {
      const result = await attempt(args, { [method]: answer })
      expect(refusedAs(result.error)).toBe('state')
      expect(result).toMatchObject({ guarded: 0, methods: [method] })
    },
  )

  it.each([
    [render, settings, { rendering: false }, renderCall, { status: 'skipped' }],
    [remove, list, [{ path: 'a.mp4' }], deleteCall, { status: 'success' }],
  ])(
    'never repeats an uncertain %j',
    async (args, read, state, write, reply) => {
      const result = await attempt(args, {
        [read]: { result: state },
        [write]: { result: reply },
      })
      // An unknown outcome is not a refusal: the write did leave.
      expect(result.error).toBeInstanceOf(Error)
      expect(refusedAs(result.error)).toBeUndefined()
      expect(result.again).toBeInstanceOf(Error)
      expect(result).toMatchObject({ guarded: 1, methods: [read, write] })
    },
  )
})
