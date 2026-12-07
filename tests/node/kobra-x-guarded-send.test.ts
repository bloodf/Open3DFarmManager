// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { MqttClient } from 'mqtt'
import {
  importKobraClientCertFromInput,
  writeKobraClientCertFile,
} from '../../packages/connector/src/config/kobra-x-cert.ts'
import { openGuardedJournal } from '../../packages/connector/src/control/command-journal.ts'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import { provisionKobraXPrinter } from '../../packages/connector/src/control/printer-binding.ts'
import { openFixedKobraXControl } from '../../packages/connector/src/kobra-x/control-driver.ts'
import { connectKobraX } from '../../packages/connector/src/kobra-x/index.ts'
import { startKobraXMock } from '../../packages/sim-tools/src/mocks/kobra-x-mock.ts'
import {
  installNetworkGuard,
  uninstallNetworkGuard,
} from '../../packages/sim-tools/src/mocks/network-guard.ts'

const tick = () => new Promise((resolve) => setImmediate(resolve))
/** Lets the loopback broker record whatever the driver already published. */
const settle = async () => {
  for (let round = 0; round < 20; round++) await tick()
}

/**
 * The real factory, the real transport and the real guard owner, against the
 * simulator. Only the transport's own write callbacks are held back, so a test
 * decides when a write has drained; every frame still reaches the printer.
 */
async function fixture(
  t: TestContext,
  options: {
    qualification?: { reportIdentity?: 'printer-assigned' }
    holdWrites?: boolean
  } = {},
) {
  installNetworkGuard()
  const printer = await startKobraXMock({
    ssdp: false,
    camera: false,
    reportIntervalMs: 0,
    printerChosenReportIds: 'commands',
  })
  const directory = realpathSync(
    mkdtempSync(join(tmpdir(), 'kx-guarded-send-')),
  )
  const clientCertFile = join(directory, 'client-cert.json')
  const imported = await importKobraClientCertFromInput({
    kind: 'inline',
    format: 'pem',
    certificate_pem: printer.tls.clientCert.toString(),
    key_pem: printer.tls.clientKey.toString(),
  })
  assert.ok(imported.ok)
  writeKobraClientCertFile(clientCertFile, imported.cert)
  const binding = provisionKobraXPrinter(
    {
      assignment_id: randomUUID(),
      farm_id: randomUUID(),
      agent_id: randomUUID(),
      printer_key: 'synthetic',
    },
    {
      printerKey: 'synthetic',
      host: '127.0.0.1',
      modelId: printer.credentials.modeId,
      deviceId: printer.credentials.deviceId,
      clientCertFile,
      pinSha256: printer.tls.serverFingerprintSha256!,
      ...options.qualification,
    },
  )

  const realPublish = MqttClient.prototype.publish
  const realEndAsync = MqttClient.prototype.endAsync
  const held: (() => void)[] = []
  let client: MqttClient | undefined
  let closeOverride:
    ((this: MqttClient, ...args: unknown[]) => Promise<void>) | undefined
  if (options.holdWrites !== false) {
    t.mock.method(
      MqttClient.prototype,
      'publish',
      function (this: MqttClient, ...args: unknown[]) {
        client = this
        const callback = args.at(-1)
        if (typeof callback !== 'function')
          return (realPublish as (...rest: unknown[]) => unknown).apply(
            this,
            args,
          )
        held.push(() => (callback as (error?: Error) => void)())
        return (realPublish as (...rest: unknown[]) => unknown).apply(
          this,
          args.slice(0, -1),
        )
      },
    )
    t.mock.method(
      MqttClient.prototype,
      'endAsync',
      function (this: MqttClient, ...args: unknown[]) {
        if (closeOverride) return closeOverride.apply(this, args)
        return (realEndAsync as (...rest: unknown[]) => Promise<void>).apply(
          this,
          args,
        )
      },
    )
  }

  const controller = new AbortController()
  const fixed = openFixedKobraXControl({
    binding,
    connectionGeneration: 1,
    clock: { monotonicNow: () => performance.now() },
    publish() {},
    signal: controller.signal,
    connect: (connectOptions) =>
      connectKobraX({
        ...connectOptions,
        httpPort: printer.httpPort,
        mqttPort: printer.mqttPort,
        resultTimeoutMs: 400,
      }),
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
  await guard.retain(writer, () => fixed.prepare())
  // Setup writes are already out; from here the test owns every callback.
  for (const release of held.splice(0)) release()

  t.after(async () => {
    for (const release of held.splice(0)) release()
    await fixed.close().catch(() => {})
    await guard.revokeAndDrain().catch(() => {})
    // A rejected override never reached the real transport: end it here so no
    // socket outlives this test.
    if (client)
      await (realEndAsync as (...rest: unknown[]) => Promise<void>)
        .call(client, true)
        .catch(() => {})
    await printer.close().catch(() => {})
    uninstallNetworkGuard()
    rmSync(directory, { recursive: true, force: true })
  })

  const writes = () =>
    printer.calls.all
      .filter(({ topic }) => topic.includes('/slicer/printer/'))
      .map(({ topic, payload }) => ({
        topic,
        payload: JSON.parse(String(payload)) as Record<string, unknown>,
      }))
  return {
    printer,
    directory,
    binding,
    controller,
    fixed,
    guard,
    writer,
    held,
    writes,
    commandWrites: (type: string, action: string) =>
      writes().filter(
        ({ topic, payload }) =>
          topic.endsWith(`/${type}`) && payload.action === action,
      ),
    releaseHeld: () => {
      for (const release of held.splice(0)) release()
    },
    setCloseOverride: (
      next:
        ((this: MqttClient, ...args: unknown[]) => Promise<void>) | undefined,
    ) => {
      closeOverride = next
    },
  }
}

test('the actual Kobra X factory encloses one immutable packet in the real guard handoff', async (t) => {
  const f = await fixture(t, {
    qualification: { reportIdentity: 'printer-assigned' },
  })
  const args = { heater: 'extruder', target_c: 190 }
  const prepared = await f.guard.retain(f.writer, () =>
    f.fixed.driver.guardedExecute!('set_temperature', args, {
      binding: f.binding,
      signal: f.controller.signal,
    }),
  )
  assert.ok(prepared)
  // Nothing reaches the printer before the core hands the send off.
  await settle()
  assert.deepEqual(f.commandWrites('tempature', 'set'), [])
  // The closure already fixed its bytes: mutating the caller's object now
  // cannot change what is published.
  args.target_c = 300
  const permit = f.guard.issuePermit(f.writer)
  f.guard.handoff(f.writer, permit, prepared.send)
  await settle()
  const frames = f.commandWrites('tempature', 'set')
  assert.equal(frames.length, 1)
  const frame = frames[0]
  assert.ok(frame)
  const { topic, payload } = frame
  assert.match(topic, /\/slicer\/printer\/[^/]+\/[^/]+\/tempature$/)
  assert.equal(payload.type, 'tempature')
  assert.equal(payload.action, 'set')
  assert.equal(typeof payload.msgid, 'string')
  assert.equal(typeof payload.timestamp, 'number')
  assert.deepEqual(payload.data, { type: 2, target_nozzle_temp: 190 })
  // One send only: a second handoff attempt publishes nothing more.
  prepared.send()
  await settle()
  assert.equal(f.commandWrites('tempature', 'set').length, 1)
  const acknowledgement = f.guard.retain(
    f.writer,
    prepared.waitForAcknowledgement,
  )
  assert.deepEqual(await acknowledgement, { acknowledged: true })
  f.releaseHeld()
  await f.guard.revokeAndDrain()
  assert.equal(f.guard.inspect().state, 'closed')
})

test('a delayed write callback keeps the Kobra X attempt from reaching quiescence', async (t) => {
  const f = await fixture(t)
  const prepared = await f.guard.retain(f.writer, () =>
    f.fixed.driver.guardedExecute!(
      'set_light',
      { on: true },
      {
        binding: f.binding,
        signal: f.controller.signal,
      },
    ),
  )
  assert.ok(prepared)
  await settle()
  assert.deepEqual(f.commandWrites('light', 'control'), [])
  f.guard.handoff(f.writer, f.guard.issuePermit(f.writer), prepared.send)
  await settle()
  assert.equal(f.commandWrites('light', 'control').length, 1)
  const drain = f.guard.revokeAndDrain()
  let drained = false
  void drain.then(
    () => {
      drained = true
    },
    () => {
      drained = true
    },
  )
  for (let round = 0; round < 20; round++) await tick()
  // The write callback is still outstanding, so the attempt is not quiescent.
  assert.equal(drained, false)
  f.releaseHeld()
  await drain
  assert.equal(drained, true)
  await settle()
  assert.equal(f.commandWrites('light', 'control').length, 1)
})

test('revocation between Kobra X preflight and handoff forbids any later network write', async (t) => {
  const f = await fixture(t)
  const prepared = await f.guard.retain(f.writer, () =>
    f.fixed.driver.guardedExecute!(
      'set_light',
      { on: false },
      {
        binding: f.binding,
        signal: f.controller.signal,
      },
    ),
  )
  assert.ok(prepared)
  const permit = f.guard.issuePermit(f.writer)
  const drain = f.guard.revokeAndDrain()
  assert.throws(() => f.guard.handoff(f.writer, permit, prepared.send))
  f.releaseHeld()
  await drain
  await settle()
  // The prepared send was ended, not merely skipped: nothing was ever written.
  assert.deepEqual(f.commandWrites('light', 'control'), [])
})

test('a failed Kobra X transport close poisons the guard and never yields quiescence', async (t) => {
  const f = await fixture(t)
  await settle()
  const before = f.writes().length
  f.setCloseOverride(() => Promise.reject(new Error('synthetic close failure')))
  const drain = f.guard.revokeAndDrain()
  const rejected = assert.rejects(drain, /synthetic close failure/)
  for (let round = 0; round < 20; round++) await tick()
  await rejected
  assert.equal(f.guard.inspect().state, 'poisoned')
  assert.throws(
    () => openGuardedJournal({ directory: f.directory, clock: Date.now }),
    /already owned/,
  )
  await assert.rejects(f.fixed.close(), /synthetic close failure/)
  await settle()
  assert.equal(f.writes().length, before)
})

test('an action Kobra X cannot enclose refuses during preflight without a frame', async (t) => {
  const f = await fixture(t)
  await settle()
  const before = f.writes().length
  // `start_print` reads the file list and watches for a printer-side ending, so
  // it is not one closure over one packet: it is refused, never sent unguarded.
  await assert.rejects(
    f.fixed.driver.guardedExecute!(
      'start_print',
      { file: 'journey.gcode' },
      { binding: f.binding, signal: f.controller.signal },
    ),
    /Kobra X control unavailable/,
  )
  await assert.rejects(
    f.fixed.driver.guardedExecute!(
      'config_write',
      {},
      { binding: f.binding, signal: f.controller.signal },
    ),
  )
  await settle()
  assert.equal(f.writes().length, before)
})

test('unsigned actions leave the guarded attempt available without writing', async (t) => {
  const f = await fixture(t, { holdWrites: false })
  await settle()
  const before = f.writes().length
  for (const [action, args] of [
    ['home', { axes: ['x', 'y', 'z'] }],
    ['set_speed', { speed: 100 }],
  ] as const) {
    await assert.rejects(
      f.fixed.driver.guardedExecute!(action, args, {
        binding: f.binding,
        signal: f.controller.signal,
      }),
      (error: unknown) =>
        error instanceof DriverRefusalError &&
        error.refusal === 'unsupported-action',
    )
  }
  await settle()
  assert.equal(f.writes().length, before)
  const prepared = await f.guard.retain(f.writer, () =>
    f.fixed.driver.guardedExecute!(
      'set_light',
      { on: true },
      { binding: f.binding, signal: f.controller.signal },
    ),
  )
  assert.ok(prepared)
  await settle()
  assert.equal(f.writes().length, before)
  f.guard.handoff(f.writer, f.guard.issuePermit(f.writer), prepared.send)
  await settle()
  assert.equal(f.commandWrites('light', 'control').length, 1)
})

test('the enclosed send publishes the same packet as the legacy send', async (t) => {
  const legacy = await fixture(t, { holdWrites: false })
  await legacy.fixed.driver.execute!(
    'set_light',
    { on: true },
    {
      binding: legacy.binding,
      signal: legacy.controller.signal,
      beforeSend: () => true,
    },
  )
  const guarded = await fixture(t, { holdWrites: false })
  const prepared = await guarded.guard.retain(guarded.writer, () =>
    guarded.fixed.driver.guardedExecute!(
      'set_light',
      { on: true },
      {
        binding: guarded.binding,
        signal: guarded.controller.signal,
      },
    ),
  )
  assert.ok(prepared)
  guarded.guard.handoff(
    guarded.writer,
    guarded.guard.issuePermit(guarded.writer),
    prepared.send,
  )
  prepared.send()
  await settle()
  assert.equal(guarded.commandWrites('light', 'control').length, 1)
  const [legacyFrame] = legacy.commandWrites('light', 'control')
  const [guardedFrame] = guarded.commandWrites('light', 'control')
  assert.ok(legacyFrame)
  assert.ok(guardedFrame)
  // Same topic and same body; only this request's own identity and clock differ.
  assert.equal(guardedFrame.topic, legacyFrame.topic)
  assert.deepEqual(
    { ...guardedFrame.payload, msgid: '', timestamp: 0 },
    { ...legacyFrame.payload, msgid: '', timestamp: 0 },
  )
  assert.deepEqual(guardedFrame.payload.data, {
    type: 3,
    status: 1,
    brightness: 100,
  })
})
