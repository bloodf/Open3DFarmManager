import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { openFixedPhrozenControl } from '../../packages/connector/src/phrozen/control-driver.ts'
import { provisionPhrozenPrinter } from '../../packages/connector/src/control/printer-binding.ts'
import { createAttemptWriterRegistry } from '../../packages/connector/src/control/attempt-writer-registry.ts'
import { startPhrozenSimulator } from '../../packages/sim-tools/src/phrozen-simulator.ts'
import fixture from '../fixtures/phrozen/synthetic-revo-14k-v153.json' with { type: 'json' }

async function setup(t: TestContext, closeFailure?: RegExp) {
  const sim = await startPhrozenSimulator(structuredClone(fixture))
  t.after(sim.close)
  sim.beginPrint('part.ctb')
  const binding = provisionPhrozenPrinter(
    {
      assignment_id: randomUUID(),
      farm_id: randomUUID(),
      agent_id: randomUUID(),
      printer_key: 'revo',
    },
    {
      family: 'phrozen',
      printerKey: 'revo',
      origin: `ws://127.0.0.1:${sim.wsPort}`,
      discoveryPort: sim.udpPort,
      simulated: true,
      expect: {
        id: fixture.Id,
        board: fixture.Data.MainboardID,
        model: 'Sonic Mighty Revo 14K',
        firmware: 'V153',
      },
    },
  )
  const controller = new AbortController()
  const fixed = openFixedPhrozenControl({
    binding,
    connectionGeneration: 1,
    clock: { monotonicNow: () => performance.now() },
    publish() {},
    signal: controller.signal,
    phrozenQualifiedWrites: [
      { model: 'Sonic Mighty Revo 14K', firmwareVersion: 'V153' },
    ],
  })
  const registry = createAttemptWriterRegistry()
  const writer = registry.register({
    journal: 'j',
    epoch: 'e',
    attempt: 'a',
    printer: 'p',
  })
  await registry.retain(writer, () => fixed.prepare())
  t.after(() =>
    closeFailure ? assert.rejects(fixed.close(), closeFailure) : fixed.close(),
  )
  const prepare = () =>
    registry.retain(writer, () =>
      fixed.driver.guardedExecute!(
        'cancel',
        {},
        { binding, signal: controller.signal },
      ),
    )
  const revoke = () =>
    registry.revoke(writer, {
      cancel: () => controller.abort(),
      close: () => fixed.close(),
    })
  return { sim, binding, fixed, controller, registry, writer, prepare, revoke }
}

test('failed Phrozen opening settles before close without preventing a later attempt', async (t) => {
  const sim = await startPhrozenSimulator(structuredClone(fixture))
  t.after(sim.close)
  sim.beginPrint('part.ctb')
  const scope = {
    assignment_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    printer_key: 'revo',
  }
  const local = {
    family: 'phrozen' as const,
    printerKey: 'revo',
    origin: `ws://127.0.0.1:${sim.wsPort}`,
    discoveryPort: sim.udpPort,
    simulated: true,
    expect: {
      id: fixture.Id,
      board: fixture.Data.MainboardID,
      model: 'Sonic Mighty Revo 14K',
      firmware: 'V153',
    },
  }
  const open = (id: string) =>
    openFixedPhrozenControl({
      binding: provisionPhrozenPrinter(scope, {
        ...local,
        expect: { ...local.expect, id },
      }),
      connectionGeneration: 1,
      clock: { monotonicNow: () => performance.now() },
      publish() {},
      signal: new AbortController().signal,
    })
  const failed = open('different-id')
  await assert.rejects(failed.prepare(), /identity mismatch/)
  await failed.close()
  const pending = open(fixture.Id)
  let openingSettled = false
  const preparing = pending.prepare().finally(() => {
    openingSettled = true
  })
  const rejected = assert.rejects(preparing)
  await pending.close()
  assert.equal(openingSettled, true)
  await rejected
  const next = open(fixture.Id)
  try {
    await next.prepare()
  } finally {
    await next.close()
  }
  assert.deepEqual(
    sim.commands.filter((cmd) => [128, 129, 130, 131].includes(cmd)),
    [],
  )
})

test('Phrozen prepared STOP sends the exact SDCP command once at the real guard handoff', async (t) => {
  const s = await setup(t)
  const frames: string[] = []
  const original = WebSocket.prototype.send
  t.mock.method(
    WebSocket.prototype,
    'send',
    function (this: WebSocket, frame: string) {
      if (JSON.parse(frame).Data.Cmd === 130) frames.push(frame)
      return original.call(this, frame)
    },
  )
  const operation = await s.prepare()
  assert.ok(operation)
  assert.deepEqual(frames, [])
  assert.equal(s.sim.commands.includes(130), false)
  s.registry.handoff(s.writer, s.registry.issuePermit(s.writer), operation.send)
  assert.equal(frames.length, 1)
  const frame = JSON.parse(frames[0]!)
  assert.deepEqual(frame, {
    Id: fixture.Id,
    Topic: `sdcp/request/${fixture.Data.MainboardID}`,
    Data: {
      Cmd: 130,
      Data: {},
      RequestID: frame.Data.RequestID,
      MainboardID: fixture.Data.MainboardID,
      TimeStamp: frame.Data.TimeStamp,
      From: 0,
    },
  })
  assert.match(frame.Data.RequestID, /^[a-f0-9]{16}$/)
  assert.equal(Number.isInteger(frame.Data.TimeStamp), true)
  assert.throws(operation.send)
  assert.deepEqual(
    await s.registry.retain(s.writer, operation.waitForAcknowledgement),
    { acknowledged: true },
  )
  assert.deepEqual(
    s.sim.commands.filter((x) => x === 130),
    [130],
  )
  await s.revoke()
  await s.registry.waitForDrain(s.writer)
  assert.equal(s.registry.inspect(s.writer).state, 'quiescent')
  assert.equal(s.registry.inspect(s.writer).evidence?.outcome, 'unknown')
})

test('revoked Phrozen closure cannot send and delayed actual transport close prevents quiescence', async (t) => {
  const s = await setup(t)
  const operation = await s.prepare()
  assert.ok(operation)
  const releases: (() => void)[] = []
  const original = WebSocket.prototype.close
  const mock = t.mock.method(
    WebSocket.prototype,
    'close',
    function (this: WebSocket, ...args: Parameters<WebSocket['close']>) {
      releases.push(() => original.apply(this, args))
    },
  )
  try {
    const revoked = s.revoke()
    let drained = false
    void s.registry.waitForDrain(s.writer).then(() => {
      drained = true
    })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(drained, false)
    assert.equal(s.registry.inspect(s.writer).state, 'revoking')
    assert.throws(operation.send)
    assert.equal(s.sim.commands.includes(130), false)
    mock.mock.restore()
    for (const release of releases) release()
    await revoked
    await s.registry.waitForDrain(s.writer)
    assert.equal(drained, true)
    assert.equal(s.sim.commands.includes(130), false)
  } finally {
    mock.mock.restore()
    for (const release of releases) release()
  }
})

test('unsupported guarded Phrozen actions refuse before any command send', async (t) => {
  const s = await setup(t)
  for (const action of ['pause', 'resume', 'start_print'] as const) {
    await assert.rejects(
      s.fixed.driver.guardedExecute!(
        action,
        {},
        { binding: s.binding, signal: s.controller.signal },
      ),
      { refusal: 'unsupported-action' },
    )
  }
  assert.deepEqual(
    s.sim.commands.filter((x) => [128, 129, 130, 131].includes(x)),
    [],
  )
  await s.revoke()
})

test('failed Phrozen transport close poisons the real guard and stays failed', async (t) => {
  const s = await setup(t, /close failed/)
  const operation = await s.prepare()
  assert.ok(operation)
  const sockets = new Set<WebSocket>()
  const original = WebSocket.prototype.close
  const mock = t.mock.method(
    WebSocket.prototype,
    'close',
    function (this: WebSocket) {
      sockets.add(this)
      throw new Error('close failed')
    },
  )
  try {
    await assert.rejects(s.revoke(), /close failed/)
    await assert.rejects(s.registry.waitForDrain(s.writer), /close failed/)
    assert.equal(s.registry.inspect(s.writer).state, 'poisoned')
    assert.equal(s.registry.inspect(s.writer).evidence, null)
    assert.throws(operation.send)
    mock.mock.restore()
    await Promise.all(
      [...sockets].map(
        (socket) =>
          new Promise<void>((resolve) => {
            socket.addEventListener('close', () => resolve(), { once: true })
            original.call(socket)
          }),
      ),
    )
    await assert.rejects(s.fixed.close(), /close failed/)
    assert.equal(s.sim.commands.includes(130), false)
  } finally {
    mock.mock.restore()
    for (const socket of sockets)
      if (socket.readyState < WebSocket.CLOSING) original.call(socket)
  }
})

test('revocation during a retained Phrozen preflight drains its actual socket and ignores a delayed callback', async (t) => {
  const s = await setup(t)
  const send = WebSocket.prototype.send
  const close = WebSocket.prototype.close
  const sockets = new Set<WebSocket>()
  const delayedClose: (() => void)[] = []
  let delayedCallback: (() => void) | undefined
  let networkWrites = 0
  const sendMock = t.mock.method(
    WebSocket.prototype,
    'send',
    function (this: WebSocket, frame: string) {
      const request = JSON.parse(frame)
      if (request.Data.Cmd === 1) {
        const socket = this
        delayedCallback = () =>
          socket.dispatchEvent(
            new MessageEvent('message', {
              data: JSON.stringify({
                Topic: `sdcp/response/${fixture.Data.MainboardID}`,
                Data: {
                  Cmd: 1,
                  MainboardID: fixture.Data.MainboardID,
                  RequestID: request.Data.RequestID,
                  Data: { Ack: 0 },
                },
              }),
            }),
          )
        return
      }
      networkWrites++
      return send.call(this, frame)
    },
  )
  const closeMock = t.mock.method(
    WebSocket.prototype,
    'close',
    function (this: WebSocket, ...args: Parameters<WebSocket['close']>) {
      sockets.add(this)
      delayedClose.push(() => close.apply(this, args))
    },
  )
  const restore = () => {
    sendMock.mock.restore()
    closeMock.mock.restore()
    for (const release of delayedClose.splice(0)) release()
  }
  t.after(restore)
  try {
    const preparing = s.prepare()
    const rejected = assert.rejects(preparing)
    const deadline = performance.now() + 2000
    while (!delayedCallback) {
      assert.ok(performance.now() < deadline)
      await new Promise((resolve) => setImmediate(resolve))
    }
    const revoked = s.revoke()
    let drained = false
    const drain = s.registry.waitForDrain(s.writer)
    const failedDrain = assert.rejects(drain)
    void drain.then(
      () => {
        drained = true
      },
      () => {
        drained = true
      },
    )
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(drained, false)
    delayedCallback()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(drained, false)
    assert.equal(networkWrites, 0)
    assert.equal(s.sim.commands.includes(130), false)
    assert.ok(sockets.size > 0)
    restore()
    await revoked
    await rejected
    await failedDrain
    assert.equal(s.registry.inspect(s.writer).state, 'poisoned')
    assert.equal(s.registry.inspect(s.writer).evidence, null)
    assert.equal(networkWrites, 0)
  } finally {
    restore()
  }
})

test('Phrozen guardedPauseOnce cancel keeps the legacy stopped status and real acknowledgement', async (t) => {
  const s = await setup(t)
  const operation = await s.registry.retain(s.writer, () =>
    s.fixed.driver.guardedPauseOnce!({
      action: 'cancel',
      binding: s.binding,
      signal: s.controller.signal,
    }),
  )
  assert.ok(operation)
  assert.equal(s.sim.commands.includes(130), false)
  s.registry.handoff(s.writer, s.registry.issuePermit(s.writer), operation.send)
  assert.deepEqual(
    await s.registry.retain(s.writer, operation.waitForAcknowledgement),
    { acknowledged: true },
  )
  assert.equal(
    (s.sim.state().status.PrintInfo as Record<string, unknown>).Status,
    8,
  )
  assert.deepEqual(s.sim.state().status.CurrentStatus, [0])
  await s.revoke()
  await s.registry.waitForDrain(s.writer)
})

test('a lost guarded Phrozen STOP reply remains unknown and is never retried', async (t) => {
  const s = await setup(t)
  s.sim.misbehave(130, 'drop')
  const operation = await s.prepare()
  assert.ok(operation)
  s.registry.handoff(s.writer, s.registry.issuePermit(s.writer), operation.send)
  await assert.rejects(operation.waitForAcknowledgement(), /response-lost/)
  assert.deepEqual(
    s.sim.commands.filter((cmd) => cmd === 130),
    [130],
  )
  await s.revoke()
  await s.registry.waitForDrain(s.writer)
  assert.equal(s.registry.inspect(s.writer).evidence?.outcome, 'unknown')
  assert.deepEqual(
    s.sim.commands.filter((cmd) => cmd === 130),
    [130],
  )
})
