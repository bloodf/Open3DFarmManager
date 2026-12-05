// Loopback lifecycle regression only. HALOT has no pinned manufacturer fixture;
// TEST_CANCELLED is synthetic and does not qualify hardware or production writes.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { WebSocket } from 'ws'
import { createAttemptWriterRegistry } from '../../packages/connector/src/control/attempt-writer-registry.ts'
import type { ControlObservation } from '../../packages/connector/src/control/pause-dispatcher.ts'
import { provisionHalotPrinter } from '../../packages/connector/src/control/printer-binding.ts'
import { openFixedHalotControl } from '../../packages/connector/src/halot/control-driver.ts'
import {
  HALOT_SIMULATOR_PASSWORD,
  HALOT_SIMULATOR_TOKEN,
  startHalotSimulator,
} from '../../packages/sim-tools/src/halot-simulator.ts'

async function until(condition: () => boolean) {
  const deadline = performance.now() + 2000
  while (!condition()) {
    assert.ok(performance.now() < deadline, 'callback did not settle')
    await new Promise((resolve) => setImmediate(resolve))
  }
}

async function setup(
  t: TestContext,
  naturalFinish = false,
  deferPrepare = false,
  scenario: {
    /** H9's stand-in enters this word on pause. */
    pauseWord?: 'PRINT_PAUSE' | 'PRINT_STOP'
    stopWord?: 'PRINT_END' | 'PRINT_STOP' | 'TEST_CANCELLED'
    /** The printer's word when the driver prepares, before any command. */
    statusBeforePrepare?: string
    cancelReached?: readonly string[]
  } = {},
) {
  const simulator = await startHalotSimulator({
    pauseWord: scenario.pauseWord ?? 'PRINT_PAUSE',
    stopWord:
      scenario.stopWord ?? (naturalFinish ? 'PRINT_END' : 'TEST_CANCELLED'),
  })
  t.after(() => simulator.close())
  simulator.beginPrint('part.cxdlpv4')
  if (scenario.statusBeforePrepare)
    simulator.machine.printStatus = scenario.statusBeforePrepare
  const directory = await mkdtemp(join(tmpdir(), 'halot-prepared-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const origin = `ws://127.0.0.1:${simulator.port}`
  const passwordFile = join(directory, 'password.json')
  await writeFile(
    passwordFile,
    JSON.stringify({ origin, password: HALOT_SIMULATOR_PASSWORD }),
    { mode: 0o600 },
  )
  const binding = provisionHalotPrinter(
    {
      assignment_id: randomUUID(),
      farm_id: randomUUID(),
      agent_id: randomUUID(),
      printer_key: 'halot',
    },
    {
      family: 'halot',
      printerKey: 'halot',
      origin,
      passwordFile,
      simulated: true,
      expect: { model: 'HALOT-MAGE PRO' },
    },
  )
  const controller = new AbortController()
  const observations: (ControlObservation | null)[] = []
  const qualifications = [
    {
      operation: 'cancel' as const,
      model: 'HALOT-MAGE PRO',
      cancelReached: naturalFinish
        ? ['PRINT_END', 'PRINT_GENERAL', 'PRINT_COMPLETE']
        : (scenario.cancelReached ?? ['TEST_CANCELLED']),
    },
  ]
  const fixed = openFixedHalotControl({
    binding,
    connectionGeneration: 1,
    clock: { monotonicNow: () => performance.now() },
    publish: (observation) => observations.push(observation),
    signal: controller.signal,
    pollMs: 10_000,
    confirmTimeoutMs: 30,
    halotQualifiedWrites: qualifications,
  })
  let closeFailure: RegExp | undefined
  t.after(() =>
    closeFailure ? assert.rejects(fixed.close(), closeFailure) : fixed.close(),
  )
  const guard = createAttemptWriterRegistry()
  const writer = guard.register({
    journal: 'j',
    epoch: 'e',
    attempt: 'a',
    printer: 'p',
  })
  if (!deferPrepare) await guard.retain(writer, () => fixed.prepare())
  const prepare = () =>
    guard.retain(writer, () =>
      fixed.driver.guardedExecute!(
        'cancel',
        {},
        { binding, signal: controller.signal },
      ),
    )
  const revoke = () =>
    guard.revoke(writer, {
      cancel: () => controller.abort(),
      close: () => fixed.close(),
    })
  const handoff = (send: () => undefined) =>
    guard.handoff(writer, guard.issuePermit(writer), send)
  return {
    simulator,
    qualifications,
    fixed,
    guard,
    writer,
    prepare,
    revoke,
    handoff,
    binding,
    controller,
    observations,
    expectCloseFailure: (pattern: RegExp) => {
      closeFailure = pattern
    },
  }
}

test('HALOT prepared cancel captures the legacy frame and sends once at real guard handoff', async (t) => {
  const s = await setup(t)
  const frames: string[] = []
  const original = WebSocket.prototype.send
  t.mock.method(
    WebSocket.prototype,
    'send',
    function (this: WebSocket, ...args: unknown[]) {
      if (
        typeof this.url === 'string' &&
        this.url.startsWith('ws://') &&
        typeof args[0] === 'string' &&
        args[0].includes('"cmd":"PRINT_STOP"')
      )
        frames.push(args[0])
      return Reflect.apply(original, this, args)
    },
  )
  const operation = await s.prepare()
  assert.ok(operation)
  assert.deepEqual(frames, [])
  assert.deepEqual(s.simulator.writes(), [])
  s.handoff(operation.send)
  assert.deepEqual(frames, [
    `{"cmd":"PRINT_STOP","token":"${HALOT_SIMULATOR_TOKEN}"}`,
  ])
  assert.throws(operation.send, /unavailable/)
  assert.deepEqual(await operation.waitForAcknowledgement(), {
    acknowledged: true,
  })
  assert.deepEqual(s.simulator.writes(), ['PRINT_STOP'])
  assert.equal(s.simulator.machine.printStatus, 'TEST_CANCELLED')
  const observed = s.observations.at(-1)
  assert.ok(observed)
  assert.equal(observed.printState, 'cancelled')
  assert.equal(observed.ready, true)
  assert.equal(observed.connectionGeneration, 1)
  assert.deepEqual(
    await s.fixed.driver.waitForPaused({
      action: 'cancel',
      binding: s.binding,
      signal: s.controller.signal,
      after: { connectionGeneration: 1, sequence: 0, sentMono: 0 },
    }),
    observed,
  )
  await s.revoke()
  await s.guard.waitForDrain(s.writer)
  assert.deepEqual(s.guard.inspect(s.writer).evidence?.outcome, 'unknown')
})

test('HALOT revoke seals old closures and drains a preflight read without a later write', async (t) => {
  const s = await setup(t)
  s.simulator.setFault('timeout')
  const before = s.simulator.received.length
  const preparing = s.prepare()
  const rejected = assert.rejects(preparing)
  await until(() => s.simulator.received.length > before)
  await s.revoke()
  await rejected
  await assert.rejects(s.guard.waitForDrain(s.writer))
  assert.deepEqual(s.simulator.writes(), [])
})

test('HALOT prepared closure cannot send after revocation', async (t) => {
  const s = await setup(t)
  const operation = await s.prepare()
  assert.ok(operation)
  await s.revoke()
  await s.guard.waitForDrain(s.writer)
  assert.throws(() => s.handoff(operation.send))
  assert.throws(operation.send, /unavailable/)
  assert.deepEqual(s.simulator.writes(), [])
})

test('HALOT delayed actual send callback keeps close and quiescence pending', async (t) => {
  const s = await setup(t)
  let release: (() => void) | undefined
  const original = WebSocket.prototype.send
  t.mock.method(
    WebSocket.prototype,
    'send',
    function (this: WebSocket, ...args: unknown[]) {
      if (
        typeof this.url === 'string' &&
        this.url.startsWith('ws://') &&
        typeof args[0] === 'string' &&
        args[0].includes('"cmd":"PRINT_STOP"')
      ) {
        const callback = args[1] as (error?: Error) => void
        args[1] = (error?: Error) => {
          release = () => callback(error)
        }
      }
      return Reflect.apply(original, this, args)
    },
  )
  const operation = await s.prepare()
  assert.ok(operation)
  s.handoff(operation.send)
  await until(() => !!release)
  let drained = false
  const closing = s.revoke().then(() => {
    drained = true
  })
  await until(() => s.simulator.connections() === 0)
  assert.equal(drained, false)
  assert.equal(s.guard.inspect(s.writer).state, 'revoking')
  release!()
  await closing
  await s.guard.waitForDrain(s.writer)
  assert.equal(drained, true)
})

test('HALOT delayed transport close event prevents quiescent proof', async (t) => {
  const s = await setup(t)
  let release: (() => void) | undefined
  const original = WebSocket.prototype.emit
  t.mock.method(
    WebSocket.prototype,
    'emit',
    function (this: WebSocket, ...args: unknown[]) {
      if (
        args[0] === 'close' &&
        typeof this.url === 'string' &&
        this.url.startsWith('ws://')
      ) {
        release = () => {
          Reflect.apply(original, this, args)
        }
        return true
      }
      return Reflect.apply(original, this, args)
    },
  )
  const closing = s.revoke()
  await until(() => !!release)
  assert.equal(s.guard.inspect(s.writer).state, 'revoking')
  release!()
  await closing
  await s.guard.waitForDrain(s.writer)
})

test('HALOT close failure stays failed and cannot issue quiescence', async (t) => {
  const s = await setup(t)
  s.expectCloseFailure(/close failed/)
  const original = WebSocket.prototype.terminate
  t.mock.method(WebSocket.prototype, 'terminate', function (this: WebSocket) {
    original.call(this)
    if (typeof this.url === 'string' && this.url.startsWith('ws://'))
      throw Error('close failed')
  })
  await assert.rejects(s.revoke(), /close failed/)
  await assert.rejects(s.guard.waitForDrain(s.writer), /close failed/)
  assert.equal(s.guard.inspect(s.writer).state, 'poisoned')
  assert.equal(s.guard.inspect(s.writer).evidence, null)
  await assert.rejects(s.fixed.close(), /close failed/)
})

test('HALOT guarded unsupported actions refuse before any command and natural finish is uncertain', async (t) => {
  const s = await setup(t, true)
  for (const action of [
    'pause',
    'resume',
    'start_print',
    'start_library_print',
  ] as const) {
    await assert.rejects(
      s.fixed.driver.guardedExecute!(
        action,
        {},
        { binding: s.binding, signal: s.controller.signal },
      ),
      { refusal: 'unsupported-action' },
    )
  }
  assert.deepEqual(s.simulator.writes(), [])
  const operation = await s.prepare()
  assert.ok(operation)
  s.handoff(operation.send)
  await assert.rejects(operation.waitForAcknowledgement(), /uncertain/)
  assert.deepEqual(s.simulator.writes(), ['PRINT_STOP'])
  assert.equal(s.simulator.machine.printStatus, 'PRINT_END')
  await s.revoke()
  await s.guard.waitForDrain(s.writer)
})

test('HALOT captures request and qualification before asynchronous preflight', async (t) => {
  const s = await setup(t)
  const request = {
    binding: s.binding,
    signal: s.controller.signal,
    action: 'cancel' as const,
  }
  const preparing = s.guard.retain(s.writer, () =>
    s.fixed.driver.guardedPauseOnce!(request),
  )
  s.qualifications[0]!.cancelReached = ['PRINT_END']
  request.signal = AbortSignal.abort()
  const operation = await preparing
  assert.ok(operation)
  s.handoff(operation.send)
  assert.deepEqual(await operation.waitForAcknowledgement(), {
    acknowledged: true,
  })
  await s.revoke()
  await s.guard.waitForDrain(s.writer)
})

test('HALOT concurrent prepare retains one transport owner', async (t) => {
  const s = await setup(t, false, true)
  const opening = s.fixed.prepare()
  await assert.rejects(s.fixed.prepare(), /unavailable/)
  await opening
  assert.equal(s.simulator.connections(), 1)
  assert.equal(
    s.simulator.received.filter((frame) => frame.cmd === 'VERSION_CHECK')
      .length,
    1,
  )
  await s.revoke()
  await s.guard.waitForDrain(s.writer)
})

test('HALOT close during session handshake drains the actual opening transport', async (t) => {
  const s = await setup(t, false, true)
  s.simulator.setFault('timeout')
  const opening = s.guard.retain(s.writer, () => s.fixed.prepare())
  const rejected = assert.rejects(opening)
  await until(() =>
    s.simulator.received.some((frame) => frame.cmd === 'VERSION_CHECK'),
  )
  await s.revoke()
  await rejected
  await assert.rejects(s.guard.waitForDrain(s.writer))
  await until(() => s.simulator.connections() === 0)
  assert.deepEqual(s.simulator.writes(), [])
})

test('HALOT opening-session close failure remains owned after prepare rejects', async (t) => {
  const s = await setup(t, false, true)
  s.expectCloseFailure(/opening close failed/)
  s.simulator.setFault('timeout')
  const opening = s.guard.retain(s.writer, () => s.fixed.prepare())
  const rejected = assert.rejects(opening, /opening close failed/)
  await until(() =>
    s.simulator.received.some((frame) => frame.cmd === 'VERSION_CHECK'),
  )
  const original = WebSocket.prototype.terminate
  t.mock.method(WebSocket.prototype, 'terminate', function (this: WebSocket) {
    original.call(this)
    if (typeof this.url === 'string' && this.url.startsWith('ws://'))
      throw Error('opening close failed')
  })
  await assert.rejects(s.revoke(), /opening close failed/)
  await rejected
  await assert.rejects(s.guard.waitForDrain(s.writer), /opening close failed/)
  await assert.rejects(s.fixed.close(), /opening close failed/)
  await until(() => s.simulator.connections() === 0)
  assert.deepEqual(s.simulator.writes(), [])
})

// PRINT_STOP is a legal starting and a legal confirming word: a state already
// read before the frame is stale and cannot prove that frame's effect.
test('HALOT guarded cancel cannot confirm a status that was already present', async (t) => {
  const s = await setup(t, false, false, {
    pauseWord: 'PRINT_STOP',
    stopWord: 'PRINT_STOP',
    statusBeforePrepare: 'PRINT_STOP',
    cancelReached: ['PRINT_STOP'],
  })
  const operation = await s.prepare()
  assert.ok(operation)
  s.handoff(operation.send)
  await assert.rejects(operation.waitForAcknowledgement(), /uncertain/)
  assert.deepEqual(s.simulator.writes(), ['PRINT_STOP'])
  assert.equal(s.simulator.machine.printStatus, 'PRINT_STOP')
  assert.equal(
    s.observations.some((observed) => observed?.printState === 'cancelled'),
    false,
  )
  await s.revoke()
  await s.guard.waitForDrain(s.writer)
})

test('HALOT guarded cancel confirms a distinct transition out of PRINT_STOP', async (t) => {
  const s = await setup(t, false, false, {
    pauseWord: 'PRINT_STOP',
    stopWord: 'TEST_CANCELLED',
    statusBeforePrepare: 'PRINT_STOP',
    cancelReached: ['TEST_CANCELLED'],
  })
  const operation = await s.prepare()
  assert.ok(operation)
  s.handoff(operation.send)
  assert.deepEqual(await operation.waitForAcknowledgement(), {
    acknowledged: true,
  })
  assert.deepEqual(s.simulator.writes(), ['PRINT_STOP'])
  assert.equal(s.simulator.machine.printStatus, 'TEST_CANCELLED')
  assert.equal(s.observations.at(-1)?.printState, 'cancelled')
  await s.revoke()
  await s.guard.waitForDrain(s.writer)
})

test('HALOT guarded cancel confirms a lost job name under an unchanged status', async (t) => {
  const s = await setup(t, false, false, {
    pauseWord: 'PRINT_STOP',
    stopWord: 'PRINT_STOP',
    statusBeforePrepare: 'PRINT_STOP',
    cancelReached: ['PRINT_STOP'],
  })
  const operation = await s.prepare()
  assert.ok(operation)
  s.handoff(operation.send)
  // The frame has left; the printer now reports the same word and no job.
  s.simulator.machine.filename = ''
  assert.deepEqual(await operation.waitForAcknowledgement(), {
    acknowledged: true,
  })
  assert.deepEqual(s.simulator.writes(), ['PRINT_STOP'])
  assert.equal(s.observations.at(-1)?.printState, 'cancelled')
  await s.revoke()
  await s.guard.waitForDrain(s.writer)
})

test('HALOT legacy cancel cannot claim cancelled without a distinct transition', async (t) => {
  const s = await setup(t, false, false, {
    pauseWord: 'PRINT_STOP',
    stopWord: 'PRINT_STOP',
    statusBeforePrepare: 'PRINT_STOP',
    cancelReached: ['PRINT_STOP'],
  })
  await assert.rejects(
    s.fixed.driver.execute!(
      'cancel',
      {},
      {
        binding: s.binding,
        beforeSend: () => true,
        signal: s.controller.signal,
      },
    ),
    /uncertain/,
  )
  assert.deepEqual(s.simulator.writes(), ['PRINT_STOP'])
  assert.equal(s.simulator.machine.printStatus, 'PRINT_STOP')
  assert.equal(
    s.observations.some((observed) => observed?.printState === 'cancelled'),
    false,
  )
  await s.revoke()
  await s.guard.waitForDrain(s.writer)
})
