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
    holdSetup?: boolean
    guarded?: boolean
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
  let endCalls = 0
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
        endCalls++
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
    guarded: options.guarded === true,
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
  const guard = options.guarded
    ? openGuardedJournal({ directory, clock: Date.now })
    : undefined
  const writer = guard?.register(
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
  t.after(async () => {
    for (const release of held.splice(0)) release()
    await fixed.close().catch(() => {})
    await guard?.revokeAndDrain().catch(() => {})
    // Ensure no socket outlives a failed assertion or fixture cleanup.
    if (client)
      await (realEndAsync as (...rest: unknown[]) => Promise<void>)
        .call(client, true)
        .catch(() => {})
    await printer.close().catch(() => {})
    uninstallNetworkGuard()
    rmSync(directory, { recursive: true, force: true })
  })

  if (guard && writer) await guard.retain(writer, () => fixed.prepare())
  else await fixed.prepare()
  // Setup writes are already out; from here the test owns every callback.
  if (!options.holdSetup) for (const release of held.splice(0)) release()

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
    endCalls: () => endCalls,
    writes,
    commandWrites: (type: string, action: string) =>
      writes().filter(
        ({ topic, payload }) =>
          topic.endsWith(`/${type}`) && payload.action === action,
      ),
    releaseHeld: () => {
      for (const release of held.splice(0)) release()
    },
  }
}

test('guarded setup callbacks keep the attempt from reaching quiescence', async (t) => {
  const f = await fixture(t, { holdSetup: true, guarded: true })
  assert.ok(f.held.length > 0)
  assert.ok(f.guard)
  const drain = f.guard.revokeAndDrain()
  let drained = false
  void drain.then(() => {
    drained = true
  })
  await settle()
  assert.equal(drained, false)
  assert.equal(f.endCalls(), 1)
  f.releaseHeld()
  await drain
  assert.equal(drained, true)
})

test('legacy close ends the transport while a QoS 0 callback is held', async (t) => {
  const f = await fixture(t)
  assert.equal(f.guard, undefined)
  await f.fixed.driver.execute!(
    'set_light',
    { on: true },
    {
      binding: f.binding,
      signal: f.controller.signal,
      beforeSend: () => true,
    },
  )
  await settle()
  const [frame] = f.commandWrites('light', 'control')
  assert.ok(frame)
  assert.deepEqual(frame.payload.data, { type: 3, status: 1, brightness: 100 })
  assert.ok(f.held.length > 0)
  await f.fixed.close()
  assert.equal(f.endCalls(), 1)
  assert.ok(f.held.length > 0)
  assert.equal(f.commandWrites('light', 'control').length, 1)
})

test('a delayed write callback keeps the Kobra X attempt from reaching quiescence', async (t) => {
  const f = await fixture(t, { guarded: true })
  assert.ok(f.guard && f.writer)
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
  assert.equal(f.endCalls(), 1)
  f.releaseHeld()
  await drain
  assert.equal(drained, true)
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
  const guarded = await fixture(t, { holdWrites: false, guarded: true })
  assert.ok(guarded.guard && guarded.writer)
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
  await settle()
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
