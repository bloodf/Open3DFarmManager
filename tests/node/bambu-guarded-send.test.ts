import assert from 'node:assert/strict'
import { createAttemptWriterRegistry } from '../../packages/connector/src/control/attempt-writer-registry.ts'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Duplex } from 'node:stream'
import tls from 'node:tls'
import { syncBuiltinESMExports } from 'node:module'
import { MqttClient } from 'mqtt'
import { openFixedBambuControl } from '../../packages/connector/src/bambu/control-driver.ts'
import { provisionBambuPrinter } from '../../packages/connector/src/control/printer-binding.ts'
import { openGuardedJournal } from '../../packages/connector/src/control/command-journal.ts'

class DrainSocket extends Duplex {
  readonly writes: Buffer[] = []
  readonly destroying = Promise.withResolvers<void>()
  blocked = false
  private writeCallback: (() => void) | undefined
  private destroyCallback: ((error: Error | null) => void) | undefined
  private closeFinished = false
  constructor() {
    super({ writableHighWaterMark: 1 })
  }
  _read() {}
  _write(chunk: Buffer, _encoding: BufferEncoding, callback: () => void) {
    this.writes.push(Buffer.from(chunk))
    if (this.blocked) this.writeCallback = callback
    else callback()
  }
  _destroy(_error: Error | null, callback: (error: Error | null) => void) {
    this.destroyCallback = callback
    this.destroying.resolve()
  }
  drain() {
    this.blocked = false
    const callback = this.writeCallback
    this.writeCallback = undefined
    callback?.()
  }
  finishClose() {
    if (this.closeFinished) return
    assert.ok(this.destroyCallback, 'forced end must destroy the real stream')
    this.closeFinished = true
    this.destroyCallback(null)
  }
}

test('pinned MQTT forced end leaves a QoS 0 completion on drain after destroying its stream', async () => {
  const socket = new DrainSocket()
  const client = new MqttClient(() => socket, {
    manualConnect: true,
    reconnectPeriod: 0,
    queueQoSZero: false,
  })
  const connected = new Promise<void>((resolve) =>
    client.once('connect', () => resolve()),
  )
  client.connect()
  socket.push(Buffer.from([0x20, 2, 0, 0]))
  await connected
  socket.blocked = true
  const callback = () =>
    assert.fail('forced end must not acknowledge a publish')
  client.publish('synthetic/request', 'synthetic', { qos: 0 }, callback)
  assert.ok(socket.listeners('drain').includes(callback))
  const ended = new Promise<void>((resolve, reject) => {
    client.end(true, {}, (error) => (error ? reject(error) : resolve()))
  })
  await socket.destroying.promise
  socket.finishClose()
  await ended
  assert.ok(
    socket.listeners('drain').includes(callback),
    'real MQTT retains the callback after forced stream close',
  )
  socket.removeListener('drain', callback)
})

async function fixture(t: TestContext, monotonicNow = () => performance.now()) {
  const directory = mkdtempSync(join(tmpdir(), 'bambu-guarded-send-'))
  let client!: MqttClient
  const socket = new DrainSocket()
  const connected = Promise.withResolvers<void>()
  const frames: unknown[][] = []
  const tlsMock = t.mock.method(tls, 'connect', () => socket)
  syncBuiltinESMExports()
  const connect = MqttClient.prototype.connect
  t.mock.method(MqttClient.prototype, 'connect', function (this: MqttClient) {
    client = this
    this.on('packetsend', (packet) => {
      if (packet.cmd === 'publish')
        frames.push([
          packet.topic,
          packet.payload.toString(),
          { qos: packet.qos, retain: packet.retain },
        ])
      if (packet.cmd === 'subscribe') {
        assert.ok(packet.messageId !== undefined)
        const messageId = packet.messageId
        queueMicrotask(() => {
          socket.push(
            Buffer.from([0x90, 3, messageId >> 8, messageId & 255, 0]),
          )
          connected.resolve()
        })
      }
    })
    const result = connect.call(this)
    socket.push(Buffer.from([0x20, 2, 0, 0]))
    return result
  })
  writeFileSync(
    join(directory, 'credentials'),
    JSON.stringify({ accessCode: 'synthetic' }),
    { mode: 0o600 },
  )
  const binding = provisionBambuPrinter(
    {
      assignment_id: randomUUID(),
      farm_id: randomUUID(),
      agent_id: randomUUID(),
      printer_key: 'synthetic',
    },
    {
      printerKey: 'synthetic',
      serial: 'SYNTHETIC',
      host: '127.0.0.1',
      port: 8883,
      credentialFile: join(directory, 'credentials'),
      pinSha256: '0'.repeat(64),
      allowedEndpoints: [{ host: '127.0.0.1', port: 8883 }],
      control: true,
    },
  )
  const controller = new AbortController()
  const fixed = openFixedBambuControl({
    binding,
    connectionGeneration: 7,
    clock: { monotonicNow },
    publish() {},
    signal: controller.signal,
  })
  await connected.promise
  const guard = openGuardedJournal({ directory, clock: Date.now })
  const writer = guard.register(
    {
      journal: 'journal',
      epoch: 'epoch',
      attempt: 'attempt',
      printer: 'printer',
    },
    {
      cancel: () => controller.abort(),
      close: () => fixed.close(),
    },
  )
  function report(state: string) {
    client.emit(
      'message',
      'device/SYNTHETIC/report',
      Buffer.from(JSON.stringify({ print: { gcode_state: state } })),
      {
        cmd: 'publish',
        qos: 0,
        dup: false,
        retain: false,
        topic: 'device/SYNTHETIC/report',
        payload: Buffer.alloc(0),
      },
    )
  }
  report('RUNNING')
  await guard.retain(writer, () => fixed.prepare())
  socket.blocked = true
  t.after(async () => {
    const closing = fixed.close()
    await socket.destroying.promise
    socket.finishClose()
    await closing.catch(() => {})
    await guard.revokeAndDrain().catch(() => {})
    tlsMock.mock.restore()
    syncBuiltinESMExports()
    rmSync(directory, { recursive: true, force: true })
  })
  return {
    directory,
    fixed,
    binding,
    controller,
    guard,
    writer,
    frames,
    socket,
    client,
    report,
    finishPublish: () => socket.drain(),
    finishClose: (error?: Error) => {
      if (error)
        t.mock.method(
          client.outgoingStore,
          'close',
          (callback: (error?: Error) => void) => callback(error),
        )
      socket.finishClose()
    },
  }
}

test('handoff does not call the injected clock or reenter the registry', async (t) => {
  let onClock = () => {}
  let calls = 0
  const f = await fixture(t, () => {
    calls++
    onClock()
    return performance.now()
  })
  onClock = () => {
    f.guard.inspect()
  }
  const prepared = await f.fixed.driver.guardedExecute!(
    'set_speed',
    { level: 'standard' },
    { binding: f.binding, signal: f.controller.signal },
  )
  assert.ok(prepared)
  const preflightCalls = calls
  f.guard.handoff(f.writer, f.guard.issuePermit(f.writer), prepared.send)
  assert.equal(calls, preflightCalls)
  assert.equal(f.frames.length, 1)
})

test('registry reentry during handoff still poisons the journal', async (t) => {
  const f = await fixture(t)
  assert.throws(
    () =>
      f.guard.handoff(f.writer, f.guard.issuePermit(f.writer), () => {
        f.guard.inspect()
        return undefined
      }),
    /handoff stack active/,
  )
  assert.equal(f.guard.inspect().state, 'poisoned')
})

test('registry retains never handed off outcome for a refused send', async () => {
  const registry = createAttemptWriterRegistry()
  const writer = registry.register({
    journal: 'j',
    epoch: 'e',
    attempt: 'a',
    printer: 'p',
  })
  assert.equal(
    registry.handoff(writer, registry.issuePermit(writer), () => 'not-sent'),
    'not-sent',
  )
  await registry.revoke(writer, { cancel() {}, close: async () => {} })
  assert.equal(registry.inspect(writer).evidence?.outcome, 'not-handed-off')
})

test('actual Bambu factory encloses one immutable reference packet in the real guard handoff', async (t) => {
  const f = await fixture(t)
  const args = { level: 'standard' }
  const prepared = await f.guard.retain(f.writer, () =>
    f.fixed.driver.guardedExecute!('set_speed', args, {
      binding: f.binding,
      signal: f.controller.signal,
    }),
  )
  assert.ok(prepared)
  args.level = 'ludicrous'
  assert.deepEqual(f.frames, [])
  const permit = f.guard.issuePermit(f.writer)
  f.guard.handoff(f.writer, permit, prepared.send)
  assert.deepEqual(f.frames, [
    [
      'device/SYNTHETIC/request',
      '{"print":{"command":"print_speed","param":"2","sequence_id":"7"}}',
      { qos: 0, retain: false },
    ],
  ])
  assert.throws(prepared.send)
  const ack = f.guard.retain(f.writer, prepared.waitForAcknowledgement)
  f.finishPublish()
  f.report('RUNNING')
  assert.deepEqual(await ack, { acknowledged: true })
  const drain = f.guard.revokeAndDrain()
  let drained = false
  void drain.then(() => {
    drained = true
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(drained, false)
  f.finishClose()
  await drain
  assert.equal(f.guard.inspect().state, 'closed')
})

test('real MQTT drain callback is removed and unknown completion settles only inside socket-close ownership', async (t) => {
  const f = await fixture(t)
  const baseline = f.socket.listeners('drain')
  const prepared = await f.guard.retain(f.writer, () =>
    f.fixed.driver.guardedPauseOnce!({
      binding: f.binding,
      signal: f.controller.signal,
    }),
  )
  assert.ok(prepared)
  assert.deepEqual(f.frames, [])
  f.guard.handoff(f.writer, f.guard.issuePermit(f.writer), prepared.send)
  assert.deepEqual(f.frames, [
    [
      'device/SYNTHETIC/request',
      '{"print":{"command":"pause","sequence_id":"7"}}',
      { qos: 0, retain: false },
    ],
  ])
  const callbacks = f.socket
    .listeners('drain')
    .filter((listener) => !baseline.includes(listener))
  assert.equal(
    callbacks.length,
    1,
    'MQTT 5.17 must defer the actual publish callback to drain',
  )
  const acknowledgement = f.guard.retain(f.writer, async () => {
    try {
      return await prepared.waitForAcknowledgement()
    } catch (error) {
      return error
    }
  })
  const drain = f.guard.revokeAndDrain()
  await f.socket.destroying.promise
  assert.equal(f.guard.inspect().state, 'revoking')
  assert.equal(f.socket.listeners('drain').includes(callbacks[0]!), false)
  assert.throws(prepared.send)
  const writes = f.socket.writes.map((chunk) => Buffer.from(chunk))
  f.finishClose()
  assert.deepEqual(
    await acknowledgement,
    new Error('Bambu request outcome unknown'),
  )
  await drain
  assert.equal(f.guard.inspect().state, 'closed')
  f.socket.emit('drain')
  f.finishPublish()
  f.report('PAUSE')
  assert.deepEqual(f.socket.writes, writes)
  assert.equal(f.frames.length, 1)
})

test('revocation between Bambu preflight and handoff forbids any later network write', async (t) => {
  const f = await fixture(t)
  const prepared = await f.guard.retain(f.writer, () =>
    f.fixed.driver.guardedPauseOnce!({
      binding: f.binding,
      signal: f.controller.signal,
    }),
  )
  assert.ok(prepared)
  const permit = f.guard.issuePermit(f.writer)
  const drain = f.guard.revokeAndDrain()
  assert.throws(() => f.guard.handoff(f.writer, permit, prepared.send))
  await new Promise((resolve) => setImmediate(resolve))
  f.finishClose()
  await drain
  assert.deepEqual(f.frames, [])
})

test('failed actual transport close poisons guard and never yields quiescence', async (t) => {
  const f = await fixture(t)
  const drain = f.guard.revokeAndDrain()
  const rejected = assert.rejects(drain, /synthetic close failure/)
  await new Promise((resolve) => setImmediate(resolve))
  f.finishClose(new Error('synthetic close failure'))
  await rejected
  assert.equal(f.guard.inspect().state, 'poisoned')
  assert.throws(
    () => openGuardedJournal({ directory: f.directory, clock: Date.now }),
    /already owned/,
  )
  await assert.rejects(f.fixed.close(), /synthetic close failure/)
  assert.deepEqual(f.frames, [])
})

test('transport close error surfaces while a real driver child is still held by socket close', async (t) => {
  const f = await fixture(t)
  const prepared = await f.fixed.driver.guardedPauseOnce!({
    binding: f.binding,
    signal: f.controller.signal,
  })
  assert.ok(prepared)
  f.guard.handoff(f.writer, f.guard.issuePermit(f.writer), prepared.send)
  const callbacks = f.socket.listeners('drain')
  assert.equal(callbacks.length, 1)
  const acknowledgement = f.guard.retain(f.writer, async () => {
    try {
      return await prepared.waitForAcknowledgement()
    } catch (error) {
      return error
    }
  })
  const end = f.client.end
  const endMock = t.mock.method(f.client, 'end', () => {
    throw new Error('synthetic forced-end failure')
  })
  const drain = f.guard.revokeAndDrain()
  const drainRejected = assert.rejects(drain, /synthetic forced-end failure/)
  await f.socket.destroying.promise
  // This must reject before finishClose releases the retained acknowledgement.
  await assert.rejects(f.fixed.close(), /synthetic forced-end failure/)
  assert.equal(f.guard.inspect().state, 'revoking')
  assert.equal(f.socket.listeners('drain').includes(callbacks[0]!), false)
  assert.throws(
    () => openGuardedJournal({ directory: f.directory, clock: Date.now }),
    /already owned/,
  )
  f.finishClose()
  assert.deepEqual(
    await acknowledgement,
    new Error('Bambu request outcome unknown'),
  )
  await drainRejected
  assert.equal(f.guard.inspect().state, 'poisoned')
  f.socket.emit('drain')
  assert.throws(prepared.send)
  endMock.mock.restore()
  await new Promise<void>((resolve, reject) =>
    end.call(f.client, true, {}, (error) =>
      error ? reject(error) : resolve(),
    ),
  )
})

test('closing an unsent request rejects completion instead of acknowledging it', async (t) => {
  const f = await fixture(t)
  const prepared = await f.fixed.driver.guardedExecute!(
    'set_speed',
    { level: 'standard' },
    {
      binding: f.binding,
      signal: f.controller.signal,
    },
  )
  assert.ok(prepared)
  const rejected = assert.rejects(
    prepared.waitForAcknowledgement(),
    new Error('Bambu request not sent'),
  )
  const closing = f.fixed.close()
  await rejected
  await f.socket.destroying.promise
  const permit = f.guard.issuePermit(f.writer)
  assert.equal(f.guard.handoff(f.writer, permit, prepared.send), 'not-sent')
  assert.equal(f.guard.inspect().state, 'active')
  f.finishClose()
  await closing
  const proof = await f.guard.completeAttempt(f.writer)
  assert.equal(f.guard.inspect().state, 'active')
  assert.throws(
    () =>
      f.guard.consumeProof(
        proof,
        {
          journal: 'journal',
          epoch: 'epoch',
          attempt: 'attempt',
          printer: 'printer',
        },
        () => true,
      ),
    /quiescent original writer required/,
  )
  assert.deepEqual(f.frames, [])
})

test('unsupported Bambu operation refuses during preflight without a frame', async (t) => {
  const f = await fixture(t)
  await assert.rejects(
    f.fixed.driver.guardedExecute!(
      'config_write',
      {},
      { binding: f.binding, signal: f.controller.signal },
    ),
  )
  assert.deepEqual(f.frames, [])
})
