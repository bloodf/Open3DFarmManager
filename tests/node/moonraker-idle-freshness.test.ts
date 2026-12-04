import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  createMoonrakerSubscription,
  type MoonrakerEvent,
} from '../../packages/connector/src/moonraker/subscription.ts'
import { serveWsTestServer, type WsTestSocket } from '../unit/ws-serve.ts'

async function until(check: () => boolean) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return
    await delay(5)
  }
  assert.fail('Loopback observation did not arrive')
}

async function fixture(t: TestContext) {
  let now = 1000
  const wallBase = Date.now()
  t.mock.method(performance, 'now', () => now)
  t.mock.method(Date, 'now', () => wallBase + now)
  const status = {
    webhooks: { state: 'ready' },
    print_stats: { state: 'standby' },
    virtual_sdcard: { progress: 0 },
  }
  let socket: WsTestSocket | undefined
  let sourceTime = 1
  let completeReads = 0
  let rawReads = 0
  let answerComplete = true
  const events: MoonrakerEvent[] = []
  const unexpected: string[] = []
  const server = await serveWsTestServer({
    http(request) {
      if (new URL(request.url).pathname === '/server/info')
        return Response.json({
          result: { klippy_connected: true, klippy_state: 'ready' },
        })
      unexpected.push(request.url)
      return new Response(null, { status: 404 })
    },
    upgrade: () => true,
    onMessage(connection, wire) {
      socket = connection
      const { id, method } = JSON.parse(wire)
      const reply = (result: unknown) =>
        connection.send(JSON.stringify({ jsonrpc: '2.0', id, result }))
      if (method === 'server.connection.identify') {
        reply({ connection_id: 1 })
        return
      }
      if (
        method === 'printer.objects.subscribe' ||
        method === 'printer.objects.query'
      ) {
        if (answerComplete) {
          completeReads++
          reply({ eventtime: sourceTime++, status })
        }
        return
      }
      unexpected.push(method)
    },
  })
  const controller = new AbortController()
  const subscription = createMoonrakerSubscription({
    assignment: {
      printerKey: 'idle',
      origin: `http://127.0.0.1:${server.port}`,
    },
    allowedOrigins: [`http://127.0.0.1:${server.port}`],
    limits: {
      maxMessageBytes: 8192,
      connectTimeoutMs: 1000,
      requestTimeoutMs: 1000,
      staleAfterMs: 5000,
      reconnectMinMs: 100,
      reconnectMaxMs: 100,
    },
    signal: controller.signal,
    onRawObservation() {
      rawReads++
    },
    onEvent(event) {
      events.push(event)
    },
  })
  t.after(async () => {
    controller.abort()
    await subscription.done
    await server.stop()
    assert.deepEqual(unexpected, [])
  })
  await until(() => rawReads === 1)
  const snapshots = () => events.filter((event) => event.kind === 'snapshot')
  return {
    snapshots,
    async complete(at: number) {
      now = at
      const previous = rawReads
      subscription.requestCompleteRefresh()
      await until(() => rawReads > previous)
    },
    async delta(at: number) {
      now = at
      answerComplete = false
      const previous = rawReads
      socket!.send(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'notify_status_update',
          params: [{ virtual_sdcard: { progress: 0 } }, sourceTime++],
        }),
      )
      await until(() => rawReads > previous)
    },
    async disconnect() {
      socket!.terminate()
      await until(() =>
        events.some(
          (event) =>
            event.kind === 'unavailable' && event.reason !== 'connecting',
        ),
      )
    },
    completeReads: () => completeReads,
    advance(at: number) {
      now = at
    },
  }
}

test('new unchanged complete observations keep durable idle snapshots bounded and fresh beyond 120s', async (t) => {
  const runtime = await fixture(t)
  for (const at of [11_000, 31_000, 60_999]) await runtime.complete(at)
  assert.equal(runtime.snapshots().length, 1, 'Short-term fingerprint dedup')
  await runtime.complete(61_000)
  await runtime.complete(91_000)
  await runtime.complete(121_000)
  await runtime.complete(151_000)
  assert.equal(runtime.completeReads(), 8)
  const snapshots = runtime.snapshots()
  assert.equal(snapshots.length, 3, 'One durable refresh per minute')
  assert.deepEqual(
    snapshots.map((event) => event.printer.observedAt),
    [
      snapshots[0]!.printer.observedAt,
      snapshots[0]!.printer.observedAt + 60_000,
      snapshots[0]!.printer.observedAt + 120_000,
    ],
  )
  assert.equal(snapshots.at(-1)!.printer.state, 'idle')
})

test('elapsed time, unchanged deltas and disconnect cannot refresh without new complete evidence', async (t) => {
  const runtime = await fixture(t)
  const first = runtime.snapshots()[0]!
  runtime.advance(61_000)
  await delay(10)
  assert.equal(
    runtime.snapshots().length,
    1,
    'No timer-only cached publication',
  )
  await runtime.delta(131_000)
  assert.equal(
    runtime.snapshots().length,
    1,
    'A delta cannot earn periodic refresh',
  )
  assert.equal(runtime.completeReads(), 1)
  assert.ok(Date.now() - first.printer.observedAt > 120_000)
  await runtime.disconnect()
  runtime.advance(251_000)
  assert.deepEqual(runtime.snapshots(), [first])
})
