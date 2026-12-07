import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setImmediate as turn } from 'node:timers/promises'
import test, { afterEach, beforeEach, mock } from 'node:test'
import WebSocket from 'ws'
import { createJournalLifetime } from '../../packages/connector/src/control/journal-lifetime.ts'
import { createPrinterBindingRegistry } from '../../packages/connector/src/control/printer-binding.ts'
import { openFixedMoonrakerPause } from '../../packages/connector/src/moonraker/pause-driver.ts'
import { pauseFixture } from '../../packages/connector/test/moonraker-pause-fixture.ts'

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }))
afterEach(() => {
  mock.restoreAll()
  mock.timers.reset()
})
async function fixture(mode: Parameters<typeof pauseFixture>[0] = {}) {
  const remote = await pauseFixture(mode)
  const binding = createPrinterBindingRegistry({
    allowedOrigins: [remote.origin],
  }).provision({
    assignment_id: randomUUID(),
    agent_id: randomUUID(),
    farm_id: randomUUID(),
    printer_key: 'fake-only',
    moonraker_origin: remote.origin,
  })
  const signal = new AbortController()
  const fixed = openFixedMoonrakerPause({
    binding,
    allowedOrigins: [remote.origin],
    connectionGeneration: 7,
    limits: {
      maxMessageBytes: 4096,
      connectTimeoutMs: 500,
      requestTimeoutMs: 500,
      staleAfterMs: 2000,
      reconnectMinMs: 100,
      reconnectMaxMs: 100,
    },
    clock: { monotonicNow: () => performance.now() },
    publish() {},
    signal: signal.signal,
    objects: ['extruder', 'heater_bed', 'virtual_sdcard'],
  })
  let released = false
  const guard = createJournalLifetime({}, () => {
    released = true
  })
  const writer = guard.register(
    {
      journal: 'journal',
      epoch: 'epoch',
      attempt: randomUUID(),
      printer: 'fake-only',
    },
    {
      cancel: () => signal.abort(),
      close: () => fixed.close(),
    },
  )
  await guard.retain(writer, () => fixed.prepare())
  return {
    remote,
    binding,
    signal,
    fixed,
    guard,
    writer,
    released: () => released,
    async prepare(
      action: Parameters<
        NonNullable<typeof fixed.driver.guardedExecute>
      >[0] = 'pause',
      args = {},
    ) {
      return guard.retain(writer, () =>
        fixed.driver.guardedExecute!(action, args, {
          binding,
          signal: signal.signal,
        }),
      )
    },
    async cleanup() {
      try {
        await guard.revokeAndDrain()
      } finally {
        await fixed.close()
        await remote.close()
      }
    },
  }
}

test('actual factory encloses one exact pause frame in the real guard handoff; legacy audit survives', async () => {
  const f = await fixture()
  try {
    const prepared = await f.prepare()
    assert.ok(prepared)
    assert.equal(Object.isFrozen(prepared), true)
    assert.deepEqual(
      f.remote.requests.map((r) => r.method),
      ['printer.objects.query'],
    )
    const sentMono = performance.now()
    f.guard.handoff(f.writer, f.guard.issuePermit(f.writer), prepared.send)
    assert.deepEqual(
      await f.guard.retain(f.writer, prepared.waitForAcknowledgement),
      { acknowledged: true },
    )
    assert.deepEqual(f.remote.requests[1], {
      jsonrpc: '2.0',
      id: 2,
      method: 'printer.print.pause',
    })
    const state = await f.fixed.driver.waitForPaused({
      binding: f.binding,
      signal: f.signal.signal,
      after: { connectionGeneration: 7, sequence: 1, sentMono },
    })
    assert.equal(state?.printState, 'paused')
    assert.throws(prepared.send)
  } finally {
    await f.cleanup()
  }
})

test('mutable caller arguments are captured before preflight and produce one literal script', async () => {
  const f = await fixture()
  try {
    const args = { percent: 80 }
    const work = f.prepare('set_speed', args)
    args.percent = 120
    const prepared = await work
    assert.ok(prepared)
    assert.equal(f.remote.requests.length, 1)
    f.guard.handoff(f.writer, f.guard.issuePermit(f.writer), prepared.send)
    await prepared.waitForAcknowledgement()
    assert.deepEqual(f.remote.requests[1], {
      jsonrpc: '2.0',
      id: 2,
      method: 'printer.gcode.script',
      params: { script: 'M220 S80' },
    })
  } finally {
    await f.cleanup()
  }
})

test('revocation invalidates prepared closure without a later control frame', async () => {
  const f = await fixture()
  try {
    const prepared = await f.prepare()
    assert.ok(prepared)
    const permit = f.guard.issuePermit(f.writer)
    const drain = f.guard.revokeAndDrain()
    assert.throws(() => f.guard.handoff(f.writer, permit, prepared.send))
    await drain
    assert.throws(prepared.send)
    assert.deepEqual(
      f.remote.requests.map((r) => r.method),
      ['printer.objects.query'],
    )
    assert.equal(f.released(), true)
  } finally {
    await f.cleanup()
  }
})

test('delayed native send callback and transport close each hold real owner drain', async () => {
  const f = await fixture()
  const originalSend = WebSocket.prototype.send
  const originalTerminate = WebSocket.prototype.terminate
  let callback: (() => void) | undefined
  let terminate: (() => void) | undefined
  try {
    const prepared = await f.prepare()
    assert.ok(prepared)
    mock.method(
      WebSocket.prototype,
      'send',
      function (this: WebSocket, ...args: Parameters<WebSocket['send']>) {
        if (!this.url) return Reflect.apply(originalSend, this, args)
        const done = args.at(-1)
        assert.equal(typeof done, 'function')
        args[args.length - 1] = () => {
          callback = () => {
            if (typeof done === 'function') done()
          }
        }
        return Reflect.apply(originalSend, this, args)
      },
    )
    f.guard.handoff(f.writer, f.guard.issuePermit(f.writer), prepared.send)
    await prepared.waitForAcknowledgement()
    assert.ok(callback)
    mock.method(WebSocket.prototype, 'terminate', function (this: WebSocket) {
      terminate = () => originalTerminate.call(this)
    })
    let drained = false
    const drain = f.guard.revokeAndDrain().then(() => {
      drained = true
    })
    await turn()
    assert.equal(drained, false)
    assert.ok(terminate)
    terminate()
    await turn()
    assert.equal(drained, false)
    callback()
    await drain
    assert.equal(f.released(), true)
  } finally {
    mock.restoreAll()
    terminate?.()
    callback?.()
    await f.cleanup()
  }
})

test('configuration and pauseOnce refuse without command writes', async () => {
  const f = await fixture()
  try {
    await assert.rejects(
      f.fixed.driver.guardedExecute!(
        'config_write',
        { restart: true },
        { binding: f.binding, signal: f.signal.signal },
      ),
      /configuration writes unavailable/,
    )
    await assert.rejects(
      f.fixed.driver.guardedPauseOnce!({
        binding: f.binding,
        signal: f.signal.signal,
      }),
      /pauseOnce unavailable/,
    )
    assert.deepEqual(
      f.remote.requests.map((r) => r.method),
      ['printer.objects.query'],
    )
  } finally {
    await f.cleanup()
  }
})

test('failed transport close poisons owner and never releases its journal', async () => {
  const f = await fixture()
  const originalTerminate = WebSocket.prototype.terminate
  let transport: WebSocket | undefined
  try {
    mock.method(WebSocket.prototype, 'terminate', function (this: WebSocket) {
      transport = this
      throw new Error('close failed')
    })
    await assert.rejects(f.guard.revokeAndDrain(), /close failed/)
    assert.equal(f.guard.inspect().state, 'poisoned')
    assert.equal(f.released(), false)
    await assert.rejects(f.fixed.close(), /close failed/)
  } finally {
    mock.restoreAll()
    if (transport) originalTerminate.call(transport)
    await f.fixed.closed
    await f.remote.close()
  }
})

test('revocation owns pending read preflight and delayed close without starting print', async () => {
  let observed!: () => void
  const read = new Promise<void>((resolve) => {
    observed = resolve
  })
  const f = await fixture({
    query(index) {
      if (index === 2) {
        observed()
        return true
      }
      return false
    },
  })
  const originalTerminate = WebSocket.prototype.terminate
  let terminate: (() => void) | undefined
  try {
    // Dispatcher retains expected driver refusal as a handled command result.
    const preflight = f.guard.retain(f.writer, async () => {
      await assert.rejects(
        f.fixed.driver.guardedExecute!(
          'start_print',
          { file: 'part.gcode' },
          { binding: f.binding, signal: f.signal.signal },
        ),
      )
    })
    await read
    mock.method(WebSocket.prototype, 'terminate', function (this: WebSocket) {
      terminate = () => originalTerminate.call(this)
    })
    let drained = false
    const drain = f.guard.revokeAndDrain().then(() => {
      drained = true
    })
    await turn()
    assert.equal(drained, false)
    assert.ok(terminate)
    terminate()
    await preflight
    await drain
    assert.deepEqual(
      f.remote.requests.map((r) => r.method),
      ['printer.objects.query', 'printer.objects.query'],
    )
    assert.equal(f.released(), true)
  } finally {
    mock.restoreAll()
    terminate?.()
    await f.cleanup()
  }
})

test('a throwing native send remains uncertain and poisons close without retry', async () => {
  const f = await fixture()
  try {
    const prepared = await f.prepare()
    assert.ok(prepared)
    mock.method(WebSocket.prototype, 'send', () => {
      throw new Error('native send failed')
    })
    assert.throws(
      () =>
        f.guard.handoff(f.writer, f.guard.issuePermit(f.writer), prepared.send),
      /native send failed/,
    )
    await assert.rejects(f.guard.revokeAndDrain(), /native send failed/)
    await assert.rejects(f.fixed.close(), /native send failed/)
    assert.equal(f.guard.inspect().state, 'poisoned')
    assert.equal(f.released(), false)
    assert.deepEqual(
      f.remote.requests.map((r) => r.method),
      ['printer.objects.query'],
    )
  } finally {
    mock.restoreAll()
    await f.fixed.closed
    await f.remote.close()
  }
})

for (const [action, args, expected] of [
  ['resume', {}, { jsonrpc: '2.0', id: 2, method: 'printer.print.resume' }],
  ['cancel', {}, { jsonrpc: '2.0', id: 2, method: 'printer.print.cancel' }],
  [
    'emergency_stop',
    {},
    { jsonrpc: '2.0', id: 2, method: 'printer.emergency_stop' },
  ],
  [
    'home',
    { axes: ['x', 'y'] },
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'printer.gcode.script',
      params: { script: 'G28 X Y' },
    },
  ],
] satisfies Array<
  [
    Parameters<
      NonNullable<
        ReturnType<typeof openFixedMoonrakerPause>['driver']['guardedExecute']
      >
    >[0],
    Record<string, unknown>,
    object,
  ]
>) {
  test(`guarded ${action} preserves literal local-reference frame`, async () => {
    const f = await fixture()
    try {
      const prepared = await f.prepare(action, args)
      assert.ok(prepared)
      assert.equal(f.remote.requests.length, 1)
      f.guard.handoff(f.writer, f.guard.issuePermit(f.writer), prepared.send)
      await prepared.waitForAcknowledgement()
      assert.deepEqual(f.remote.requests[1], expected)
      assert.equal(f.remote.requests.length, 2)
    } finally {
      await f.cleanup()
    }
  })
}
