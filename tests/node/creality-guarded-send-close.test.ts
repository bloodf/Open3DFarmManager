import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import WebSocket from 'ws'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import { createJournalLifetime } from '../../packages/connector/src/control/journal-lifetime.ts'
import type { ControlObservation } from '../../packages/connector/src/control/pause-dispatcher.ts'
import { provisionCrealityPrinter } from '../../packages/connector/src/control/printer-binding.ts'
import { openFixedCrealityControl } from '../../packages/connector/src/creality/control-driver.ts'
import type { ExtendedControlAction } from '../../packages/farm-protocol/src/control-actions.ts'

class FakeSocket extends EventEmitter {
  readyState: WebSocket['readyState'] = WebSocket.OPEN
  readonly frames: string[] = []
  readonly callbacks: ((error?: Error) => void)[] = []
  delayWrites = false
  delayClose = false
  closeError: Error | undefined
  terminations = 0

  send(bytes: string, callback: (error?: Error) => void) {
    assert.equal(this.readyState, WebSocket.OPEN)
    assert.ok(typeof bytes === 'string' && typeof callback === 'function')
    this.frames.push(bytes)
    if (this.delayWrites) this.callbacks.push(callback)
    else callback()
  }

  terminate() {
    this.terminations++
    if (this.closeError) throw this.closeError
    this.readyState = WebSocket.CLOSING
    if (!this.delayClose) this.finishClose()
  }

  finishClose() {
    if (this.readyState === WebSocket.CLOSED) return
    this.readyState = WebSocket.CLOSED
    this.emit('close')
  }

  finishWrites(error?: Error) {
    for (const callback of this.callbacks.splice(0)) callback(error)
  }
}

const assignment = {
  assignment_id: randomUUID(),
  farm_id: randomUUID(),
  agent_id: randomUUID(),
  printer_key: 'creality',
}
const identity = {
  journal: 'creality-journal',
  epoch: 'creality-epoch',
  attempt: 'creality-command',
  printer: 'creality',
}

function fixture(
  t: TestContext,
  options: {
    cfsFeed?: boolean
    resolveEndpoint?: NonNullable<
      Parameters<typeof openFixedCrealityControl>[0]['resolveEndpoint']
    >
  } = {},
) {
  const binding = provisionCrealityPrinter(assignment, {
    printerKey: 'creality',
    host: '127.0.0.1',
    port: 9999,
    cfsFeed: options.cfsFeed ?? true,
  })
  const socket = new FakeSocket()
  const observations: (ControlObservation | null)[] = []
  const controller = new AbortController()
  const request = { binding, signal: controller.signal }
  let now = 0
  let inHandoff = false
  let dialed = false
  const retired = Promise.withResolvers<void>()
  const guard = createJournalLifetime({}, retired.resolve)
  const writer = guard.register(identity, {
    cancel: () => controller.abort(),
    close: () => attempt.close(),
  })
  const attempt = openFixedCrealityControl({
    ...request,
    ...options,
    connectionGeneration: 7,
    clock: {
      monotonicNow() {
        assert.equal(inHandoff, false, 'clock callback in final handoff')
        return now
      },
    },
    publish: (observation) => observations.push(observation),
    connectCreality(url) {
      assert.equal(url, 'ws://127.0.0.1:9999')
      dialed = true
      return socket
    },
  })
  t.after(async () => {
    socket.delayClose = false
    socket.finishWrites()
    if (socket.readyState === WebSocket.CLOSING || socket.closeError)
      socket.finishClose()
    const drain = guard.revokeAndDrain()
    if (socket.closeError) await assert.rejects(drain, socket.closeError)
    else await drain
  })

  function report(data: object) {
    now += 10
    socket.emit('message', Buffer.from(JSON.stringify(data)), false)
  }
  return {
    attempt,
    request,
    guard,
    writer,
    socket,
    observations,
    retired: retired.promise,
    dialed: () => dialed,
    report,
    async prepare(initial: object) {
      const ready = guard.retain(writer, attempt.prepare)
      await setImmediate()
      assert.equal(dialed, true)
      report(initial)
      await ready
    },
    handoff(send: () => undefined) {
      const permit = guard.issuePermit(writer)
      inHandoff = true
      try {
        guard.handoff(writer, permit, send)
      } finally {
        inHandoff = false
      }
    },
  }
}

// Pin the wire values independently of the builders. Stock frames use the Orca
// and maker references in docs/protocols/creality-commands.md. The CFS fixture
// follows creality-speed-cfs.test.ts, including ascending unit-to-tray mapping.
const set = (params: object) => JSON.stringify({ method: 'set', params })
const slotsRead = '{"method":"get","params":{"boxsInfo":1}}'
const boxsInfo = {
  materialBoxs: [
    { id: 2, type: 0, materials: [{ id: 1, type: 'PLA' }] },
    { id: 1, type: 0, materials: [{ id: 2, type: 'ABS', selected: 1 }] },
  ],
}
const initial = {
  state: 1,
  model: 'F008',
  speedMode: 0,
  curFeedratePct: 80,
  feedState: 0,
}

const commands: {
  action: ExtendedControlAction
  args: Record<string, unknown>
  params: object[]
  response?: object
  state?: ControlObservation['printState']
  effect?: ControlObservation['effect']
  readsSlots?: boolean
}[] = [
  {
    action: 'pause',
    args: {},
    params: [{ pause: 1 }],
    response: { state: 5 },
    state: 'paused',
  },
  { action: 'resume', args: {}, params: [{ pause: 0 }] },
  {
    action: 'cancel',
    args: {},
    params: [{ stop: 1 }],
    response: { state: 0 },
    state: 'cancelled',
  },
  {
    action: 'set_temperature',
    args: { heater: 'bed', target_c: 60 },
    params: [{ bedTempControl: { num: 0, val: 60 } }],
  },
  {
    action: 'set_fan',
    args: { fan: 'aux', percent: 80 },
    params: [{ fanAuxiliary: 1 }],
  },
  {
    action: 'home',
    args: { axes: ['z', 'y', 'x'] },
    params: [{ autohome: 'X Y Z' }],
  },
  { action: 'set_light', args: { on: true }, params: [{ lightSw: 1 }] },
  {
    action: 'start_print',
    args: { file: 'creality-udisk:part.gcode' },
    params: [
      { opGcodeFile: 'printprt:/mnt/UDISK/printer_data/gcodes/part.gcode' },
    ],
  },
  {
    action: 'set_speed',
    args: { level: 'sport' },
    params: [{ speedMode: 0 }, { setFeedratePct: 125 }],
    response: { curFeedratePct: 125 },
    effect: { kind: 'speed', level: 'sport', observedMono: 20 },
  },
  {
    action: 'load_filament',
    args: { tray: 5 },
    params: [{ feedInOrOut: { boxId: 2, materialId: 1, isFeed: 1 } }],
    response: { feedState: 3 },
    effect: { kind: 'filament', tray: 5, observedMono: 30 },
    readsSlots: true,
  },
  {
    action: 'unload_filament',
    args: {},
    params: [{ feedInOrOut: { boxId: 1, materialId: 2, isFeed: 0 } }],
    response: { feedState: 14 },
    effect: { kind: 'filament', tray: null, observedMono: 30 },
    readsSlots: true,
  },
]

for (const command of commands) {
  for (const mode of ['guarded', 'legacy'] as const) {
    test(`Creality ${mode} ${command.action} writes reference frames once and preserves observations`, async (t) => {
      const f = fixture(t)
      await f.prepare(initial)
      const { driver } = f.attempt
      const args = structuredClone(command.args)
      const preflight = command.readsSlots ? [slotsRead] : []
      const expected = [...preflight, ...command.params.map(set)]
      let acknowledged: Promise<{ acknowledged: boolean }>
      if (mode === 'guarded') {
        const prepared = f.guard.retain(f.writer, () =>
          command.action === 'pause'
            ? driver.guardedPauseOnce(f.request)
            : driver.guardedExecute(command.action, args, f.request),
        )
        assert.deepEqual(f.socket.frames, preflight)
        // Caller reuse cannot affect bytes or CFS effect evidence after preflight starts.
        if (Array.isArray(args.axes)) args.axes.length = 0
        if ('tray' in args) args.tray = 0
        if ('level' in args) args.level = 'silent'
        if (command.readsSlots) f.report({ boxsInfo })
        const send = await prepared
        assert.ok(send)
        assert.ok(Object.isFrozen(send))
        assert.deepEqual(f.socket.frames, preflight)
        f.handoff(send.send)
        assert.deepEqual(f.socket.frames, expected)
        assert.throws(send.send, /Creality control unavailable/)
        acknowledged = f.guard.retain(f.writer, send.waitForAcknowledgement)
      } else {
        let checks = 0
        const request = {
          ...f.request,
          beforeSend() {
            checks++
            assert.deepEqual(f.socket.frames, preflight)
            return true
          },
        }
        acknowledged =
          command.action === 'pause'
            ? driver.pauseOnce(request)
            : driver.execute(command.action, args, request)
        assert.deepEqual(f.socket.frames, preflight)
        if (command.readsSlots) f.report({ boxsInfo })
        await setImmediate()
        assert.equal(checks, 1)
        assert.deepEqual(f.socket.frames, expected)
      }
      f.report(command.response ?? { state: 1 })
      assert.deepEqual(await acknowledged, { acknowledged: true })
      const receivedMono = command.readsSlots ? 30 : 20
      const observation = await driver.waitForPaused({
        ...f.request,
        after: {
          sequence: 1,
          sentMono: receivedMono - 10,
          connectionGeneration: 7,
        },
      })
      assert.deepEqual(observation, {
        assignmentId: assignment.assignment_id,
        printerKey: 'creality',
        connectionGeneration: 7,
        sequence: 2,
        ready: true,
        printState: command.state ?? 'printing',
        readyObservedMono: command.effect ? 10 : receivedMono,
        printStateObservedMono: command.effect ? 10 : receivedMono,
        receivedMono,
        ...(command.effect ? { effect: command.effect } : {}),
      })
      assert.deepEqual(f.socket.frames, expected)
    })
  }
}

test('unadvertised Creality actions and disabled CFS refuse explicitly', async (t) => {
  const f = fixture(t, { cfsFeed: false })
  await f.prepare(initial)
  for (const action of [
    'emergency_stop',
    'run_macro',
    'set_led',
    'set_pin',
    'load_filament',
  ] as const)
    await assert.rejects(
      f.attempt.driver.guardedExecute(action, {}, f.request),
      { refusal: 'unsupported-action' },
    )
  assert.deepEqual(f.socket.frames, [])
})

for (const mode of ['guarded', 'legacy'] as const) {
  for (const { action, args, message } of [
    {
      action: 'start_print',
      args: { file: 'part.gcode', plate: 2 },
      message: "Unexpected argument 'plate' for action 'start_print'",
    },
    {
      action: 'start_print',
      args: { file: 'part.gcode', ams_mapping: [0] },
      message: "Unexpected argument 'ams_mapping' for action 'start_print'",
    },
    {
      action: 'set_light',
      args: { output: 'chamber', on: true },
      message: "Unexpected argument 'output' for action 'set_light'",
    },
    {
      action: 'set_fan',
      args: { fan: 'filter', percent: 50 },
      message: 'Invalid fan type',
    },
  ] as const) {
    test(`Creality ${mode} refuses ${action} arguments before writing`, async (t) => {
      const f = fixture(t)
      await f.prepare(initial)
      let guardCalls = 0
      const result =
        mode === 'guarded'
          ? f.attempt.driver.guardedExecute(action, args, f.request)
          : f.attempt.driver.execute(action, args, {
              ...f.request,
              beforeSend: () => {
                guardCalls++
                return true
              },
            })
      await assert.rejects(result, (error: unknown) => {
        assert.ok(error instanceof DriverRefusalError)
        assert.equal(error.refusal, 'invalid-command')
        assert.equal(error.message, message)
        return true
      })
      assert.equal(guardCalls, 0)
      assert.deepEqual(f.socket.frames, [])
    })
  }
}

test('Creality write callback failure remains an untyped uncertain outcome', async (t) => {
  const f = fixture(t)
  await f.prepare(initial)
  f.socket.delayWrites = true
  const send = await f.attempt.driver.guardedExecute(
    'set_fan',
    { fan: 'part', percent: 50 },
    f.request,
  )
  assert.ok(send)
  f.handoff(send.send)
  assert.deepEqual(f.socket.frames, [set({ fan: 1 })])
  const failure = new Error('write failed after handoff')
  const acknowledgement = send.waitForAcknowledgement()
  f.socket.finishWrites(failure)
  await assert.rejects(acknowledgement, (error: unknown) => {
    assert.equal(error, failure)
    assert.ok(!(error instanceof DriverRefusalError))
    return true
  })
})

test('revocation after permit issuance prevents the prepared handoff', async (t) => {
  const f = fixture(t)
  await f.prepare(initial)
  const send = await f.guard.retain(f.writer, () =>
    f.attempt.driver.guardedPauseOnce(f.request),
  )
  assert.ok(send)
  const permit = f.guard.issuePermit(f.writer)
  const drain = f.guard.revokeAndDrain()
  assert.throws(() => f.guard.handoff(f.writer, permit, send.send), /sealed/)
  await drain
  assert.throws(send.send, /Creality control unavailable/)
  assert.deepEqual(f.socket.frames, [])
})

test('revocation drains a pending CFS read without any command frame', async (t) => {
  const f = fixture(t)
  await f.prepare(initial)
  f.socket.delayWrites = true
  const preflight = f.guard.retain(f.writer, () =>
    assert.rejects(
      f.attempt.driver.guardedExecute('load_filament', { tray: 5 }, f.request),
    ),
  )
  assert.deepEqual(f.socket.frames, [slotsRead])
  const drain = f.guard.revokeAndDrain()
  await preflight
  assert.equal(f.socket.readyState, WebSocket.CLOSED)
  assert.equal(f.guard.inspect().state, 'revoking')
  f.report({ boxsInfo })
  f.socket.finishWrites(new Error('socket terminated'))
  await drain
  assert.deepEqual(f.socket.frames, [slotsRead])
})

test('close waits for endpoint resolution and retires readiness without dialing', async (t) => {
  const endpoint = Promise.withResolvers<{
    host: string
    port: number
    secure: boolean
  }>()
  const f = fixture(t, { resolveEndpoint: () => endpoint.promise })
  try {
    const ready = f.guard.retain(f.writer, () =>
      assert.rejects(f.attempt.prepare()),
    )
    const drain = f.guard.revokeAndDrain()
    await ready
    assert.equal(f.guard.inspect().state, 'revoking')
    endpoint.resolve({ host: '127.0.0.1', port: 9999, secure: false })
    await drain
    assert.equal(f.dialed(), false)
    assert.deepEqual(f.observations, [null])
  } finally {
    endpoint.resolve({ host: '127.0.0.1', port: 9999, secure: false })
  }
})

for (const first of ['callback', 'close'] as const) {
  test(`owner waits for both socket close and write callback when ${first} settles first`, async (t) => {
    const f = fixture(t)
    await f.prepare(initial)
    f.socket.delayWrites = true
    f.socket.delayClose = true
    const send = await f.guard.retain(f.writer, () =>
      f.attempt.driver.guardedPauseOnce(f.request),
    )
    assert.ok(send)
    f.handoff(send.send)
    const acknowledgement = f.guard.retain(f.writer, () =>
      assert.rejects(send.waitForAcknowledgement()),
    )
    const drain = f.guard.revokeAndDrain()
    await acknowledgement
    await setImmediate()
    assert.equal(f.socket.terminations, 1)
    const callback = () => f.socket.finishWrites(new Error('socket terminated'))
    const close = () => f.socket.finishClose()
    const [firstEvent, lastEvent] =
      first === 'callback' ? [callback, close] : [close, callback]
    firstEvent()
    await setImmediate()
    assert.equal(f.guard.inspect().state, 'revoking')
    lastEvent()
    await drain
    await f.retired
    assert.equal(f.guard.inspect().state, 'closed')
    assert.deepEqual(f.socket.frames, [set({ pause: 1 })])
  })
}

test('a failed terminate rejects close permanently and disables an already prepared send', async (t) => {
  const f = fixture(t)
  await f.prepare(initial)
  const send = await f.guard.retain(f.writer, () =>
    f.attempt.driver.guardedPauseOnce(f.request),
  )
  assert.ok(send)
  const failure = new Error('fake WebSocket termination failed')
  f.socket.closeError = failure
  await assert.rejects(f.guard.revokeAndDrain(), failure)
  assert.equal(f.guard.inspect().state, 'poisoned')
  const close = f.attempt.close()
  await assert.rejects(close, failure)
  assert.equal(f.attempt.close(), close)
  assert.throws(send.send, /Creality control unavailable/)
  assert.equal(f.socket.terminations, 1)
  assert.equal(f.socket.listenerCount('close'), 0)
  assert.equal(f.socket.listenerCount('error'), 0)
  assert.equal(f.socket.listenerCount('message'), 0)
  assert.deepEqual(f.socket.frames, [])
})

test('failed terminate still drains an outstanding write callback', async (t) => {
  const f = fixture(t)
  await f.prepare(initial)
  f.socket.delayWrites = true
  const send = await f.guard.retain(f.writer, () =>
    f.attempt.driver.guardedPauseOnce(f.request),
  )
  assert.ok(send)
  f.handoff(send.send)
  const acknowledgement = f.guard.retain(f.writer, () =>
    assert.rejects(send.waitForAcknowledgement()),
  )
  const failure = new Error('fake WebSocket termination failed')
  f.socket.closeError = failure
  const drain = f.guard.revokeAndDrain()
  const rejected = assert.rejects(drain, failure)
  const close = f.attempt.close()
  let closeSettled = false
  void close.then(
    () => {
      closeSettled = true
    },
    () => {
      closeSettled = true
    },
  )
  const closeRejected = assert.rejects(
    close,
    (error: unknown) => error === failure,
  )
  await acknowledgement
  await setImmediate()
  assert.equal(f.guard.inspect().state, 'revoking')
  assert.equal(closeSettled, false)
  assert.equal(f.socket.listenerCount('close'), 0)
  assert.equal(f.socket.listenerCount('error'), 0)
  assert.equal(f.socket.listenerCount('message'), 0)
  assert.deepEqual(f.socket.frames, [set({ pause: 1 })])
  f.socket.finishWrites(new Error('socket terminated'))
  await closeRejected
  await rejected
  assert.equal(f.guard.inspect().state, 'poisoned')
  assert.throws(send.send, /Creality control unavailable/)
  assert.equal(f.socket.terminations, 1)
  assert.deepEqual(f.socket.frames, [set({ pause: 1 })])
})
