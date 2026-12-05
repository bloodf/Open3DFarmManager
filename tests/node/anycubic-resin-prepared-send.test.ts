import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { MqttClient } from 'mqtt'
import { createPhotonResinAdapter } from '../../packages/connector/src/anycubic-resin/index.ts'
import { openFixedPhotonResinControl } from '../../packages/connector/src/anycubic-resin/control-driver.ts'
import { PHOTON_RESIN_UNREPORTED_FIRMWARE } from '../../packages/connector/src/anycubic-resin/qualification.ts'
import { provisionPhotonResinPrinter } from '../../packages/connector/src/control/printer-binding.ts'
import { createAttemptWriterRegistry } from '../../packages/connector/src/control/attempt-writer-registry.ts'
import { startPhotonP1MaxSimulator } from '../../packages/sim-tools/src/anycubic-resin-simulator.ts'
import fixture from '../fixtures/anycubic-resin/p1-max-handshake.json' with { type: 'json' }

async function until(condition: () => boolean) {
  const deadline = performance.now() + 2000
  while (!condition()) {
    assert.ok(performance.now() < deadline, 'callback did not settle')
    await new Promise((resolve) => setImmediate(resolve))
  }
}

async function setup(t: TestContext, closeFailure?: RegExp) {
  const simulator = await startPhotonP1MaxSimulator(fixture)
  t.after(() => simulator.close())
  simulator.startJob('prepared.pp1m', 25, 174)
  const session = await createPhotonResinAdapter({
    ...simulator,
    timeoutMs: 1500,
  }).openSession({
    serial: fixture.identity.cn,
    pinSha256: simulator.pinSha256,
    brokerPort: simulator.brokerPort,
    cameraPort: simulator.cameraPort,
    commandTimeoutMs: 400,
  })
  t.after(() =>
    closeFailure
      ? assert.rejects(session.close(), closeFailure)
      : session.close(),
  )
  const binding = provisionPhotonResinPrinter(
    {
      assignment_id: randomUUID(),
      farm_id: randomUUID(),
      agent_id: randomUUID(),
      printer_key: 'resin-1',
    },
    { printerKey: 'resin-1', model: 'Anycubic Photon P1 Max' },
  )
  const controller = new AbortController()
  const fixed = openFixedPhotonResinControl({
    binding,
    connectionGeneration: 1,
    clock: { monotonicNow: () => performance.now() },
    publish() {},
    signal: controller.signal,
    photonResinSessions: new Map([['resin-1', session]]),
    photonResinQualifiedWrites: [
      {
        operation: 'print-stop',
        model: 'Anycubic Photon P1 Max',
        firmwareVersion: PHOTON_RESIN_UNREPORTED_FIRMWARE,
      },
    ],
  })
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
  await guard.retain(writer, () => fixed.prepare())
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
  return {
    simulator,
    fixed,
    guard,
    writer,
    prepare,
    revoke,
    binding,
    controller,
  }
}

test('prepared P1 Max STOP publishes its captured frame once only inside real guard handoff', async (t) => {
  const s = await setup(t)
  const packets: { topic: string; frame: string; qos: unknown }[] = []
  const original = MqttClient.prototype.publish
  t.mock.method(
    MqttClient.prototype,
    'publish',
    function (this: MqttClient, ...args: unknown[]) {
      if (typeof args[1] === 'string' && args[1].includes('"action":"stop"'))
        packets.push({ topic: String(args[0]), frame: args[1], qos: args[2] })
      return Reflect.apply(original, this, args)
    },
  )
  const operation = await s.prepare()
  assert.ok(operation)
  assert.equal(packets.length, 0)
  assert.equal(
    s.simulator.received().filter((x) => x === 'print/stop').length,
    0,
  )
  s.guard.handoff(s.writer, s.guard.issuePermit(s.writer), operation.send)
  assert.equal(packets.length, 1)
  const packet = packets[0]!
  assert.equal(
    packet.topic,
    `anycubic/anycubicCloud/v1/web/printer/132/${fixture.credentials.deviceId}/print`,
  )
  const frame = JSON.parse(packet.frame)
  assert.deepEqual(frame, {
    type: 'print',
    action: 'stop',
    timestamp: frame.timestamp,
    msgid: frame.msgid,
    data: { taskid: '0' },
  })
  assert.equal(Number.isInteger(frame.timestamp), true)
  assert.match(frame.msgid, /^[0-9a-f-]{36}$/)
  assert.deepEqual(packet.qos, { qos: 0 })
  assert.deepEqual(await operation.waitForAcknowledgement(), {
    acknowledged: true,
  })
  assert.equal(
    s.simulator.received().filter((x) => x === 'print/stop').length,
    1,
  )
  assert.throws(() =>
    s.guard.handoff(s.writer, s.guard.issuePermit(s.writer), operation.send),
  )
  await s.revoke()
  await s.guard.waitForDrain(s.writer)
  assert.equal(s.guard.inspect(s.writer).state, 'quiescent')
})

test('revocation after preparation seals handoff and drains without a STOP publish', async (t) => {
  const s = await setup(t)
  const operation = await s.prepare()
  assert.ok(operation)
  await s.revoke()
  await s.guard.waitForDrain(s.writer)
  assert.throws(() => s.guard.issuePermit(s.writer))
  assert.equal(
    s.simulator.received().filter((x) => x === 'print/stop').length,
    0,
  )
})

test('delayed MQTT end callback keeps the real guard drain pending', async (t) => {
  const s = await setup(t)
  await s.prepare()
  const original = MqttClient.prototype.end
  let release: (() => void) | undefined
  t.mock.method(
    MqttClient.prototype,
    'end',
    function (this: MqttClient, ...args: unknown[]) {
      const callback = args[2]
      args[2] = () => {
        release = () => {
          if (typeof callback === 'function') callback()
        }
      }
      return Reflect.apply(original, this, args)
    },
  )
  const closing = s.revoke()
  let drained = false
  const drain = s.guard.waitForDrain(s.writer).then(() => {
    drained = true
  })
  await until(() => !!release)
  assert.equal(drained, false)
  assert.equal(s.guard.inspect(s.writer).state, 'revoking')
  release!()
  await closing
  await drain
})

test('failed MQTT close poisons the writer and cannot prove quiescence', async (t) => {
  const s = await setup(t, /close failed/)
  await s.prepare()
  const original = MqttClient.prototype.end
  t.mock.method(
    MqttClient.prototype,
    'end',
    function (this: MqttClient, ...args: unknown[]) {
      const callback = args[2]
      args[2] = () => {
        if (typeof callback === 'function') callback(new Error('close failed'))
      }
      return Reflect.apply(original, this, args)
    },
  )
  await assert.rejects(s.revoke(), /close failed/)
  await assert.rejects(s.guard.waitForDrain(s.writer), /close failed/)
  assert.equal(s.guard.inspect(s.writer).state, 'poisoned')
})

test('acknowledged STOP still retains a delayed publish callback until close drains', async (t) => {
  const s = await setup(t)
  const original = MqttClient.prototype.publish
  let release: (() => void) | undefined
  t.mock.method(
    MqttClient.prototype,
    'publish',
    function (this: MqttClient, ...args: unknown[]) {
      if (typeof args[1] === 'string' && args[1].includes('"action":"stop"')) {
        const callback = args[3]
        args[3] = () => {
          release = () => {
            if (typeof callback === 'function') callback()
          }
        }
      }
      return Reflect.apply(original, this, args)
    },
  )
  const operation = await s.prepare()
  assert.ok(operation)
  s.guard.handoff(s.writer, s.guard.issuePermit(s.writer), operation.send)
  assert.deepEqual(await operation.waitForAcknowledgement(), {
    acknowledged: true,
  })
  const closing = s.revoke()
  let drained = false
  const drain = s.guard.waitForDrain(s.writer).then(() => {
    drained = true
  })
  await until(() => !!release)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(drained, false)
  assert.equal(s.guard.inspect(s.writer).state, 'revoking')
  release!()
  await closing
  await drain
  assert.equal(
    s.simulator.received().filter((x) => x === 'print/stop').length,
    1,
  )
})

test('guarded unsupported actions refuse before any control publish', async (t) => {
  const s = await setup(t)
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
    )
  }
  assert.equal(
    s.simulator.received().filter((x) => /^print\/(?!query)/.test(x)).length,
    0,
  )
  await s.revoke()
})

test('an uncertain guarded STOP is never sent again', async (t) => {
  const s = await setup(t)
  s.simulator.unreported.add('print/stop')
  const operation = await s.prepare()
  assert.ok(operation)
  s.guard.handoff(s.writer, s.guard.issuePermit(s.writer), operation.send)
  await assert.rejects(operation.waitForAcknowledgement(), /not retried/)
  await assert.rejects(s.prepare(), /unavailable/)
  assert.equal(
    s.simulator.received().filter((x) => x === 'print/stop').length,
    1,
  )
  await s.revoke()
  await assert.rejects(s.guard.waitForDrain(s.writer), /unavailable/)
  assert.equal(s.guard.inspect(s.writer).state, 'poisoned')
})

test('revocation racing a fresh-status preflight cannot later publish STOP', async (t) => {
  const s = await setup(t)
  s.simulator.ignored.add('status/query')
  const preparation = s.prepare()
  const rejected = assert.rejects(preparation, /fresh status/)
  await s.revoke()
  await rejected
  await assert.rejects(s.guard.waitForDrain(s.writer), /fresh status/)
  assert.equal(s.guard.inspect(s.writer).state, 'poisoned')
  assert.equal(
    s.simulator.received().filter((x) => x === 'print/stop').length,
    0,
  )
})

test('a synchronous MQTT end failure remains the same failed close on every call', async (t) => {
  const s = await setup(t, /synchronous close failed/)
  await s.prepare()
  const original = MqttClient.prototype.end
  t.mock.method(
    MqttClient.prototype,
    'end',
    function (this: MqttClient, ...args: unknown[]) {
      Reflect.apply(original, this, args.slice(0, 2))
      throw new Error('synchronous close failed')
    },
  )
  await assert.rejects(s.revoke(), /synchronous close failed/)
  await assert.rejects(s.fixed.close(), /synchronous close failed/)
  await assert.rejects(
    s.guard.waitForDrain(s.writer),
    /synchronous close failed/,
  )
  assert.equal(s.guard.inspect(s.writer).state, 'poisoned')
})

test('an early MQTT end callback cannot replace the actual TLS close barrier', async (t) => {
  const s = await setup(t)
  await s.prepare()
  const original = MqttClient.prototype.end
  let release: (() => void) | undefined
  t.mock.method(
    MqttClient.prototype,
    'end',
    function (this: MqttClient, ...args: unknown[]) {
      release = () => {
        Reflect.apply(original, this, args.slice(0, 2))
      }
      const callback = args[2]
      if (typeof callback === 'function') callback()
      return this
    },
  )
  t.after(() => release?.())
  const closing = s.revoke()
  let drained = false
  const drain = s.guard.waitForDrain(s.writer).then(() => {
    drained = true
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(drained, false)
  assert.equal(s.guard.inspect(s.writer).state, 'revoking')
  assert.ok(release)
  release()
  await closing
  await drain
})
