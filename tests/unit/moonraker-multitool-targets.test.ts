// A generic multi-tool printer (no declared model) must report the same tool
// targets on every complete query as on its subscription. Loopback fixture only:
// no printer command is sent and no hardware is contacted.
import { describe, expect, test, vi } from 'vitest'
import {
  openMoonrakerClient,
  type MoonrakerCompleteObservation,
} from '../../packages/connector/src/moonraker/client.ts'
import {
  createMoonrakerSubscription,
  type MoonrakerEvent,
  type RawMoonrakerObservation,
} from '../../packages/connector/src/moonraker/subscription.ts'
import { serveWsTestServer } from './ws-serve.ts'

const limits = {
  maxMessageBytes: 8192,
  connectTimeoutMs: 1000,
  requestTimeoutMs: 1000,
  staleAfterMs: 10_000,
  reconnectMinMs: 10_000,
  reconnectMaxMs: 10_000,
}
const TOOLS = ['extruder', 'extruder1', 'extruder2', 'extruder3'] as const
const READ_ONLY_METHODS = [
  'server.connection.identify',
  'printer.objects.list',
  'printer.objects.subscribe',
  'printer.objects.query',
]
const WAIT = { timeout: 10_000, interval: 20 }

type Rpc = {
  id: number
  method: string
  params?: { objects?: Record<string, string[]> }
}

/**
 * Loopback Moonraker that, like the real one, replies with only the fields each
 * request names. Nozzle readings move on every reply; targets move only when
 * the test sets them. No status notification is ever pushed.
 */
async function moonraker() {
  const rpcs: Rpc[] = []
  const httpRequests: string[] = []
  const targets: Record<string, number> = Object.fromEntries(
    TOOLS.map((tool) => [tool, 0]),
  )
  let eventtime = 0
  function status(requested: Record<string, string[]>) {
    const all: Record<string, Record<string, unknown>> = {
      webhooks: { state: 'ready' },
      print_stats: { state: 'standby' },
      virtual_sdcard: { progress: 0 },
      toolhead: { extruder: 'extruder1' },
      heater_bed: { temperature: 22, target: 0 },
      ...Object.fromEntries(
        TOOLS.map((tool, index) => [
          tool,
          {
            temperature: 20 + index + (eventtime % 2) / 10,
            target: targets[tool],
          },
        ]),
      ),
    }
    return Object.fromEntries(
      Object.entries(requested).map(([name, fields]) => [
        name,
        Object.fromEntries(
          Object.entries(all[name] ?? {}).filter(([field]) =>
            fields.includes(field),
          ),
        ),
      ]),
    )
  }
  const server = await serveWsTestServer({
    http(request) {
      const { pathname } = new URL(request.url)
      httpRequests.push(`${request.method} ${pathname}`)
      return pathname === '/server/info'
        ? Response.json({
            result: { klippy_connected: true, klippy_state: 'ready' },
          })
        : new Response(null, { status: 404 })
    },
    upgrade: () => true,
    onMessage(socket, wire) {
      const rpc = JSON.parse(wire) as Rpc
      rpcs.push(rpc)
      const result =
        rpc.method === 'server.connection.identify'
          ? { connection_id: 1 }
          : rpc.method === 'printer.objects.list'
            ? { objects: ['toolhead', 'heater_bed', ...TOOLS] }
            : {
                eventtime: ++eventtime,
                status: status(rpc.params?.objects ?? {}),
              }
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }))
    },
  })
  return {
    rpcs,
    httpRequests,
    targets,
    queries: () =>
      rpcs.filter((rpc) => rpc.method === 'printer.objects.query'),
    origin: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(),
  }
}

const toolTargets = (values: number[]) =>
  values.map((target, tool) => ({ tool, target }))

describe('Moonraker multi-tool target evidence', () => {
  test('stays stable while idle and still reports a real target change', async () => {
    const service = await moonraker()
    const controller = new AbortController()
    const events: MoonrakerEvent[] = []
    const raw: RawMoonrakerObservation[] = []
    const snapshots = () =>
      events.flatMap((event) => (event.kind === 'snapshot' ? [event] : []))
    const subscription = createMoonrakerSubscription({
      assignment: { printerKey: 'multi-tool', origin: service.origin },
      allowedOrigins: [service.origin],
      limits,
      discoverObjects: true,
      jobFields: true,
      signal: controller.signal,
      onEvent(event) {
        events.push(event)
      },
      onRawObservation(observation) {
        raw.push(observation)
      },
    })
    try {
      // The subscription reply plus at least two periodic complete queries.
      await vi.waitFor(() => expect(raw.length).toBeGreaterThanOrEqual(3), WAIT)
      expect(service.queries().length).toBeGreaterThanOrEqual(2)
      for (const query of service.queries()) {
        for (const tool of TOOLS)
          expect(query.params?.objects?.[tool]).toEqual([
            'temperature',
            'target',
          ])
        expect(query.params?.objects?.toolhead).toEqual(['extruder'])
      }
      expect(snapshots()).toHaveLength(1)
      expect(snapshots()[0]?.printer.toolTargetsCelsius).toEqual(
        toolTargets([0, 0, 0, 0]),
      )
      // The nozzle reading still comes from the active tool.
      expect(raw.at(-1)?.temperatureObservation?.fields.tool).toMatchObject({
        kind: 'reading',
        celsius: expect.closeTo(21, 0),
      })

      // Only a periodic query can carry this change: nothing is pushed.
      service.targets.extruder2 = 215
      await vi.waitFor(() => expect(snapshots()).toHaveLength(2), WAIT)
      expect(snapshots()[1]?.printer.toolTargetsCelsius).toEqual(
        toolTargets([0, 0, 215, 0]),
      )

      const observed = raw.length
      await vi.waitFor(
        () => expect(raw.length).toBeGreaterThanOrEqual(observed + 2),
        WAIT,
      )
      expect(snapshots()).toHaveLength(2)
      expect(events.filter((event) => event.kind === 'unavailable')).toEqual([
        { kind: 'unavailable', printerKey: 'multi-tool', reason: 'connecting' },
      ])
      // Read-only traffic: no command reached the printer fixture.
      expect(
        service.rpcs.filter((rpc) => !READ_ONLY_METHODS.includes(rpc.method)),
      ).toEqual([])
      expect(service.httpRequests).toEqual(['GET /server/info'])
    } finally {
      controller.abort()
      await subscription.done
      await service.stop()
    }
  })

  test('keeps an explicit caller field selection over discovered fields', async () => {
    const service = await moonraker()
    const controller = new AbortController()
    const seen: MoonrakerCompleteObservation[] = []
    const client = openMoonrakerClient({
      origin: service.origin,
      limits,
      signal: controller.signal,
      discoverObjects: true,
      jobFields: true,
      extraObjects: {
        extruder1: ['temperature'],
        extruder2: ['temperature', 'target', 'power'],
      },
      onStatus() {},
      onComplete(observation) {
        seen.push(observation)
      },
    })
    try {
      await vi.waitFor(
        () => expect(seen.length).toBeGreaterThanOrEqual(2),
        WAIT,
      )
      const objects = service.queries()[0]?.params?.objects
      expect(objects?.extruder).toEqual(['temperature', 'target'])
      expect(objects?.extruder1).toEqual(['temperature'])
      expect(objects?.extruder2).toEqual(['temperature', 'target', 'power'])
      expect(objects?.extruder3).toEqual(['temperature', 'target'])
      expect(objects?.toolhead).toEqual(['extruder'])
      expect(seen.at(-1)?.activeToolQuery).toBe(true)
    } finally {
      controller.abort()
      client.close()
      await client.closed
      await service.stop()
    }
  })
})
