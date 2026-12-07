import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Duplex } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { MqttClient } from 'mqtt'
import {
  claimCommand,
  closeCommandJournal,
  markWriteStarted,
  openCommandJournal,
  openGuardedJournal,
  readCommandOutcome,
} from '../../packages/connector/src/control/command-journal.ts'
import { createAttemptWriterRegistry } from '../../packages/connector/src/control/attempt-writer-registry.ts'
import type {
  ControlObservation,
  PauseDriver,
} from '../../packages/connector/src/control/pause-dispatcher.ts'
import type { ExtendedControlAction } from '../../packages/farm-protocol/src/control-actions.ts'

// Isolate the real binding module and expose its private liveness row only to this test.
const bindingUrl = new URL(
  '../../packages/connector/src/control/printer-binding.ts',
  import.meta.url,
).href
const hooks = registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context)
    return result.url === bindingUrl
      ? { ...result, url: `${bindingUrl}?retirement-test` }
      : result
  },
  load(url, context, next) {
    if (url !== `${bindingUrl}?retirement-test`) return next(url, context)
    return {
      format: 'module-typescript',
      shortCircuit: true,
      source: `${readFileSync(new URL(bindingUrl), 'utf8')}
export function retireForTest(binding: PrinterBinding) { const row = bindings.get(binding); if (!row) throw new Error('Unknown local printer binding'); row.active = false }`,
    }
  },
})
const { openFixedAnycubicControl, provisionAnycubicPrinter, retireForTest } =
  await (async () => {
    try {
      const driver =
        await import('../../packages/connector/src/anycubic/control-driver.ts')
      const binding =
        (await import('../../packages/connector/src/control/printer-binding.ts')) as typeof import('../../packages/connector/src/control/printer-binding.ts') & {
          retireForTest: (
            binding: import('../../packages/connector/src/control/printer-binding.ts').PrinterBinding,
          ) => void
        }
      return { ...driver, ...binding }
    } finally {
      hooks.deregister()
    }
  })()

const publicTopic = 'anycubic/anycubicCloud/v1/printer/public/20024/SYNTHETIC'
const printTopic = `${publicTopic}/print/request`
const timestamp = 1_800_000_000_000

function packet(header: number, body: Buffer) {
  const size = body.length
  assert.ok(size < 16_384)
  return Buffer.concat([
    Buffer.from(
      size < 128 ? [header, size] : [header, (size % 128) + 128, size >> 7],
    ),
    body,
  ])
}

function publishFrame(topic: string, payload: string) {
  const topicSize = Buffer.alloc(2)
  topicSize.writeUInt16BE(Buffer.byteLength(topic))
  return packet(
    0x30,
    Buffer.concat([topicSize, Buffer.from(topic), Buffer.from(payload)]),
  )
}

class SyntheticBroker extends Duplex {
  readonly commands: Buffer[] = []
  readonly destroying = Promise.withResolvers<void>()
  readonly finishClose = Promise.withResolvers<void>()
  readonly initialState: string
  #incoming = Buffer.alloc(0)

  constructor(initialState: string, backpressure: boolean) {
    super(backpressure ? { writableHighWaterMark: 1 } : undefined)
    this.initialState = initialState
  }

  override _read() {}

  report(data: Record<string, unknown>) {
    this.push(
      publishFrame(`${publicTopic}/info/report`, JSON.stringify({ data })),
    )
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    done: (error?: Error | null) => void,
  ) {
    this.#incoming = Buffer.concat([this.#incoming, chunk])
    try {
      while (this.#incoming.length >= 2) {
        const [header, length] = this.#incoming
        assert.ok(header !== undefined && length !== undefined)
        const offset = length < 128 ? 2 : 3
        if (this.#incoming.length < offset) break
        const size =
          length < 128
            ? length
            : length - 128 + 128 * this.#incoming.readUInt8(2)
        if (this.#incoming.length < offset + size) break
        const frame = this.#incoming.subarray(0, offset + size)
        this.#incoming = this.#incoming.subarray(frame.length)
        if (header === 0x10) {
          this.push(Buffer.from([0x20, 2, 0, 0]))
        } else if (header === 0x82) {
          const body = frame.subarray(offset)
          const filter = `${publicTopic}/+/report`
          assert.equal(body.readUInt16BE(2), Buffer.byteLength(filter))
          assert.equal(body.subarray(4, -1).toString(), filter)
          assert.equal(body.at(-1), 0)
          this.push(
            Buffer.from([0x90, 3, body.readUInt8(0), body.readUInt8(1), 0]),
          )
          this.report({ state: this.initialState })
        } else {
          assert.equal(header, 0x30)
          this.commands.push(frame)
        }
      }
      done()
    } catch (error) {
      done(error instanceof Error ? error : new Error(String(error)))
    }
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void) {
    this.destroying.resolve()
    void this.finishClose.promise.then(() => done(error))
  }
}

type GuardedExecute = NonNullable<PauseDriver['guardedExecute']>
type GuardedSend = NonNullable<Awaited<ReturnType<GuardedExecute>>>

async function fixture(
  t: TestContext,
  options: {
    initialState?: string
    guarded?: boolean
    holdClose?: boolean
    backpressure?: boolean
  } = {},
) {
  const socket = new SyntheticBroker(
    options.initialState ?? 'printing',
    options.backpressure ?? false,
  )
  if (!options.holdClose) socket.finishClose.resolve()
  const directory = mkdtempSync(join(tmpdir(), 'anycubic-cloud-guard-'))
  const passwordFile = join(directory, 'password.json')
  writeFileSync(passwordFile, JSON.stringify('synthetic'), { mode: 0o600 })
  const journalInput = { directory, clock: () => timestamp }
  const guard =
    options.guarded === false ? undefined : openGuardedJournal(journalInput)
  const signal = new AbortController()
  let mono = 100
  const commandId = randomUUID()
  const assignment = {
    printer_key: 'synthetic',
    assignment_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
  }
  const binding = provisionAnycubicPrinter(assignment, {
    printerKey: 'synthetic',
    modelId: '20024',
    deviceId: 'SYNTHETIC',
    host: '127.0.0.1',
    port: 8883,
    username: 'synthetic',
    passwordFile,
  })
  let latest: ControlObservation | null = null
  let fixed: ReturnType<typeof openFixedAnycubicControl> | undefined
  const writer = guard?.registerCommandAttempt(commandId, 'synthetic', {
    cancel: () => signal.abort(),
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
    socket.finishClose.resolve()
    try {
      if (guard?.inspect().state !== 'poisoned') {
        if (guard) await guard.revokeAndDrain()
        else await fixed?.close()
      }
    } finally {
      // Keep the poisoned owner's database intact until the test process exits.
      if (guard?.inspect().state !== 'poisoned')
        rmSync(directory, { recursive: true, force: true })
    }
  })
  await retain(() => {
    fixed = openFixedAnycubicControl(
      {
        binding,
        signal: signal.signal,
        clock: { monotonicNow: () => mono },
        connectionGeneration: 9,
        publish: (observation) => {
          latest = observation
        },
      },
      () => socket,
    )
    return fixed.prepare()
  })
  const driver = fixed?.driver
  assert.ok(driver?.guardedExecute && driver.guardedPauseOnce)
  const request = { binding, signal: signal.signal }
  const execute = driver.guardedExecute
  const pause = driver.guardedPauseOnce
  return {
    assignment,
    binding,
    close: () => fixed!.close(),
    commandId,
    driver,
    request,
    guard,
    journalInput,
    socket,
    retain,
    advance: () => ++mono,
    observe: () => latest,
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

const cases = [
  {
    action: 'pause',
    args: {},
    method: 'pause',
    data: { taskid: '-1' },
    state: 'paused',
  },
  {
    action: 'resume',
    args: {},
    method: 'resume',
    data: { taskid: '-1' },
    initialState: 'paused',
    state: 'printing',
  },
  {
    action: 'cancel',
    args: {},
    method: 'stop',
    data: { taskid: '-1' },
    state: 'idle',
    status: 'cancelled',
  },
  {
    action: 'set_temperature',
    args: { heater: 'extruder', target_c: 210 },
    method: 'update',
    data: { taskid: '-1', settings: { target_nozzle_temp: 210 } },
    report: { target_nozzle_temp: 210 },
    effect: { kind: 'temperature', heater: 'extruder', target_c: 210 },
  },
  {
    action: 'set_temperature',
    args: { heater: 'bed', target_c: 60 },
    method: 'update',
    data: { taskid: '-1', settings: { target_hotbed_temp: 60 } },
    report: { target_hotbed_temp: 60 },
    effect: { kind: 'temperature', heater: 'bed', target_c: 60 },
  },
  {
    action: 'set_fan',
    args: { fan: 'part', percent: 75 },
    method: 'update',
    data: { taskid: '-1', settings: { fan_speed_pct: 75 } },
    report: { fan_speed_pct: 75 },
    effect: { kind: 'fan', fan: 'part', percent: 75 },
  },
  {
    action: 'set_light',
    args: { on: true },
    type: 'light',
    method: 'control',
    topic: `${publicTopic}/light/request`,
    data: { type: 3, status: 1, brightness: 100 },
    report: { lights: [{ type: 3, status: 1 }] },
    effect: { kind: 'light', on: true },
  },
  {
    action: 'start_print',
    args: { file: 'fixture.gcode' },
    method: 'start',
    topic: 'anycubic/anycubicCloud/v1/slicer/printer/20024/SYNTHETIC/print',
    data: { taskid: '-1', filename: 'fixture.gcode', filetype: 1 },
    report: { filename: 'fixture.gcode' },
    effect: { kind: 'file', filename: 'fixture.gcode' },
  },
] satisfies Array<{
  action: ExtendedControlAction
  args: Record<string, unknown>
  method: string
  data: object
  initialState?: string
  state?: string
  status?: string
  type?: string
  topic?: string
  report?: object
  effect?: object
}>

function assertFrame(
  socket: SyntheticBroker,
  expected: (typeof cases)[number],
) {
  assert.equal(socket.commands.length, 1)
  const [frame] = socket.commands
  assert.ok(frame)
  const msgid = /"msgid":"([a-f0-9-]{36})"/.exec(frame.toString())?.[1]
  assert.match(msgid ?? '', /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
  assert.deepEqual(
    frame,
    publishFrame(
      expected.topic ?? printTopic,
      JSON.stringify({
        type: expected.type ?? 'print',
        action: expected.method,
        timestamp,
        msgid,
        data: expected.data,
      }),
    ),
  )
}

for (const expected of cases) {
  const { action, initialState } = expected
  for (const guarded of [true, false]) {
    test(`${guarded ? 'guarded' : 'legacy'} cloud ${action} ${expected.method} ${JSON.stringify(expected.args)}`, async (t) => {
      t.mock.method(Date, 'now', () => timestamp)
      const f = await fixture(t, {
        guarded,
        ...(initialState && { initialState }),
      })
      const before = f.observe()
      assert.ok(before)
      const args = { ...expected.args }
      let rpc: Promise<{ acknowledged: boolean }>
      let legacyGuardCalls = 0
      if (guarded) {
        const prepared = await f.preflight(action, args)
        assert.ok(prepared && Object.isFrozen(prepared))
        assert.equal(f.observe(), before)
        await setImmediate()
        assert.equal(f.socket.commands.length, 0)
        // The packet and the observed effect both use the captured arguments.
        Object.assign(args, {
          heater: 'chamber',
          fan: 'aux',
          file: 'other.gcode',
        })
        const publish = MqttClient.prototype.publish
        t.mock.method(
          MqttClient.prototype,
          'publish',
          function (this: MqttClient, ...input: Parameters<typeof publish>) {
            assert.throws(() => f.guard?.inspect(), /stack active/)
            return publish.call(this, ...input)
          },
        )
        const send = f.permit()
        send(prepared)
        assert.throws(prepared.send, /Anycubic control unavailable/)
        rpc = f.retain(prepared.waitForAcknowledgement)
      } else {
        assert.ok(f.driver.execute)
        rpc = f.driver.execute(action, args, {
          ...f.request,
          beforeSend: () => {
            legacyGuardCalls++
            return true
          },
        })
      }
      await setImmediate()
      assertFrame(f.socket, expected)
      const observedMono = f.advance()
      f.socket.report({
        state: expected.state ?? 'printing',
        ...expected.report,
      })
      assert.deepEqual(await rpc, { acknowledged: true })
      assert.equal(legacyGuardCalls, guarded ? 0 : 1)
      const observation = await f.driver.waitForPaused({
        ...f.request,
        after: {
          connectionGeneration: 9,
          sequence: before.sequence,
          sentMono: before.receivedMono,
        },
      })
      assert.equal(observation, f.observe())
      assert.deepEqual(observation, {
        ...before,
        sequence: before.sequence + 1,
        ready: true,
        printState: expected.status ?? expected.state ?? 'printing',
        receivedMono: observedMono,
        readyObservedMono: observedMono,
        printStateObservedMono: observedMono,
        ...(expected.effect && {
          effect: { ...expected.effect, observedMono },
        }),
      })
    })
  }
}

test('the publish callback holds guarded journal ownership after socket close', async (t) => {
  t.mock.method(Date, 'now', () => timestamp)
  const f = await fixture(t, { holdClose: true })
  assert.ok(f.guard)
  const { guard } = f
  const { assignment_id, farm_id, agent_id } = f.assignment
  const claim = claimCommand(guard.journal, {
    command: {
      v: 2,
      purpose: 'printer-pause',
      cmd_id: f.commandId,
      farm_id,
      agent_id,
      account_id: 'synthetic',
      key_id: randomUUID(),
      transport_id: randomUUID(),
      capability_id: randomUUID(),
      assignment_id,
      action: 'pause',
      args: {},
      issued_at: timestamp,
      expires_at: timestamp + 5000,
      nonce: randomBytes(16).toString('base64url'),
      sig: 'A'.repeat(86),
    },
    printerKey: 'synthetic',
    wireSha256: 'a'.repeat(64),
  })
  assert.ok(claim.ok)
  const prepared = await f.preflight('pause', {})
  assert.ok(prepared)
  assert.equal(
    readCommandOutcome(guard.journal, f.commandId)?.writeStartedAt,
    null,
  )
  assert.equal(f.socket.commands.length, 0)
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
  assert.equal(markWriteStarted(guard.journal, claim.receipt, timestamp), true)
  f.permit()(prepared)
  const finishPublish = await callback.promise
  let drain: Promise<void>
  try {
    await setImmediate()
    assert.equal(f.socket.commands.length, 1)
    drain = guard.revokeAndDrain()
    await f.socket.destroying.promise
    f.socket.finishClose.resolve()
    await setImmediate()
    assert.equal(guard.inspect().state, 'revoking')
    assert.throws(() => openCommandJournal(f.journalInput), /already owned/)
  } finally {
    finishPublish()
  }
  await drain
  assert.equal(guard.inspect().state, 'closed')
  assert.equal(f.socket.commands.length, 1)
  const reopened = openCommandJournal(f.journalInput)
  try {
    const recovered = readCommandOutcome(reopened, f.commandId)
    assert.equal(recovered?.status, 'outcome-unknown')
    assert.equal(recovered.writeStartedAt, timestamp)
  } finally {
    closeCommandJournal(reopened)
  }
})

test('actual socket close holds the guard after the publish callback completes', async (t) => {
  const f = await fixture(t, { holdClose: true })
  assert.ok(f.guard)
  const prepared = await f.preflight('pause', {})
  assert.ok(prepared)
  f.permit()(prepared)
  const rpc = prepared.waitForAcknowledgement()
  f.advance()
  f.socket.report({ state: 'paused' })
  assert.deepEqual(await rpc, { acknowledged: true })
  const drain = f.guard.revokeAndDrain()
  await f.socket.destroying.promise
  assert.equal(f.guard.inspect().state, 'revoking')
  assert.throws(() => openCommandJournal(f.journalInput), /already owned/)
  f.socket.finishClose.resolve()
  await drain
  assert.equal(f.guard.inspect().state, 'closed')
})

test('revoking after start preflight forbids the prepared handoff', async (t) => {
  const f = await fixture(t)
  assert.ok(f.guard)
  const prepared = await f.preflight('start_print', { file: 'fixture.gcode' })
  assert.ok(prepared)
  const send = f.permit()
  const drain = f.guard.revokeAndDrain()
  assert.throws(() => send(prepared), /sealed/)
  await drain
  assert.equal(f.socket.commands.length, 0)
  assert.equal(f.observe(), null)
})

test('retired binding refuses the prepared handoff and drains the writer', async (t) => {
  const f = await fixture(t, { guarded: false, holdClose: true })
  const registry = createAttemptWriterRegistry()
  const writer = registry.register({
    journal: 'fixture',
    epoch: 'fixture',
    attempt: 'fixture',
    printer: 'synthetic',
  })
  const prepared = await registry.retain(writer, () => f.preflight('pause', {}))
  assert.ok(prepared)
  const permit = registry.issuePermit(writer)
  retireForTest(f.binding)
  assert.throws(
    () => registry.handoff(writer, permit, prepared.send),
    /Anycubic control unavailable/,
  )
  assert.throws(
    () => registry.handoff(writer, permit, prepared.send),
    /handoff unavailable/,
  )
  await assert.rejects(
    prepared.waitForAcknowledgement(),
    /Anycubic control unavailable/,
  )
  assert.equal(f.socket.commands.length, 0)
  const cleanup = registry.revoke(writer, { cancel: () => {}, close: f.close })
  const drain = registry.waitForDrain(writer)
  await f.socket.destroying.promise
  assert.equal(registry.inspect(writer).state, 'revoking')
  assert.equal(registry.inspect(writer).evidence, null)
  f.socket.finishClose.resolve()
  await cleanup
  await drain
  assert.equal(registry.inspect(writer).state, 'quiescent')
  assert.equal(registry.inspect(writer).evidence?.outcome, 'unknown')
  assert.equal(f.socket.commands.length, 0)
})

test('revoking while start preflight is retained sends nothing', async (t) => {
  const f = await fixture(t)
  assert.ok(f.guard)
  const preflight = f.preflight('start_print', { file: 'fixture.gcode' })
  const drain = f.guard.revokeAndDrain()
  await assert.rejects(preflight)
  await drain
  assert.equal(f.socket.commands.length, 0)
})

test('closing a backpressured socket retires the MQTT drain callback', async (t) => {
  const f = await fixture(t, { backpressure: true })
  assert.ok(f.guard)
  const prepared = await f.preflight('pause', {})
  assert.ok(prepared)
  f.socket.cork()
  f.permit()(prepared)
  assert.equal(f.socket.listenerCount('drain'), 1)
  const rpc = assert.rejects(
    prepared.waitForAcknowledgement(),
    /request unavailable/,
  )
  await f.guard.revokeAndDrain()
  await rpc
  assert.equal(f.socket.listenerCount('drain'), 0)
  assert.equal(f.socket.commands.length, 0)
})

for (const [action, args, refusal] of [
  [
    'set_temperature',
    { heater: 'chamber', target_c: 30 },
    'unsupported-action',
  ],
  ['set_fan', { fan: 'aux', percent: 50 }, 'unsupported-action'],
  ['start_print', { file: '../fixture.gcode' }, 'invalid-command'],
  ['emergency_stop', {}, 'unsupported-action'],
] satisfies Array<[ExtendedControlAction, Record<string, unknown>, string]>) {
  test(`guarded ${action} refuses ${refusal} before any write`, async (t) => {
    const f = await fixture(t)
    await assert.rejects(f.preflight(action, args), { refusal })
    assert.equal(f.socket.commands.length, 0)
  })
}

test('a failing MQTT close poisons the guard and retains the exclusive journal', async (t) => {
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
  await assert.rejects(f.guard.revokeAndDrain(), failure)
  assert.equal(f.guard.inspect().state, 'poisoned')
  assert.throws(() => openGuardedJournal(f.journalInput), /already owned/)
  assert.equal(f.socket.commands.length, 0)
})
