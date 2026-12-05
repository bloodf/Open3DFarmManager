import { test, expect } from 'vitest'
import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import type { Duplex } from 'node:stream'

// Opt-in resource diagnostics stay outside the checkout.
function recordResource(value: object) {
  const ledger = process.env.MOONRAKER_TEST_LEDGER
  if (ledger) appendFileSync(ledger, JSON.stringify(value) + '\n')
}
import { createMoonrakerSubscription } from '../../packages/connector/src/moonraker/subscription.ts'
import { serveWsTestServer, type WsTestSocket } from './ws-serve.ts'
import { collectStream } from './streams.ts'
import type {
  MoonrakerEvent,
  RawMoonrakerObservation,
  RawMoonrakerUnavailable,
} from '../../packages/connector/src/moonraker/subscription.ts'
import { validateMoonrakerInput } from '../../packages/connector/src/moonraker/client.ts'

const status = {
  webhooks: { state: 'ready' },
  print_stats: { state: 'printing' },
  virtual_sdcard: { progress: 0.25 },
}
const ready = { result: { klippy_connected: true, klippy_state: 'ready' } }
const snapshot = (eventtime = 10) =>
  JSON.stringify({ jsonrpc: '2.0', id: 1, result: { eventtime, status } })
const delta = (eventtime: number, progress: number) =>
  JSON.stringify({
    jsonrpc: '2.0',
    method: 'notify_status_update',
    params: [{ virtual_sdcard: { progress } }, eventtime],
  })

async function fixture(input: {
  http?: (request: Request) => Response
  subscribe: (
    socket: WsTestSocket,
    connection: number,
    later: (callback: () => void, ms: number) => void,
    request: { id: number; method: string },
  ) => void
}) {
  let connections = 0
  const requests: { path: string; method: string }[] = []
  const rpcs: unknown[] = []
  const sockets = new Set<WsTestSocket>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  function later(callback: () => void, ms: number) {
    const timer = setTimeout(() => {
      timers.delete(timer)
      callback()
    }, ms)
    timers.add(timer)
  }
  const server = await serveWsTestServer({
    async http(request) {
      const path = new URL(request.url).pathname
      requests.push({ path, method: request.method })
      return input.http?.(request) ?? Response.json(ready)
    },
    upgrade(request) {
      const path = new URL(request.url).pathname
      requests.push({ path, method: request.method })
      return path === '/websocket'
    },
    onOpen(socket) {
      sockets.add(socket)
      connections++
    },
    onMessage(socket, message) {
      const call = JSON.parse(message)
      // Identify is answered by the fixture; its ordering has its own test.
      if (call.method === 'server.connection.identify') {
        socket.send(
          JSON.stringify({
            jsonrpc: '2.0',
            id: call.id,
            result: { connection_id: 1 },
          }),
        )
        return
      }
      rpcs.push(JSON.parse(message))
      input.subscribe(socket, connections, later, JSON.parse(message))
    },
    onClose(socket) {
      sockets.delete(socket)
    },
  })
  recordResource({ kind: 'loopback', port: server.port, state: 'created' })
  const port = server.port
  return {
    origin: `http://127.0.0.1:${server.port}`,
    requests,
    rpcs,
    sockets,
    async close() {
      for (const timer of timers) clearTimeout(timer)
      for (const socket of sockets) socket.terminate()
      await server.stop()
      recordResource({ kind: 'loopback', port, state: 'closed' })
    },
  }
}

type RawEvidence = {
  raw: RawMoonrakerObservation[]
  rawUnavailable: RawMoonrakerUnavailable[]
  completedBy?:
    'observation' | 'snapshot' | 'unavailable' | 'deadline' | 'duration' | null
}

// A completion spec replaces the fixed abort duration. The duration used to
// start before the subscription existed, so the node start up, the readiness
// probe and the handshake were charged against the window that the
// production one second query period also needs.
type Completion = {
  deadlineMs: number
  rawObservations?: number
  snapshots?: number
  unavailable?: number
}

async function run(
  origin: string,
  limits = {},
  mode = 'normal',
  durationMs = 800,
  evidence?: RawEvidence,
  completion?: Completion,
) {
  const child = spawn(
    'node',
    [
      'tests/helpers/moonraker-node-client.ts',
      origin,
      JSON.stringify(limits),
      mode,
      String(completion ? completion.deadlineMs : durationMs),
      ...(completion ? [JSON.stringify(completion)] : []),
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  void exited.catch(() => {})
  recordResource({
    kind: 'node-child',
    pid: child.pid,
    origin,
    state: 'created',
  })
  // The hard child watchdog stays above the child deadline so a stalled child
  // reports its own bounded deadline instead of being killed without evidence.
  const timer = setTimeout(
    () => child.kill(),
    completion ? completion.deadlineMs + 3000 : 4000,
  )
  try {
    const [stdout, stderr, code] = await Promise.all([
      collectStream(child.stdout),
      collectStream(child.stderr),
      exited,
    ])
    expect(stderr).toBe('')
    expect(code).toBe(0)
    const output = JSON.parse(stdout)
    expect(output.failure).toBe(
      mode === 'throw'
        ? 'callback-fixture'
        : mode === 'async'
          ? 'Moonraker onEvent must return synchronously with undefined'
          : null,
    )
    expect(output.events.length).toBe(output.countAtAbort)
    const events = output.events as Array<{
      kind: string
      reason?: string
      sourceEventtime?: number
      printer?: { progress: number }
    }>
    evidence?.raw.push(...output.raw)
    evidence?.rawUnavailable.push(...output.rawUnavailable)
    if (evidence) evidence.completedBy = output.completedBy
    return events
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null) {
      child.kill()
      await exited
    }
    recordResource({ kind: 'node-child', pid: child.pid, state: 'reaped' })
  }
}

test('Node client uses fixed read-only paths and subscription, merges and deduplicates deltas', async () => {
  const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
  const service = await fixture({
    subscribe(socket, _connection, later) {
      socket.send(snapshot())
      later(() => {
        socket.send(delta(11, 0.5))
        socket.send(delta(11, 0.5))
        socket.send(delta(9, 0.1))
        socket.send(delta(12, 0.5))
        for (const [eventtime, state] of [
          [13, 'standby'],
          [14, 'complete'],
        ]) {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              method: 'notify_status_update',
              params: [{ print_stats: { state } }, eventtime],
            }),
          )
        }
      }, 20)
    },
  })
  try {
    const events = await run(
      service.origin,
      { staleAfterMs: 2000 },
      'normal',
      undefined,
      evidence,
      { snapshots: 3, deadlineMs: 5000 },
    )
    expect(evidence.completedBy).toBe('snapshot')
    expect(
      events
        .filter((event) => event.kind === 'snapshot')
        .map((event) => [event.sourceEventtime, event.printer?.progress]),
    ).toEqual([
      [10, 0.25],
      [11, 0.5],
      [13, 0.5],
    ])
    expect(service.requests).toEqual([
      { path: '/server/info', method: 'GET' },
      { path: '/websocket', method: 'GET' },
    ])
    expect(service.rpcs).toEqual([
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'printer.objects.subscribe',
        params: {
          objects: {
            webhooks: ['state'],
            print_stats: ['state'],
            virtual_sdcard: ['progress'],
          },
        },
      },
    ])
    expect(service.sockets.size).toBe(0)
  } finally {
    await service.close()
  }
}, 15000)

test('job filename-only deltas publish changes and removal without republishing duplicates', async () => {
  const controller = new AbortController()
  const events: MoonrakerEvent[] = []
  const service = await fixture({
    subscribe(socket, _connection, later, request) {
      socket.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            eventtime: 10,
            status: {
              webhooks: { state: 'ready' },
              print_stats: {
                state: 'standby',
                filename: 'a.gcode',
                print_duration: 0,
                total_duration: 0,
              },
              virtual_sdcard: { progress: 0 },
            },
          },
        }),
      )
      later(() => {
        for (const [eventtime, filename] of [
          [11, 'b.gcode'],
          [12, 'b.gcode'],
          [13, ''],
        ]) {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              method: 'notify_status_update',
              params: [{ print_stats: { filename } }, eventtime],
            }),
          )
        }
        later(() => controller.abort(), 200)
      }, 20)
    },
  })
  const deadline = setTimeout(() => controller.abort(), 5000)
  try {
    const subscription = createMoonrakerSubscription({
      assignment: { printerKey: 'fixture-printer', origin: service.origin },
      allowedOrigins: [service.origin],
      jobFields: true,
      limits: {
        maxMessageBytes: 4096,
        connectTimeoutMs: 1000,
        requestTimeoutMs: 1000,
        staleAfterMs: 2000,
        reconnectMinMs: 30,
        reconnectMaxMs: 60,
      },
      onEvent(event) {
        events.push(event)
      },
      signal: controller.signal,
    })
    await subscription.done
    const snapshots = events.filter((event) => event.kind === 'snapshot')
    expect(snapshots.map((event) => event.sourceEventtime)).toEqual([
      10, 11, 13,
    ])
    expect(snapshots[0]?.printer.filename).toBe('a.gcode')
    expect(snapshots[1]?.printer.filename).toBe('b.gcode')
    expect(snapshots[2]?.printer).not.toHaveProperty('filename')
    expect(snapshots.map((event) => event.printer.state)).toEqual([
      'idle',
      'idle',
      'idle',
    ])
    expect(snapshots.map((event) => event.printer.progress)).toEqual([0, 0, 0])
    expect(service.requests).toEqual([
      { path: '/server/info', method: 'GET' },
      { path: '/websocket', method: 'GET' },
    ])
    expect(service.rpcs).toHaveLength(1)
    expect(service.sockets.size).toBe(0)
  } finally {
    clearTimeout(deadline)
    controller.abort()
    await service.close()
  }
}, 15000)

test('job total duration deltas publish reported seconds and deduplicate unchanged values', async () => {
  const controller = new AbortController()
  const events: MoonrakerEvent[] = []
  const service = await fixture({
    subscribe(socket, _connection, later, request) {
      socket.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            eventtime: 10,
            status: {
              webhooks: { state: 'ready' },
              print_stats: {
                state: 'printing',
                filename: 'a.gcode',
                print_duration: 120,
              },
              virtual_sdcard: { progress: 0.25 },
            },
          },
        }),
      )
      later(() => {
        for (const [eventtime, total_duration] of [
          [11, 180],
          [12, 180],
          [13, 0],
        ]) {
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              method: 'notify_status_update',
              params: [{ print_stats: { total_duration } }, eventtime],
            }),
          )
        }
        later(() => controller.abort(), 200)
      }, 20)
    },
  })
  const deadline = setTimeout(() => controller.abort(), 5000)
  try {
    const subscription = createMoonrakerSubscription({
      assignment: { printerKey: 'fixture-printer', origin: service.origin },
      allowedOrigins: [service.origin],
      jobFields: true,
      limits: {
        maxMessageBytes: 4096,
        connectTimeoutMs: 1000,
        requestTimeoutMs: 1000,
        staleAfterMs: 2000,
        reconnectMinMs: 30,
        reconnectMaxMs: 60,
      },
      onEvent(event) {
        events.push(event)
      },
      signal: controller.signal,
    })
    await subscription.done
    const snapshots = events.filter((event) => event.kind === 'snapshot')
    expect(snapshots.map((event) => event.sourceEventtime)).toEqual([
      10, 11, 13,
    ])
    expect(snapshots[0]?.printer.printDuration).toBe(120)
    expect(snapshots[0]?.printer).not.toHaveProperty('totalDuration')
    expect(snapshots[1]?.printer).toMatchObject({
      printDuration: 120,
      totalDuration: 180,
    })
    expect(snapshots[2]?.printer).toMatchObject({
      printDuration: 120,
      totalDuration: 0,
    })
    expect(service.requests).toEqual([
      { path: '/server/info', method: 'GET' },
      { path: '/websocket', method: 'GET' },
    ])
    expect(service.rpcs).toHaveLength(1)
    expect(service.sockets.size).toBe(0)
  } finally {
    clearTimeout(deadline)
    controller.abort()
    await service.close()
  }
}, 15000)

test('disconnect resubscribes with a fresh baseline and reset source clock', async () => {
  const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
  const service = await fixture({
    subscribe(socket, connection, later) {
      socket.send(snapshot(connection === 1 ? 100 : 1))
      if (connection === 1) later(() => socket.close(), 20)
    },
  })
  try {
    const events = await run(
      service.origin,
      { staleAfterMs: 2000 },
      'normal',
      undefined,
      evidence,
      { snapshots: 2, deadlineMs: 5000 },
    )
    expect(evidence.completedBy).toBe('snapshot')
    expect(
      events
        .filter((event) => event.kind === 'snapshot')
        .map((event) => event.sourceEventtime),
    ).toEqual([100, 1])
    expect(events.some((event) => event.reason === 'offline')).toBe(true)
    expect(service.rpcs.length).toBe(2)
    expect(service.sockets.size).toBe(0)
  } finally {
    await service.close()
  }
}, 15000)

test('stale data fails closed and old updates cannot extend freshness', async () => {
  const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
  const service = await fixture({
    subscribe(socket, _connection, later) {
      socket.send(snapshot())
      later(() => socket.send(delta(9, 0.5)), 100)
    },
  })
  try {
    const events = await run(
      service.origin,
      {},
      'normal',
      undefined,
      evidence,
      { snapshots: 2, deadlineMs: 5000 },
    )
    expect(evidence.completedBy).toBe('snapshot')
    expect(events.some((event) => event.reason === 'stale')).toBe(true)
    expect(service.rpcs.length).toBeGreaterThan(1)
    expect(
      events
        .filter((event) => event.kind === 'snapshot')
        .every((event) => event.printer?.progress === 0.25),
    ).toBe(true)
  } finally {
    await service.close()
  }
}, 15000)

test('invalid origins reject synchronously without any network request', async () => {
  const service = await fixture({ subscribe() {} })
  try {
    for (const origin of [
      service.origin + '?',
      service.origin + '#',
      service.origin.replace('127', '12\t7'),
      service.origin.replace('127', '12\n7'),
      service.origin + '/path/..',
      service.origin + '/other',
      service.origin + '?token=x',
      service.origin + '#x',
      'ftp://127.0.0.1',
      'http://user:pass@127.0.0.1',
      'http://127.0.0.1:1',
    ]) {
      expect(() =>
        createMoonrakerSubscription({
          assignment: { printerKey: 'p', origin },
          allowedOrigins: [service.origin],
          limits: {
            maxMessageBytes: 1024,
            connectTimeoutMs: 10,
            requestTimeoutMs: 10,
            staleAfterMs: 20,
            reconnectMinMs: 10,
            reconnectMaxMs: 20,
          },
          onEvent() {},
          signal: new AbortController().signal,
        }),
      ).toThrow()
    }
    expect(service.requests).toEqual([])
  } finally {
    await service.close()
  }
})

test('assignment keeps opaque keys and rejects invalid PostgreSQL UTF-8 keys', () => {
  const input = {
    assignment: {
      printerKey: 'A/\u{1f600}/a',
      origin: 'http://127.0.0.1:1234',
    },
    allowedOrigins: ['http://127.0.0.1:1234'],
    limits: {
      maxMessageBytes: 1024,
      connectTimeoutMs: 10,
      requestTimeoutMs: 10,
      staleAfterMs: 20,
      reconnectMinMs: 10,
      reconnectMaxMs: 20,
    },
  }
  expect(validateMoonrakerInput(input).printerKey).toBe('A/\u{1f600}/a')
  for (const printerKey of [
    '',
    'a'.repeat(129),
    '\u0000',
    '\ud800',
    '\udfff',
  ]) {
    expect(() =>
      validateMoonrakerInput({
        ...input,
        assignment: { ...input.assignment, printerKey },
      }),
    ).toThrow()
  }
  expect(() =>
    validateMoonrakerInput({ ...input, allowedOrigins: [] }),
  ).toThrow()
})

test('abort disposes pending HTTP, pending RPC and reconnect backoff', async () => {
  for (const mode of ['http', 'rpc', 'backoff']) {
    const service = await fixture({
      http() {
        if (mode === 'http')
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{'))
              },
            }),
          )
        return Response.json(
          mode === 'backoff'
            ? {
                result: {
                  klippy_connected: false,
                  klippy_state: 'disconnected',
                },
              }
            : ready,
        )
      },
      subscribe() {},
    })
    try {
      const events = await run(service.origin, {
        requestTimeoutMs: 2000,
        reconnectMinMs: 2000,
        reconnectMaxMs: 2000,
      })
      expect(events.some((event) => event.kind === 'snapshot')).toBe(false)
      expect(
        service.requests.filter((request) => request.path === '/server/info')
          .length,
      ).toBe(1)
      expect(service.sockets.size).toBe(0)
    } finally {
      await service.close()
    }
  }
}, 10000)

test('Node abort and callback failures release sockets without later events', async () => {
  for (const mode of ['pre-abort', 'abort-snapshot', 'throw', 'async']) {
    const service = await fixture({
      subscribe(socket) {
        socket.send(snapshot())
      },
    })
    try {
      const events = await run(service.origin, { staleAfterMs: 2000 }, mode)
      expect(service.sockets.size).toBe(0)
      if (mode === 'pre-abort') {
        expect(service.requests).toEqual([])
        expect(events).toEqual([])
      } else
        expect(events.filter((event) => event.kind === 'snapshot').length).toBe(
          1,
        )
    } finally {
      await service.close()
    }
  }
}, 10000)

test('Node rejects malformed, oversized, unmatched and premature status messages', async () => {
  for (const wire of [
    '{"jsonrpc":"2.0","id":1,"id":1,"result":{}}',
    snapshot().replace('"id":1', '"id":2'),
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      error: { code: 1, message: 'fixture' },
    }),
    delta(11, 0.5),
    'x'.repeat(4097),
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { eventtime: 10, status: {} },
    }),
  ]) {
    const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
    const service = await fixture({
      subscribe(socket) {
        socket.send(wire)
      },
    })
    try {
      const events = await run(
        service.origin,
        {},
        'normal',
        undefined,
        evidence,
        { unavailable: 2, deadlineMs: 5000 },
      )
      expect(evidence.completedBy).toBe('unavailable')
      expect(events.some((event) => event.reason === 'invalid-response')).toBe(
        true,
      )
      expect(events.some((event) => event.kind === 'snapshot')).toBe(false)
    } finally {
      await service.close()
    }
  }
}, 20000)

test('equal-time conflicts and duplicate replies invalidate an established baseline', async () => {
  for (const wire of [
    delta(10, 0.7),
    snapshot(),
    delta(11, 2),
    Buffer.from('binary'),
  ]) {
    const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
    const service = await fixture({
      subscribe(socket, _connection, later) {
        socket.send(snapshot())
        later(() => socket.send(wire), 15)
      },
    })
    try {
      const events = await run(
        service.origin,
        { staleAfterMs: 2000 },
        'normal',
        undefined,
        evidence,
        { unavailable: 2, deadlineMs: 5000 },
      )
      expect(evidence.completedBy).toBe('unavailable')
      expect(events.some((event) => event.reason === 'invalid-response')).toBe(
        true,
      )
      expect(
        events
          .filter((event) => event.kind === 'snapshot')
          .every((event) => event.printer?.progress === 0.25),
      ).toBe(true)
    } finally {
      await service.close()
    }
  }
}, 20000)

test('HTTP not-ready, redirects, body overflow and subscription timeout fail closed', async () => {
  for (const mode of [
    'not-ready',
    'redirect',
    'overflow',
    'invalid-utf8',
    'hang',
    'timeout',
  ]) {
    const service = await fixture({
      http() {
        if (mode === 'redirect')
          return new Response(null, {
            status: 302,
            headers: { location: '/unexpected' },
          })
        if (mode === 'overflow') return new Response('x'.repeat(4097))
        if (mode === 'invalid-utf8')
          return new Response(
            Buffer.concat([
              Buffer.from(
                '{"result":{"klippy_connected":true,"klippy_state":"ready","ignored":"',
              ),
              Buffer.from([0xc0, 0xaf]),
              Buffer.from('"}}'),
            ]),
          )
        if (mode === 'hang')
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{"result":'))
              },
            }),
          )
        return Response.json(
          mode === 'not-ready'
            ? {
                result: {
                  klippy_connected: false,
                  klippy_state: 'disconnected',
                },
              }
            : ready,
        )
      },
      subscribe() {},
    })
    const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
    try {
      const events = await run(
        service.origin,
        { requestTimeoutMs: 100 },
        'normal',
        undefined,
        evidence,
        { unavailable: 2, deadlineMs: 5000 },
      )
      expect(evidence.completedBy).toBe('unavailable')
      expect(events.some((event) => event.kind === 'snapshot')).toBe(false)
      expect(
        events.some(
          (event) =>
            event.kind === 'unavailable' && event.reason !== 'connecting',
        ),
      ).toBe(true)
      expect(
        service.requests.some((request) => request.path === '/unexpected'),
      ).toBe(false)
      expect(service.requests.length).toBeLessThan(20)
      expect(service.sockets.size).toBe(0)
    } finally {
      await service.close()
    }
  }
}, 10000)

test('coalesced subscription reply and delta preserve the baseline and update without reconnect', async () => {
  let connections = 0
  const sockets = new Set<Duplex>()
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(ready))
  })
  server.on('upgrade', (request, socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.once('close', () => sockets.delete(socket))
    const key = request.headers['sec-websocket-key']
    if (typeof key !== 'string') {
      socket.destroy()
      return
    }
    connections++
    const accept = createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
        accept +
        '\r\n\r\n',
    )
    function frame(text: string) {
      const body = Buffer.from(text)
      const header = Buffer.alloc(4)
      header[0] = 0x81
      header[1] = 126
      header.writeUInt16BE(body.length, 2)
      return Buffer.concat([header, body])
    }
    // The first client frame is the identify call, the second the subscribe.
    socket.once('data', () => {
      socket.write(
        frame(
          JSON.stringify({
            jsonrpc: '2.0',
            id: Number.MAX_SAFE_INTEGER - 1,
            result: { connection_id: 1 },
          }),
        ),
      )
      socket.once('data', () => {
        // One socket write deliberately supplies both complete frames together.
        socket.write(Buffer.concat([frame(snapshot()), frame(delta(11, 0.5))]))
      })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('No fixture port')
  try {
    const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
    const events = await run(
      `http://127.0.0.1:${address.port}`,
      { staleAfterMs: 2000 },
      'normal',
      undefined,
      evidence,
      { snapshots: 2, deadlineMs: 5000 },
    )
    expect(evidence.completedBy).toBe('snapshot')
    expect(
      events
        .filter((event) => event.kind === 'snapshot')
        .map((event) => event.printer?.progress),
    ).toEqual([0.25, 0.5])
    expect(events.some((event) => event.reason === 'invalid-response')).toBe(
      false,
    )
    expect(connections).toBe(1)
  } finally {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
}, 15000)

test('raw complete query refreshes unchanged fields before telemetry dedup; delta observation precedes the fixed query', async () => {
  const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
  const service = await fixture({
    subscribe(socket, _connection, later, request) {
      socket.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { eventtime: 10, status },
        }),
      )
      if (request.id === 1) later(() => socket.send(delta(11, 0.5)), 20)
    },
  })
  try {
    // Stop on the second raw observation instead of on a duration measured
    // before the subscription exists, so the delta observation is always
    // inspected and the fixed query is never scheduled.
    const events = await run(
      service.origin,
      { staleAfterMs: 3000 },
      'raw',
      undefined,
      evidence,
      { rawObservations: 2, deadlineMs: 5000 },
    )
    expect(evidence.completedBy).toBe('observation')
    expect(evidence.raw.length).toBe(2)
    const baseline = evidence.raw[0]!,
      changed = evidence.raw[1]!
    expect(changed.temperatureObservation).toBeUndefined()
    expect(changed.fieldObservedAtMonoMs.webhooks).toBe(
      baseline.fieldObservedAtMonoMs.webhooks,
    )
    expect(changed.fieldObservedAtMonoMs.printState).toBe(
      baseline.fieldObservedAtMonoMs.printState,
    )
    expect(changed.fieldObservedAtMonoMs.progress).toBeGreaterThan(
      baseline.fieldObservedAtMonoMs.progress,
    )
    expect(evidence.rawUnavailable.length).toBe(1)
    // The delta observation landed before the fixed one second query, so the
    // subscription only carries the subscribe request.
    expect(service.rpcs.length).toBe(1)
    expect(
      events
        .filter((event) => event.kind === 'snapshot')
        .map((event) => event.printer?.progress),
    ).toEqual([0.25, 0.5])
  } finally {
    await service.close()
  }
}, 15000)

test('raw complete query refreshes unchanged fields before telemetry dedup; fixed read-only request only', async () => {
  const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
  const unchanged = await fixture({
    subscribe(socket, _connection, _later, request) {
      socket.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { eventtime: 10, status },
        }),
      )
    },
  })
  try {
    // Stop on the query observation itself. The one second query period runs
    // from the subscribe request, so a fixed duration measured from process
    // start can expire before the query answer arrives.
    const events = await run(
      unchanged.origin,
      { staleAfterMs: 3000 },
      'raw',
      undefined,
      evidence,
      { rawObservations: 2, deadlineMs: 5000 },
    )
    expect(evidence.completedBy).toBe('observation')
    expect(events.filter((event) => event.kind === 'snapshot').length).toBe(1)
    expect(evidence.raw.length).toBe(2)
    expect(evidence.raw[1]!.fieldObservedAtMonoMs.webhooks).toBeGreaterThan(
      evidence.raw[0]!.fieldObservedAtMonoMs.webhooks,
    )
    expect(unchanged.rpcs).toEqual([
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'printer.objects.subscribe',
        params: {
          objects: {
            webhooks: ['state'],
            print_stats: ['state'],
            virtual_sdcard: ['progress'],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'printer.objects.query',
        params: {
          objects: {
            webhooks: ['state'],
            print_stats: ['state'],
            virtual_sdcard: ['progress'],
            extruder: ['temperature'],
            heater_bed: ['temperature'],
          },
        },
      },
    ])
  } finally {
    await unchanged.close()
  }
}, 15000)

test('raw stale query response and missing complete field invalidate socket epoch', async () => {
  for (const partial of [false, true]) {
    const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
    const service = await fixture({
      subscribe(socket, _connection, later, request) {
        if (request.id === 1) {
          socket.send(snapshot())
          later(() => socket.send(delta(11, 0.5)), 20)
        } else
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              id: request.id,
              result: {
                eventtime: 10,
                status: partial
                  ? { webhooks: { state: 'ready' } }
                  : { ...status, extruder: { temperature: 999 } },
              },
            }),
          )
      },
    })
    try {
      const events = await run(
        service.origin,
        {
          // The second unavailable event must be the query rejection, not a
          // readiness probe or handshake that a loaded host stretched past the
          // one second helper default before any frame was exchanged. The
          // one second complete query window is capped by the client itself.
          connectTimeoutMs: 10000,
          requestTimeoutMs: 10000,
          staleAfterMs: 3000,
          reconnectMinMs: 3000,
          reconnectMaxMs: 3000,
        },
        'raw',
        undefined,
        evidence,
        { unavailable: 2, deadlineMs: 15000 },
      )
      expect(evidence.completedBy).toBe('unavailable')
      expect(evidence.raw.length).toBe(2)
      expect(events.some((event) => event.reason === 'invalid-response')).toBe(
        true,
      )
      expect(evidence.rawUnavailable.length).toBe(1)
      expect(evidence.raw.every((value) => value.epoch === 1)).toBe(true)
      expect(
        evidence.raw.map((value) => value.temperatureObservation?.fields),
      ).toEqual([
        { tool: { kind: 'absent' }, bed: { kind: 'absent' } },
        undefined,
      ])
    } finally {
      await service.close()
    }
  }
}, 40000)

test('raw complete query has one pending request and <=1s timeout before epoch invalidation', async () => {
  const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
  const service = await fixture({
    subscribe(socket, _connection, _later, request) {
      if (request.id === 1) socket.send(snapshot())
    },
  })
  try {
    const events = await run(
      service.origin,
      {
        requestTimeoutMs: 5000,
        staleAfterMs: 5000,
        reconnectMinMs: 3000,
        reconnectMaxMs: 3000,
      },
      'raw',
      undefined,
      evidence,
      { unavailable: 2, deadlineMs: 6000 },
    )
    expect(evidence.completedBy).toBe('unavailable')
    expect(service.rpcs.length).toBe(2)
    expect(evidence.raw.length).toBe(1)
    expect(evidence.rawUnavailable.length).toBe(1)
    expect(events.some((event) => event.reason === 'stale')).toBe(true)
  } finally {
    await service.close()
  }
}, 20000)

test('complete query invalidation occurs before the longer request timeout', async () => {
  const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
  const service = await fixture({
    subscribe(socket, _connection, _later, request) {
      if (request.id === 1) socket.send(snapshot())
    },
  })
  try {
    const events = await run(
      service.origin,
      {
        requestTimeoutMs: 5000,
        staleAfterMs: 5000,
        reconnectMinMs: 3000,
        reconnectMaxMs: 3000,
      },
      'raw',
      undefined,
      evidence,
      { unavailable: 2, deadlineMs: 3500 },
    )
    expect(evidence.completedBy).toBe('unavailable')
    expect(service.rpcs).toHaveLength(2)
    expect(evidence.raw).toHaveLength(1)
    expect(evidence.rawUnavailable).toHaveLength(1)
    expect(events.some((event) => event.reason === 'stale')).toBe(true)
  } finally {
    await service.close()
  }
}, 20000)

test.each([10.5, 11, 12])(
  'overlapping complete query at source time %s is discarded without regressing fields or stopping collection',
  async (queryTime) => {
    const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
    const service = await fixture({
      subscribe(socket, _connection, later, request) {
        const reply = (eventtime: number, progress: number) =>
          socket.send(
            JSON.stringify({
              jsonrpc: '2.0',
              id: request.id,
              result: {
                eventtime,
                status: { ...status, virtual_sdcard: { progress } },
              },
            }),
          )
        if (request.id === 1) reply(10, 0.25)
        else if (request.id === 2) {
          later(() => socket.send(delta(11, 0.5)), 10)
          later(() => reply(queryTime, 0.6), 30)
        } else reply(13, 0.7)
      },
    })
    try {
      const events = await run(
        service.origin,
        { staleAfterMs: 5000, reconnectMinMs: 3000, reconnectMaxMs: 3000 },
        'raw',
        undefined,
        evidence,
        { rawObservations: 4, deadlineMs: 6000 },
      )
      expect(evidence.completedBy).toBe('observation')
      expect(service.rpcs.length).toBe(3)
      expect(
        events
          .filter((event) => event.kind === 'snapshot')
          .map((event) => event.printer?.progress),
      ).toEqual([0.25, 0.5, 0.7])
      expect(evidence.raw.map((value) => value.printer.progress)).toEqual([
        0.25, 0.5, 0.5, 0.7,
      ])
      expect(evidence.raw[1]!.fieldObservedAtMonoMs.webhooks).toBe(
        evidence.raw[0]!.fieldObservedAtMonoMs.webhooks,
      )
      expect(evidence.raw[2]!.temperatureObservation?.fields).toEqual({
        tool: { kind: 'absent' },
        bed: { kind: 'absent' },
      })
      expect(evidence.raw[3]!.fieldObservedAtMonoMs.progress).toBeGreaterThan(
        evidence.raw[1]!.fieldObservedAtMonoMs.progress,
      )
      expect(
        events.filter(
          (event) =>
            event.reason === 'invalid-response' || event.reason === 'stale',
        ),
      ).toEqual([])
      expect(evidence.rawUnavailable.length).toBe(1)
    } finally {
      await service.close()
    }
  },
  20000,
)

test('complete temperature responses reach raw display evidence but never normalized queue snapshots', async () => {
  const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
  const service = await fixture({
    subscribe(socket, _connection, later, request) {
      socket.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            eventtime: request.id + 10,
            status: {
              ...status,
              ...(request.id > 1
                ? {
                    extruder: { temperature: request.id === 2 ? 0 : 'invalid' },
                    heater_bed: request.id === 2 ? { temperature: -12.5 } : {},
                  }
                : {}),
            },
          },
        }),
      )
      if (request.id === 2)
        later(
          () =>
            socket.send(
              JSON.stringify({
                jsonrpc: '2.0',
                method: 'notify_status_update',
                params: [{ extruder: { temperature: 777 } }, 13],
              }),
            ),
          20,
        )
    },
  })
  try {
    const events = await run(
      service.origin,
      { staleAfterMs: 3000 },
      'raw',
      undefined,
      evidence,
      { rawObservations: 3, deadlineMs: 6000 },
    )
    expect(evidence.completedBy).toBe('observation')
    expect(evidence.raw[0]?.temperatureObservation?.fields).toEqual({
      tool: { kind: 'absent' },
      bed: { kind: 'absent' },
    })
    expect(evidence.raw[1]?.temperatureObservation?.fields).toEqual({
      tool: { kind: 'reading', celsius: 0 },
      bed: { kind: 'reading', celsius: -12.5 },
    })
    expect(evidence.raw[2]?.temperatureObservation?.fields).toEqual({
      tool: { kind: 'invalid' },
      bed: { kind: 'absent' },
    })
    for (const observation of evidence.raw) {
      expect(observation.temperatureObservation?.observedAtMonoMs).toBe(
        observation.fieldObservedAtMonoMs.webhooks,
      )
      expect(observation.printer).toEqual({
        printerKey: 'fixture-printer',
        state: 'printing',
        progress: 0.25,
        observedAt: observation.printer.observedAt,
      })
      expect(Object.keys(observation.status).sort()).toEqual([
        'print_stats',
        'virtual_sdcard',
        'webhooks',
      ])
    }
    expect(
      events
        .filter((event) => event.kind === 'snapshot')
        .map((event) => event.printer && Object.keys(event.printer).sort()),
    ).toEqual([['observedAt', 'printerKey', 'progress', 'state']])
    expect(service.rpcs).toHaveLength(3)
  } finally {
    await service.close()
  }
}, 15000)

test('overlapping progress preserves its value while unchanged readiness receives conservative query evidence', async () => {
  const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
  const service = await fixture({
    subscribe(socket, _connection, later, request) {
      const reply = (eventtime: number, progress: number) =>
        socket.send(
          JSON.stringify({
            jsonrpc: '2.0',
            id: request.id,
            result: {
              eventtime,
              status: { ...status, virtual_sdcard: { progress } },
            },
          }),
        )
      if (request.id === 1) reply(10, 0.25)
      else {
        later(() => socket.send(delta(11, 0.5)), 10)
        later(() => reply(10.5, 0.4), 30)
        later(() => socket.send(delta(12, 0.6)), 50)
      }
    },
  })
  try {
    const events = await run(
      service.origin,
      { staleAfterMs: 5000, reconnectMinMs: 3000, reconnectMaxMs: 3000 },
      'raw',
      undefined,
      evidence,
      { rawObservations: 4, deadlineMs: 6000 },
    )
    expect(evidence.completedBy).toBe('observation')
    expect(evidence.raw.map((o) => o.printer.progress)).toEqual([
      0.25, 0.5, 0.5, 0.6,
    ])
    expect(evidence.raw[1]!.fieldObservedAtMonoMs.webhooks).toBe(
      evidence.raw[0]!.fieldObservedAtMonoMs.webhooks,
    )
    expect(evidence.raw[2]!.fieldObservedAtMonoMs.webhooks).toBeGreaterThan(
      evidence.raw[0]!.fieldObservedAtMonoMs.webhooks,
    )
    expect(evidence.raw[2]!.fieldObservedAtMonoMs.webhooks).toBeLessThan(
      evidence.raw[1]!.fieldObservedAtMonoMs.progress,
    )
    expect(evidence.raw[2]!.fieldObservedAtMonoMs.printState).toBe(
      evidence.raw[2]!.fieldObservedAtMonoMs.webhooks,
    )
    expect(
      events.filter(
        (e) => e.reason === 'invalid-response' || e.reason === 'stale',
      ),
    ).toEqual([])
  } finally {
    await service.close()
  }
}, 20000)

test('overlapping query temperatures refresh display evidence without replacing newer progress', async () => {
  const evidence: RawEvidence = { raw: [], rawUnavailable: [] }
  const service = await fixture({
    subscribe(socket, _connection, later, request) {
      const reply = (
        eventtime: number,
        progress: number,
        temperature: number,
      ) =>
        socket.send(
          JSON.stringify({
            jsonrpc: '2.0',
            id: request.id,
            result: {
              eventtime,
              status: {
                ...status,
                virtual_sdcard: { progress },
                extruder: { temperature },
              },
            },
          }),
        )
      if (request.id === 1) reply(10, 0.25, 20)
      else {
        later(() => socket.send(delta(11, 0.5)), 10)
        later(() => reply(10.5, 0.4, 21), 30)
      }
    },
  })
  try {
    await run(
      service.origin,
      { staleAfterMs: 5000, reconnectMinMs: 3000, reconnectMaxMs: 3000 },
      'raw',
      undefined,
      evidence,
      { rawObservations: 3, deadlineMs: 6000 },
    )
    expect(evidence.completedBy).toBe('observation')
    expect(evidence.raw.map((o) => o.printer.progress)).toEqual([
      0.25, 0.5, 0.5,
    ])
    expect(evidence.raw[2]!.fieldObservedAtMonoMs.progress).toBe(
      evidence.raw[1]!.fieldObservedAtMonoMs.progress,
    )
    expect(evidence.raw[2]!.temperatureObservation?.fields.tool).toEqual({
      kind: 'reading',
      celsius: 21,
    })
    expect(
      evidence.raw[2]!.temperatureObservation!.observedAtMonoMs,
    ).toBeLessThan(evidence.raw[1]!.fieldObservedAtMonoMs.progress)
    expect(
      evidence.raw[2]!.temperatureObservation!.observedAtMonoMs,
    ).toBeGreaterThan(evidence.raw[0]!.temperatureObservation!.observedAtMonoMs)
  } finally {
    await service.close()
  }
}, 20000)
