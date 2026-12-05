import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { MqttClient } from 'mqtt'
import { openFixedBambuControl } from '../../packages/connector/src/bambu/control-driver.ts'
import { provisionBambuPrinter } from '../../packages/connector/src/control/printer-binding.ts'
import { openGuardedJournal } from '../../packages/connector/src/control/command-journal.ts'

async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'bambu-guarded-send-'))
  let client!: MqttClient
  let finishClose: (error?: Error) => void = () => {}
  let finishPublish: () => void = () => {}
  const frames: unknown[][] = []
  t.mock.method(MqttClient.prototype, 'connect', function (this: MqttClient) {
    client = this
    this.connected = true
    return this
  })
  t.mock.method(MqttClient.prototype, 'publish', function (...args: unknown[]) {
    frames.push(args.slice(0, 3))
    const callback = args.at(-1)
    assert.equal(typeof callback, 'function')
    if (typeof callback === 'function') finishPublish = () => callback()
    return client
  })
  t.mock.method(MqttClient.prototype, 'end', function (...args: unknown[]) {
    const callback = args.at(-1)
    assert.equal(typeof callback, 'function')
    if (typeof callback === 'function') finishClose = (error) => callback(error)
    return client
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
    clock: { monotonicNow: () => performance.now() },
    publish() {},
    signal: controller.signal,
  })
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
  t.after(async () => {
    const closing = fixed.close()
    finishPublish()
    finishClose()
    await closing.catch(() => {})
    await guard.revokeAndDrain().catch(() => {})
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
    report,
    finishPublish: () => finishPublish(),
    finishClose: (error?: Error) => finishClose(error),
  }
}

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

test('delayed publish callback retains quiescence even after transport close completes', async (t) => {
  const f = await fixture(t)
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
  const drain = f.guard.revokeAndDrain()
  let drained = false
  void drain.then(() => {
    drained = true
  })
  await new Promise((resolve) => setImmediate(resolve))
  f.finishClose()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(drained, false)
  f.finishPublish()
  await drain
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
