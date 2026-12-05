import assert from 'node:assert/strict'
import { Duplex } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { MqttClient } from 'mqtt'
import { buildAnycubicCommand } from '../../packages/connector/src/anycubic/commands.ts'
import { createAnycubicControlTransport } from '../../packages/connector/src/anycubic/control-transport.ts'

// An in-process MQTT peer. Destruction starts immediately but its actual close
// event is controlled independently of MQTT's end callback.
class Peer extends Duplex {
  readonly subscription = Promise.withResolvers<void>()
  readonly destroying = Promise.withResolvers<void>()
  readonly releaseClose = Promise.withResolvers<void>()
  readonly writes: Buffer[] = []
  suback = true
  #incoming = Buffer.alloc(0)
  override _read() {}
  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    done: (error?: Error | null) => void,
  ) {
    this.#incoming = Buffer.concat([this.#incoming, chunk])
    while (this.#incoming.length >= 2) {
      const header = this.#incoming.readUInt8(0)
      const length = this.#incoming.readUInt8(1)
      const offset = length < 128 ? 2 : 3
      if (this.#incoming.length < offset) break
      const size =
        length < 128 ? length : length - 128 + 128 * this.#incoming.readUInt8(2)
      if (this.#incoming.length < offset + size) break
      const frame = this.#incoming.subarray(0, offset + size)
      this.#incoming = this.#incoming.subarray(frame.length)
      if (header === 0x10) this.push(Buffer.from([0x20, 2, 0, 0]))
      else if (header === 0x82) {
        this.subscription.resolve()
        if (this.suback)
          this.push(
            Buffer.from([
              0x90,
              3,
              frame.readUInt8(offset),
              frame.readUInt8(offset + 1),
              0,
            ]),
          )
      } else {
        assert.equal(header, 0x30)
        this.writes.push(frame)
      }
    }
    done()
  }
  override _destroy(error: Error | null, done: (error?: Error | null) => void) {
    this.destroying.resolve()
    void this.releaseClose.promise.then(() => done(error))
  }
}

function fixture(t: TestContext, suback = true) {
  const peer = new Peer()
  peer.suback = suback
  const connected = Promise.withResolvers<void>()
  const states: string[] = []
  const transport = createAnycubicControlTransport(
    {
      host: 'synthetic.invalid',
      port: 8883,
      serial: '20024/SYNTHETIC',
      credentials: { username: 'synthetic', password: 'synthetic' },
      limits: {
        maxFrameBytes: 65536,
        connectTimeoutMs: 1000,
        maxInflight: 2,
        reconnectDelayMs: 1000,
        maxReconnects: 0,
      },
      signal: new AbortController().signal,
      onReport() {},
      onConnection(state) {
        states.push(state)
        if (state === 'connected') connected.resolve()
      },
    },
    () => peer,
  )
  t.after(async () => {
    peer.releaseClose.resolve()
    await transport.close()
  })
  return { peer, transport, connected: connected.promise, states }
}

async function turns() {
  await setImmediate()
  await setImmediate()
}

test('mqtt 5.17.0 drains a missing SUBACK on forced clean-session end', async (t) => {
  const f = fixture(t, false)
  await f.peer.subscription.promise
  const close = f.transport.close()
  assert.equal(close, f.transport.close())
  await f.peer.destroying.promise
  let settled = false
  void close.then(() => (settled = true))
  await turns()
  assert.equal(settled, false)
  f.peer.releaseClose.resolve()
  await close
  assert.deepEqual(f.states, ['closed'])
  assert.equal(f.peer.writes.length, 0)
})

test('disconnect during SUBACK wait can force end without waiting on its own close', async (t) => {
  const f = fixture(t, false)
  await f.peer.subscription.promise
  f.peer.destroy()
  await f.peer.destroying.promise
  f.peer.releaseClose.resolve()
  await f.transport.done
  assert.deepEqual(f.states, ['disconnected', 'closed'])
  assert.equal(f.peer.writes.length, 0)
})

test('a discarded subscription callback is cancelled only at actual stream close', async (t) => {
  const subscribe = MqttClient.prototype.subscribe
  let late: (() => void) | undefined
  t.mock.method(
    MqttClient.prototype,
    'subscribe',
    function (this: MqttClient, ...args: Parameters<typeof subscribe>) {
      const callback = args[2]
      assert.equal(typeof callback, 'function')
      return subscribe.call(this, args[0], args[1], (error, grants, packet) => {
        late = () => callback?.(error, grants, packet)
      })
    },
  )
  const f = fixture(t)
  await f.peer.subscription.promise
  await turns()
  assert.ok(late)
  const close = f.transport.close()
  let settled = false
  void close.then(() => (settled = true))
  await f.peer.destroying.promise
  await turns()
  assert.equal(settled, false)
  f.peer.releaseClose.resolve()
  await turns()
  try {
    assert.equal(settled, true)
    assert.deepEqual(f.states, ['closed'])
    late()
    late()
    assert.deepEqual(f.states, ['closed'])
  } finally {
    late()
  }
  await close
})

test('close removes an explicitly queued writer without a drain listener', async (t) => {
  const f = fixture(t)
  await f.connected
  let client: MqttClient | undefined
  let late: (() => void) | undefined
  // Controlled MQTT fault: park a QoS-0 packet in its public offline queue.
  // The pinned version normally refuses this with queueQoSZero:false. This
  // exercises reclamation of an owned packet, not an inferred native path.
  const publish = MqttClient.prototype.publish
  t.mock.method(
    MqttClient.prototype,
    'publish',
    function (this: MqttClient, ...args: Parameters<typeof publish>) {
      client = this
      const [topic, payload, , callback] = args
      assert.ok(callback)
      this.queue.push({
        packet: {
          cmd: 'publish',
          topic,
          payload,
          qos: 0,
          retain: false,
          dup: false,
        },
        cb: callback,
      })
      late = () => callback()
      return this
    },
  )
  const written = f.transport.preparePublish(buildAnycubicCommand('pause'))()
  const rejected = assert.rejects(written, /Anycubic request unavailable/)
  void rejected.catch(() => {})
  assert.ok(client && late)
  assert.equal(client.queue.length, 1)
  assert.equal(f.peer.listeners('drain').length, 0)
  const close = f.transport.close()
  await f.peer.destroying.promise
  assert.equal(client.queue.length, 1)
  f.peer.releaseClose.resolve()
  await turns()
  try {
    assert.equal(client.queue.length, 0)
    // A later MQTT queue pump has no packet left to invoke or write.
    for (const queued of client.queue) queued.cb()
    late()
    late()
    await close
    await rejected
    assert.equal(f.peer.writes.length, 0)
    assert.deepEqual(f.states, ['connected', 'closed'])
  } finally {
    // Release the intentionally parked callback when testing the old code.
    late()
  }
})

test('an externally retained callback without drain still blocks close', async (t) => {
  const f = fixture(t)
  await f.connected
  await turns()
  const publish = MqttClient.prototype.publish
  let finish: (() => void) | undefined
  t.mock.method(
    MqttClient.prototype,
    'publish',
    function (this: MqttClient, ...args: Parameters<typeof publish>) {
      return publish.call(this, args[0], args[1], args[2], (error, packet) => {
        finish = () => args[3]?.(error, packet)
      })
    },
  )
  const written = f.transport.preparePublish(buildAnycubicCommand('pause'))()
  assert.ok(finish)
  assert.equal(f.peer.listeners('drain').length, 0)
  await turns()
  assert.equal(f.peer.writes.length, 1)
  const close = f.transport.close()
  let settled = false
  void close.then(() => (settled = true))
  await f.peer.destroying.promise
  f.peer.releaseClose.resolve()
  await turns()
  try {
    assert.equal(settled, false)
    assert.deepEqual(f.states, ['connected'])
    assert.equal(f.peer.writes.length, 1)
  } finally {
    finish()
    finish()
  }
  await written
  await close
  assert.deepEqual(f.states, ['connected', 'closed'])
})
