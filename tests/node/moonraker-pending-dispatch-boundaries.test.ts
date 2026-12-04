import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { PrinterState } from '@open3dfarmmanager/farm-protocol'
import {
  hasMoonrakerPendingDispatch,
  registerMoonrakerPendingDispatch,
  type PendingDispatchResolver,
} from '../../packages/connector/src/moonraker/pending-dispatch.ts'
import { createMoonrakerSubscription } from '../../packages/connector/src/moonraker/subscription.ts'
import { serveWsTestServer, type WsTestSocket } from '../unit/ws-serve.ts'

/** Registers for the length of one test: the registry is process-wide. */
function register(t: TestContext, resolver: PendingDispatchResolver) {
  const withdraw = registerMoonrakerPendingDispatch(resolver)
  t.after(withdraw)
  return withdraw
}

test('no resolver means no pending dispatch', () => {
  assert.equal(hasMoonrakerPendingDispatch('printer-a'), false)
})

test('a pending dispatch is claimed only for the exact printer key', (t) => {
  register(t, (printerKey) => printerKey === 'printer-a')
  assert.equal(hasMoonrakerPendingDispatch('printer-a'), true)
  for (const other of [
    'printer-b',
    'printer',
    'printer-a ',
    'Printer-A',
    'printer-a2',
    '',
  ])
    assert.equal(hasMoonrakerPendingDispatch(other), false, `key "${other}"`)
})

test('repeated queries follow the current marker and never latch a claim', (t) => {
  let outstanding = true
  const asked: string[] = []
  register(t, (printerKey) => {
    asked.push(printerKey)
    return outstanding
  })
  assert.equal(hasMoonrakerPendingDispatch('printer-a'), true)
  assert.equal(hasMoonrakerPendingDispatch('printer-a'), true)
  outstanding = false
  assert.equal(hasMoonrakerPendingDispatch('printer-a'), false)
  outstanding = true
  assert.equal(hasMoonrakerPendingDispatch('printer-a'), true)
  assert.deepEqual(asked, Array(4).fill('printer-a'))
})

test('an unreadable marker claims nothing and keeps no earlier claim', (t) => {
  let readable = true
  register(t, () => {
    if (!readable) throw new Error('Collection journal unavailable')
    return true
  })
  assert.equal(hasMoonrakerPendingDispatch('printer-a'), true)
  readable = false
  assert.equal(hasMoonrakerPendingDispatch('printer-a'), false)
})

test('an unreadable marker does not hide another resolver claim', (t) => {
  register(t, () => {
    throw new Error('Collection journal unavailable')
  })
  register(t, (printerKey) => printerKey === 'printer-a')
  assert.equal(hasMoonrakerPendingDispatch('printer-a'), true)
  assert.equal(hasMoonrakerPendingDispatch('printer-b'), false)
})

test('withdrawing removes only that resolver, even when repeated', (t) => {
  let firstAsked = 0
  const first = register(t, () => {
    firstAsked++
    return true
  })
  const second = register(t, (printerKey) => printerKey === 'printer-b')
  first()
  first()
  assert.equal(hasMoonrakerPendingDispatch('printer-a'), false)
  assert.equal(hasMoonrakerPendingDispatch('printer-b'), true)
  assert.equal(firstAsked, 0)
  second()
  assert.equal(hasMoonrakerPendingDispatch('printer-b'), false)
})

type Status = {
  webhooks: { state: string }
  print_stats: Record<string, unknown>
  virtual_sdcard: { progress: number }
}

/** Synthetic loopback Moonraker that records every request it receives. */
async function moonraker(t: TestContext, state: 'complete' | 'standby') {
  const status: Status = {
    webhooks: { state: 'ready' },
    print_stats: { state, filename: 'part.gcode' },
    virtual_sdcard: { progress: state === 'complete' ? 1 : 0 },
  }
  const http: string[] = []
  const rpc: string[] = []
  let eventtime = 1
  let current: WsTestSocket | undefined
  const server = await serveWsTestServer({
    http(request) {
      http.push(`${request.method} ${new URL(request.url).pathname}`)
      return Response.json({
        result: { klippy_connected: true, klippy_state: 'ready' },
      })
    },
    upgrade: () => true,
    onMessage(socket, raw) {
      const call = JSON.parse(raw)
      rpc.push(call.method)
      current = socket
      socket.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: call.id,
          result:
            call.method === 'server.connection.identify'
              ? { connection_id: 1 }
              : { eventtime: ++eventtime, status },
        }),
      )
    },
  })
  const controller = new AbortController()
  const snapshots: PrinterState[] = []
  const origin = `http://127.0.0.1:${server.port}`
  const subscription = createMoonrakerSubscription({
    assignment: { printerKey: 'printer-a', origin },
    allowedOrigins: [origin],
    limits: {
      maxMessageBytes: 4096,
      connectTimeoutMs: 1000,
      requestTimeoutMs: 1000,
      staleAfterMs: 5000,
      reconnectMinMs: 100,
      reconnectMaxMs: 100,
    },
    jobFields: true,
    signal: controller.signal,
    onEvent(event) {
      if (event.kind === 'snapshot') snapshots.push(event.printer)
    },
  })
  t.after(async () => {
    controller.abort()
    await subscription.done
    await server.stop()
  })
  async function next(count: number) {
    const deadline = performance.now() + 5000
    while (snapshots.length < count) {
      assert.ok(performance.now() < deadline, `No snapshot ${count}`)
      await delay(10)
    }
    return snapshots[count - 1]!
  }
  return {
    status,
    snapshots,
    next,
    /** Pushes a status notification that leaves the job state unchanged. */
    push(progress: number) {
      status.virtual_sdcard = { progress }
      current!.send(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'notify_status_update',
          params: [
            {
              print_stats: { state: status.print_stats.state },
              virtual_sdcard: { progress },
            },
            ++eventtime,
          ],
        }),
      )
    },
    drop: () => current!.terminate(),
    /** The subscription only identifies, subscribes and reads. */
    assertReadOnly() {
      assert.ok(rpc.length > 0)
      for (const method of rpc)
        assert.match(
          method,
          /^(server\.connection\.identify|printer\.objects\.(list|query|subscribe))$/,
        )
      for (const request of http) assert.match(request, /^GET /)
    },
  }
}

const unconfirmed: readonly [
  string,
  'complete' | 'standby',
  (t: TestContext) => void,
][] = [
  [
    'only another printer has a pending dispatch',
    'complete',
    (t) => void register(t, (printerKey) => printerKey === 'printer-b'),
  ],
  [
    'the pending dispatch marker is unreadable',
    'complete',
    (t) =>
      void register(t, () => {
        throw new Error('Collection journal unavailable')
      }),
  ],
  ['the resolver was withdrawn', 'complete', (t) => register(t, () => true)()],
  [
    'the pending start has produced no terminal job',
    'standby',
    (t) => void register(t, () => true),
  ],
]

for (const [name, state, arrange] of unconfirmed)
  test(`no job is confirmed when ${name}`, async (t) => {
    arrange(t)
    const printer = await moonraker(t, state)
    await printer.next(1)
    printer.push(0.5)
    await printer.next(2)
    assert.deepEqual(
      printer.snapshots.map((snapshot) => snapshot.lastJob),
      [undefined, undefined],
    )
    printer.assertReadOnly()
  })

test('duplicate and reconnected observations repeat one completion without commands', async (t) => {
  let asked = 0
  register(t, (printerKey) => {
    asked++
    return printerKey === 'printer-a'
  })
  const printer = await moonraker(t, 'complete')
  const first = await printer.next(1)
  assert.equal(first.lastJob?.outcome, 'completed')
  assert.equal(first.lastJob.filename, 'part.gcode')
  assert.equal(first.lastJob.endedAt, first.observedAt)
  // A later wall clock would expose a second completion as a new end time.
  await delay(5)
  printer.push(0.99)
  await printer.next(2)
  printer.drop()
  await printer.next(3)
  assert.deepEqual(
    printer.snapshots.map((snapshot) => snapshot.lastJob),
    Array(3).fill(first.lastJob),
  )
  assert.equal(asked, 1)
  printer.assertReadOnly()
})

test('a terminal job first seen after reconnect does not confirm a pending start', async (t) => {
  register(t, () => true)
  const printer = await moonraker(t, 'standby')
  await printer.next(1)
  printer.status.print_stats = { state: 'complete', filename: 'other.gcode' }
  printer.status.virtual_sdcard = { progress: 1 }
  printer.drop()
  await printer.next(2)
  assert.deepEqual(
    printer.snapshots.map((snapshot) => snapshot.lastJob),
    [undefined, undefined],
  )
  printer.assertReadOnly()
})
