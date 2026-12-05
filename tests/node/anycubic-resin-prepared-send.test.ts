import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { MqttClient } from 'mqtt'
import { Duplex } from 'node:stream'
import tls from 'node:tls'
import { syncBuiltinESMExports } from 'node:module'
import { openPhotonResinBrokerSession } from '../../packages/connector/src/anycubic-resin/session.ts'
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

test('acknowledged STOP cancels a delayed callback after actual close', async (t) => {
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
  await closing
  await drain
  assert.equal(drained, true)
  assert.equal(s.guard.inspect(s.writer).state, 'quiescent')
  release!()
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

class ResinDrainSocket extends Duplex {
  blocked = false
  readonly destroying = Promise.withResolvers<void>()
  private destroyCallback: ((error: Error | null) => void) | undefined
  constructor() {
    super({ writableHighWaterMark: 1 })
  }
  _read() {}
  _write(_chunk: Buffer, _encoding: BufferEncoding, callback: () => void) {
    if (!this.blocked) callback()
  }
  _destroy(_error: Error | null, callback: (error: Error | null) => void) {
    this.destroyCallback = callback
    this.destroying.resolve()
  }
  finishClose() {
    this.destroyCallback?.(null)
  }
}

async function controlledSession(t: TestContext) {
  const socket = new ResinDrainSocket()
  let client!: MqttClient
  const tlsMock = t.mock.method(tls, 'connect', () => socket)
  syncBuiltinESMExports()
  const connect = MqttClient.prototype.connect
  t.mock.method(MqttClient.prototype, 'connect', function (this: MqttClient) {
    client = this
    this.on('packetsend', (packet) => {
      if (packet.cmd === 'subscribe') {
        const id = packet.messageId!
        queueMicrotask(() =>
          socket.push(Buffer.from([0x90, 3, id >> 8, id & 255, 0])),
        )
      }
      if (packet.cmd === 'publish') {
        const frame = JSON.parse(packet.payload.toString())
        if (frame.action === 'stop') return
        queueMicrotask(() => report(frame.type, frame.action))
      }
    })
    const result = connect.call(this)
    socket.uncork()
    socket.push(Buffer.from([0x20, 2, 0, 0]))
    return result
  })
  function report(type: string, action: string, state = 'free') {
    client.emit(
      'message',
      `anycubic/anycubicCloud/v1/printer/public/132/synthetic/${type}/report`,
      Buffer.from(
        JSON.stringify({
          type,
          action,
          state,
          code: 200,
          data:
            type === 'print' ? { taskid: '0', filename: 'prepared.pp1m' } : {},
        }),
      ),
      {
        cmd: 'publish',
        qos: 0,
        dup: false,
        retain: false,
        topic: '',
        payload: Buffer.alloc(0),
      },
    )
  }
  const session = await openPhotonResinBrokerSession({
    credentials: {
      host: '127.0.0.1',
      port: 8883,
      deviceId: 'synthetic',
      clientId: 'synthetic',
      username: 'synthetic',
      password: 'synthetic',
    },
    pinSha256: '0'.repeat(64),
    cameraPort: 18088,
    connectTimeoutMs: 1000,
    commandTimeoutMs: 10,
  })
  t.after(async () => {
    const closing = session.close()
    await socket.destroying.promise
    socket.finishClose()
    await closing.catch(() => {})
    tlsMock.mock.restore()
    syncBuiltinESMExports()
  })
  return { socket, client, session, report }
}

for (const closeError of [false, true]) {
  test(`actual resin QoS0 drain cancellation waits for stream close; close error=${closeError}`, async (t) => {
    const f = await controlledSession(t)
    const baseline = f.socket.listeners('drain')
    f.socket.blocked = true
    await f.session.refresh()
    const callbacks = f.socket
      .listeners('drain')
      .filter((callback) => !baseline.includes(callback))
    assert.ok(
      callbacks.length > 0,
      'real MQTT must retain actual publish callbacks on drain',
    )
    if (closeError)
      t.mock.method(
        f.client.outgoingStore,
        'close',
        (callback: (error?: Error) => void) =>
          callback(new Error('controlled close error')),
      )
    let settled = false
    const closing = f.session.close()
    const checked = closeError
      ? assert.rejects(closing, /controlled close error/)
      : closing
    void closing.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    await f.socket.destroying.promise
    assert.equal(settled, false)
    for (const callback of callbacks)
      assert.equal(f.socket.listeners('drain').includes(callback), false)
    // Even a retained late callback cannot substitute for real stream close.
    callbacks[0]!()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(settled, false)
    f.socket.finishClose()
    await checked
    assert.equal(settled, true)
    for (const callback of callbacks) callback()
    f.socket.emit('drain')
    assert.equal(f.session.state().connected, false)
    if (closeError)
      await assert.rejects(f.session.close(), /controlled close error/)
  })
}

for (const sent of [false, true]) {
  test(`controlled resin close preserves ${sent ? 'sent unknown' : 'unsent refusal'} without retry`, async (t) => {
    const f = await controlledSession(t)
    f.report('print', 'start', 'printing')
    const operation = await f.session.prepareStop('prepared.pp1m')
    const stops: string[] = []
    f.client.on('packetsend', (packet) => {
      if (
        packet.cmd === 'publish' &&
        packet.payload.toString().includes('"action":"stop"')
      )
        stops.push(packet.payload.toString())
    })
    f.socket.blocked = true
    if (sent) operation.send()
    const closing = f.session.close()
    const outcome = await operation.waitForAcknowledgement()
    assert.equal(outcome.outcome, sent ? 'uncertain' : 'refused')
    await f.socket.destroying.promise
    f.report('print', 'stop', 'stoped')
    f.socket.finishClose()
    await closing
    assert.equal(
      (await operation.waitForAcknowledgement()).outcome,
      sent ? 'uncertain' : 'refused',
    )
    assert.equal(stops.length, sent ? 1 : 0)
  })
}
