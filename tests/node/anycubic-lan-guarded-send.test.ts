// SPDX-License-Identifier: AGPL-3.0-or-later
// Anycubic LAN guarded send and asynchronous close.
//
// The real `openQualifiedAnycubicControl` factory, the real guarded journal
// owner and the real shared control transport, over the in-process Anycubic
// simulator. No printer is ever contacted and no hardware acceptance is
// inferred: `ANYCUBIC_QUALIFIED_WRITES` still ships empty.
import assert from 'node:assert/strict'
import { createHash, randomUUID, X509Certificate } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { MqttClient } from 'mqtt'
import {
  openQualifiedAnycubicControl,
  readAnycubicFirmware,
} from '../../packages/connector/src/anycubic/lan-control-driver.ts'
import { createAnycubicControlTransport } from '../../packages/connector/src/anycubic/control-transport.ts'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import { openGuardedJournal } from '../../packages/connector/src/control/command-journal.ts'
import type {
  ControlObservation,
  PauseDriver,
} from '../../packages/connector/src/control/pause-dispatcher.ts'
import { provisionAnycubicPrinter } from '../../packages/connector/src/control/printer-binding.ts'
import type { ExtendedControlAction } from '../../packages/farm-protocol/src/control-actions.ts'
import { startAnycubicSimulator } from '../../packages/sim-tools/src/anycubic-simulator.ts'

const MODEL = '20029'
const DEVICE = 'SYNTHETIC'
const FIRMWARE = '2.6.9.6'
const SERIAL = `${MODEL}/${DEVICE}`
const CREDENTIALS = { username: 'synthetic', password: 'synthetic' }
/** The one pair this unit qualifies; the shipped list stays empty. */
const qualified = [{ modelId: MODEL, firmwareVersion: FIRMWARE }]
const webTopic = (type: string) =>
  `anycubic/anycubicCloud/v1/web/printer/${SERIAL}/${type}`

type GuardedExecute = NonNullable<PauseDriver['guardedExecute']>
type GuardedSend = NonNullable<Awaited<ReturnType<GuardedExecute>>>

function pinOf(trust: string) {
  return createHash('sha256')
    .update(new X509Certificate(trust).raw)
    .digest('hex')
}

async function simulator(t: TestContext, modelId = MODEL, firmware = FIRMWARE) {
  const sim = await startAnycubicSimulator({
    modelId: modelId as '20029',
    firmware,
    confirmCommands: true,
    reportIntervalMs: 100,
    credentials: CREDENTIALS,
  })
  t.after(() => sim.close())
  // A job in progress at a fixed percentage, so the printer reports `busy`.
  sim.setPrintProgress(25)
  return sim
}

function bindingFor(
  t: TestContext,
  sim: Awaited<ReturnType<typeof simulator>>,
  modelId = MODEL,
) {
  const directory = mkdtempSync(join(tmpdir(), 'anycubic-lan-guard-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const passwordFile = join(directory, 'password.json')
  writeFileSync(passwordFile, JSON.stringify('synthetic'), { mode: 0o600 })
  const binding = provisionAnycubicPrinter(
    {
      assignment_id: randomUUID(),
      printer_key: 'printer',
      farm_id: randomUUID(),
      agent_id: randomUUID(),
    },
    {
      printerKey: 'printer',
      host: sim.host,
      port: sim.port,
      modelId,
      deviceId: DEVICE,
      username: CREDENTIALS.username,
      passwordFile,
      pinSha256: pinOf(sim.syntheticTrust),
    },
  )
  return { binding, directory }
}

/**
 * The driver opened through the real guard owner: the writer is registered
 * before the driver is opened and prepared, exactly as the dispatcher orders it.
 */
async function fixture(
  t: TestContext,
  options: {
    guarded?: boolean
    modelId?: string
    firmware?: string
    qualified?: readonly { modelId: string; firmwareVersion: string }[]
  } = {},
) {
  const modelId = options.modelId ?? MODEL
  const sim = await simulator(t, modelId, options.firmware ?? FIRMWARE)
  const { binding, directory } = bindingFor(t, sim, modelId)
  const journalInput = { directory, clock: () => 1_800_000_000_000 }
  const guard =
    options.guarded === false ? undefined : openGuardedJournal(journalInput)
  const controller = new AbortController()
  const commandId = randomUUID()
  let fixed: ReturnType<typeof openQualifiedAnycubicControl> | undefined
  const writer = guard?.registerCommandAttempt(commandId, 'printer', {
    cancel: () => controller.abort(),
    close: () => fixed?.close() ?? Promise.resolve(),
  })
  async function retain<T>(start: () => Promise<T>): Promise<T> {
    if (!guard || !writer) return start()
    // Driver refusals are ordinary pre-write results, as in the dispatcher.
    const result = await guard.retain(writer, async () => {
      try {
        return { ok: true as const, value: await start() }
      } catch (error) {
        return { ok: false as const, error }
      }
    })
    if (!result.ok) throw result.error
    return result.value
  }
  t.after(async () => {
    try {
      if (guard?.inspect().state !== 'poisoned') {
        if (guard) await guard.revokeAndDrain()
        else await fixed?.close()
      }
    } finally {
      // A poisoned owner keeps its database; the directory stays for the run.
      if (guard?.inspect().state !== 'poisoned')
        rmSync(directory, { recursive: true, force: true })
    }
  })
  const observations: (ControlObservation | null)[] = []
  await retain(() => {
    fixed = openQualifiedAnycubicControl({
      binding,
      connectionGeneration: 7,
      clock: { monotonicNow: () => performance.now() },
      publish: (value) => observations.push(value),
      signal: controller.signal,
      timeoutMs: 3000,
      anycubicQualifiedWrites: options.qualified ?? qualified,
    })
    return fixed.prepare()
  })
  const driver = fixed?.driver
  assert.ok(driver?.guardedExecute && driver.guardedPauseOnce)
  const request = { binding, signal: controller.signal }
  const execute = driver.guardedExecute
  const pause = driver.guardedPauseOnce
  return {
    binding,
    commandId,
    driver,
    fixed: fixed!,
    guard,
    journalInput,
    request,
    retain,
    sim,
    observations,
    observe: () => observations.at(-1) ?? null,
    preflight: (action: ExtendedControlAction, args: Record<string, unknown>) =>
      retain(() =>
        action === 'pause' ? pause(request) : execute(action, args, request),
      ),
    permit() {
      assert.ok(guard && writer)
      const permit = guard.issuePermit(writer)
      return (prepared: GuardedSend) =>
        guard.handoff(writer, permit, prepared.send)
    },
  }
}

/** Every `client.publish` this attempt issued, as the transport framed it. */
function recordPublishes(t: TestContext, onHandoff: () => void) {
  const frames: { topic: string; payload: string }[] = []
  const publish = MqttClient.prototype.publish
  t.mock.method(
    MqttClient.prototype,
    'publish',
    function (this: MqttClient, ...input: Parameters<typeof publish>) {
      const [topic, payload] = input
      // The enclosed send runs on the handoff stack: no await, no second
      // authority call and no driver re-check between permit and write.
      onHandoff()
      frames.push({ topic, payload: String(payload) })
      return publish.call(this, ...input)
    },
  )
  const controls = () =>
    frames.filter((frame) => !frame.payload.includes('"action":"query"'))
  return { frames, controls }
}

const cases = [
  {
    action: 'pause' as const,
    args: {},
    type: 'print',
    method: 'pause',
    data: { taskid: '-1' },
    printState: 'paused',
  },
  {
    action: 'resume' as const,
    args: {},
    type: 'print',
    method: 'resume',
    data: { taskid: '-1' },
    printState: 'printing',
  },
  {
    action: 'cancel' as const,
    args: {},
    type: 'print',
    method: 'stop',
    data: { taskid: '-1' },
    printState: 'cancelled',
  },
  {
    action: 'set_temperature' as const,
    args: { heater: 'extruder', target_c: 210 },
    type: 'print',
    method: 'update',
    data: { taskid: '-1', settings: { target_nozzle_temp: 210 } },
    printState: 'printing',
    effect: { kind: 'temperature', heater: 'extruder', target_c: 210 },
  },
  {
    action: 'set_temperature' as const,
    args: { heater: 'bed', target_c: 60 },
    type: 'print',
    method: 'update',
    data: { taskid: '-1', settings: { target_hotbed_temp: 60 } },
    printState: 'printing',
    effect: { kind: 'temperature', heater: 'bed', target_c: 60 },
  },
  {
    action: 'set_fan' as const,
    args: { fan: 'part', percent: 75 },
    type: 'print',
    method: 'update',
    data: { taskid: '-1', settings: { fan_speed_pct: 75 } },
    printState: 'printing',
    effect: { kind: 'fan', fan: 'part', percent: 75 },
  },
  {
    action: 'set_light' as const,
    args: { on: true },
    type: 'light',
    method: 'control',
    data: { type: 2, status: 1, brightness: 100 },
    printState: 'printing',
    effect: { kind: 'light', on: true },
  },
] satisfies Array<{
  action: ExtendedControlAction
  args: Record<string, unknown>
  type: string
  method: string
  data: object
  printState: string
  effect?: object
}>

function assertFrame(
  frame: { topic: string; payload: string } | undefined,
  expected: (typeof cases)[number],
) {
  assert.ok(frame, 'the handoff issued no control frame')
  assert.equal(frame.topic, webTopic(expected.type))
  const packet = JSON.parse(frame.payload) as Record<string, unknown>
  assert.equal(typeof packet.timestamp, 'number')
  assert.match(
    String(packet.msgid),
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,
  )
  assert.deepEqual(packet, {
    type: expected.type,
    action: expected.method,
    timestamp: packet.timestamp,
    msgid: packet.msgid,
    data: expected.data,
  })
}

for (const expected of cases) {
  const { action } = expected
  for (const guarded of [true, false]) {
    test(`${guarded ? 'guarded' : 'legacy'} LAN ${action} ${expected.method} ${JSON.stringify(expected.args)}`, async (t) => {
      const f = await fixture(t, { guarded })
      const args = { ...expected.args }
      let rpc: Promise<{ acknowledged: boolean }>
      let legacyGuardCalls = 0
      let frames: ReturnType<typeof recordPublishes> | undefined
      if (guarded) {
        assert.ok(f.guard)
        const prepared = await f.preflight(action, args)
        assert.ok(prepared && Object.isFrozen(prepared))
        // Nothing but reads before the final handoff.
        await delay(50)
        assert.deepEqual(f.sim.writes, [])
        assert.ok(
          f.sim.queries.every((type) => type === 'info' || type === 'light'),
          'only read queries may precede the handoff',
        )
        // The packet and the observed effect both use the captured arguments.
        Object.assign(args, { heater: 'chamber', fan: 'aux', on: false })
        let inHandoff = false
        frames = recordPublishes(t, () => {
          if (inHandoff) assert.throws(() => f.guard?.inspect(), /stack active/)
        })
        const send = f.permit()
        assert.equal(frames.controls().length, 0)
        inHandoff = true
        send(prepared)
        inHandoff = false
        // One frame, already issued on the permit's own synchronous stack.
        assert.equal(frames.controls().length, 1)
        assert.throws(prepared.send, /Anycubic control unavailable/)
        rpc = f.retain(prepared.waitForAcknowledgement)
      } else {
        assert.ok(f.driver.execute)
        frames = recordPublishes(t, () => {})
        rpc = f.driver.execute(action, args, {
          ...f.request,
          beforeSend: () => {
            legacyGuardCalls++
            return true
          },
        })
      }
      for (let n = 0; n < 400 && f.sim.writes.length === 0; n++) await delay(10)
      assert.equal(f.sim.writes.length, 1)
      assert.deepEqual(f.sim.writes, [
        { type: expected.type, action: expected.method, data: expected.data },
      ])
      assert.equal(frames.controls().length, 1)
      assertFrame(frames.controls()[0], expected)
      assert.deepEqual(await rpc, { acknowledged: true })
      assert.equal(legacyGuardCalls, guarded ? 0 : 1)
      const seen = f.observations.some(
        (value) =>
          value?.printState === expected.printState &&
          (expected.effect === undefined || value.effect !== undefined),
      )
      assert.ok(seen, 'the printer never reported the requested outcome')
      if (expected.effect) {
        const observed = f.observations.find((value) => value?.effect)
        assert.deepEqual(
          { ...observed!.effect, observedMono: 0 },
          { ...expected.effect, observedMono: 0 },
        )
      }
      // A second request on the same attempt never reaches the printer.
      await assert.rejects(
        guarded
          ? f.preflight(action, args)
          : f.driver.execute!(action, args, {
              ...f.request,
              beforeSend: () => true,
            }),
      )
      assert.equal(f.sim.writes.length, 1)
      assert.equal(frames.controls().length, 1)
    })
  }
}

test('revoking before the handoff leaves no command or network write', async (t) => {
  const f = await fixture(t)
  assert.ok(f.guard)
  const prepared = await f.preflight('pause', {})
  assert.ok(prepared)
  const send = f.permit()
  const drain = f.guard.revokeAndDrain()
  assert.throws(() => send(prepared), /sealed/)
  await drain
  assert.deepEqual(f.sim.writes, [])
  assert.equal(f.observe(), null)
})

test('revoking while the preflight is retained sends nothing', async (t) => {
  const f = await fixture(t)
  assert.ok(f.guard)
  const preflight = f.preflight('pause', {})
  const send = f.permit()
  const drain = f.guard.revokeAndDrain()
  // A retained preflight may still finish, but its permit dies with the seal.
  const prepared = await preflight.catch(() => undefined)
  if (prepared) assert.throws(() => send(prepared), /sealed/)
  await drain
  assert.deepEqual(f.sim.writes, [])
  assert.equal(f.observe(), null)
})

test('a delayed publish callback keeps the attempt from reaching quiescence', async (t) => {
  const f = await fixture(t)
  assert.ok(f.guard)
  const prepared = await f.preflight('pause', {})
  assert.ok(prepared)
  const callback = Promise.withResolvers<() => void>()
  const publish = MqttClient.prototype.publish
  t.mock.method(
    MqttClient.prototype,
    'publish',
    function (
      this: MqttClient,
      ...[topic, payload, options, done]: Parameters<typeof publish>
    ) {
      return publish.call(this, topic, payload, options, (error, packet) => {
        callback.resolve(() => done?.(error, packet))
      })
    },
  )
  f.permit()(prepared)
  const finishPublish = await callback.promise
  let drain: Promise<void>
  try {
    for (let n = 0; n < 400 && f.sim.writes.length === 0; n++) await delay(10)
    assert.equal(f.sim.writes.length, 1)
    drain = f.guard.revokeAndDrain()
    // Cancellation and close are only a request; the retained child still runs.
    await delay(200)
    assert.equal(f.guard.inspect().state, 'revoking')
  } finally {
    finishPublish()
  }
  await drain
  assert.equal(f.guard.inspect().state, 'closed')
  // The already-sent outcome stays unknown and is never resent.
  assert.deepEqual(
    f.sim.writes.map((write) => write.action),
    ['pause'],
  )
})

test('a failing close stays failed and never reads as drained', async (t) => {
  const f = await fixture(t)
  assert.ok(f.guard)
  const failure = new Error('synthetic MQTT close failure')
  const end = MqttClient.prototype.end
  t.mock.method(
    MqttClient.prototype,
    'end',
    function (
      this: MqttClient,
      ...[force, options, done]: Parameters<typeof end>
    ) {
      return end.call(this, force, options, () => done?.(failure))
    },
  )
  const prepared = await f.preflight('pause', {})
  assert.ok(prepared)
  const send = f.permit()
  const drain = f.guard.revokeAndDrain()
  assert.throws(() => send(prepared), /sealed/)
  await assert.rejects(drain, failure)
  assert.equal(f.guard.inspect().state, 'poisoned')
  assert.deepEqual(f.sim.writes, [])
})

for (const [name, action, args, refusal] of [
  [
    'a chamber heater',
    'set_temperature',
    { heater: 'chamber', target_c: 30 },
    'invalid-command',
  ],
  [
    'an auxiliary fan',
    'set_fan',
    { fan: 'aux', percent: 50 },
    'invalid-command',
  ],
  [
    'a bed target above the model maximum',
    'set_temperature',
    { heater: 'bed', target_c: 121 },
    'invalid-command',
  ],
  ['an unadvertised action', 'emergency_stop', {}, 'unsupported-action'],
  [
    'an unadvertised start',
    'start_print',
    { file: 'fixture.gcode' },
    'unsupported-action',
  ],
] satisfies Array<
  [string, ExtendedControlAction, Record<string, unknown>, string]
>) {
  test(`guarded LAN refuses ${name} before any write`, async (t) => {
    const f = await fixture(t)
    await assert.rejects(f.preflight(action, args), { refusal })
    assert.deepEqual(f.sim.writes, [])
  })
}

test('the Kobra 4 refuses set_light before any write', async (t) => {
  const f = await fixture(t, {
    modelId: '20028',
    firmware: 'sim-kobra-4',
    qualified: [{ modelId: '20028', firmwareVersion: 'sim-kobra-4' }],
  })
  await assert.rejects(f.preflight('set_light', { on: true }), {
    refusal: 'unsupported-action',
  })
  assert.deepEqual(f.sim.writes, [])
})

test('a firmware outside the qualified pair refuses before any write', async (t) => {
  const sim = await simulator(t)
  const { binding } = bindingFor(t, sim)
  const observations: (ControlObservation | null)[] = []
  const fixed = openQualifiedAnycubicControl({
    binding,
    connectionGeneration: 7,
    clock: { monotonicNow: () => performance.now() },
    publish: (value) => observations.push(value),
    signal: new AbortController().signal,
    timeoutMs: 3000,
    anycubicQualifiedWrites: [
      { modelId: MODEL, firmwareVersion: 'not-the-reported-one' },
    ],
  })
  t.after(() => fixed.close())
  // Another firmware is another printer: the attempt stops itself on the
  // first report and never reaches a prepared driver.
  await assert.rejects(fixed.prepare(), /Anycubic control unavailable/)
  assert.deepEqual(sim.writes, [])
  assert.deepEqual(observations, [null])
})

test('the shipped empty qualification list refuses before the driver opens', async (t) => {
  const sim = await simulator(t)
  const { binding } = bindingFor(t, sim)
  assert.throws(
    () =>
      openQualifiedAnycubicControl({
        binding,
        connectionGeneration: 7,
        clock: { monotonicNow: () => performance.now() },
        publish: () => {},
        signal: new AbortController().signal,
      }),
    (error: unknown) =>
      error instanceof DriverRefusalError &&
      error.refusal === 'unsupported-action',
  )
  assert.deepEqual(sim.writes, [])
})

test('a web write prepared before close never reaches the socket after close', async (t) => {
  const sim = await simulator(t)
  const connected = Promise.withResolvers<void>()
  const transport = createAnycubicControlTransport({
    host: sim.host,
    port: sim.port,
    serial: SERIAL,
    credentials: CREDENTIALS,
    pinSha256: pinOf(sim.syntheticTrust),
    limits: {
      maxFrameBytes: 131072,
      connectTimeoutMs: 2000,
      maxInflight: 16,
      reconnectDelayMs: 10,
      maxReconnects: 0,
    },
    signal: new AbortController().signal,
    onReport() {},
    onConnection(state) {
      if (state === 'connected') connected.resolve()
    },
  })
  t.after(() => transport.close())
  await connected.promise
  const packet = {
    type: 'print',
    action: 'pause',
    timestamp: 1_800_000_000_000,
    msgid: randomUUID(),
    data: { taskid: '-1' },
  }
  const write = transport.prepareWebPublish(packet)
  await transport.close()
  await assert.rejects(write(), /Anycubic request unavailable/)
  await delay(200)
  assert.deepEqual(sim.writes, [])
})

test('the firmware read still closes its own transport', async (t) => {
  const sim = await simulator(t)
  const { binding } = bindingFor(t, sim)
  assert.equal(await readAnycubicFirmware(binding), FIRMWARE)
  assert.deepEqual(sim.writes, [])
})
