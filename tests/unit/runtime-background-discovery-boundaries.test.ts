import { getEventListeners } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { parseCollectorConfig } from '../../packages/connector/src/prusa/config.ts'
import type { Printer } from '../../packages/connector/src/discovery/index.ts'
import {
  discoveryBindings,
  pause,
  runBackgroundDiscovery,
  startDiscoveryScan,
} from '../../packages/connector/src/runtime/background-discovery.ts'
import type { DiscoveryResults } from '../../packages/farm-protocol/src/telemetry.ts'

/**
 * Boundary coverage for the Connector background discovery runtime.
 *
 * The unit under test is the real read-only discovery lifecycle: the bounded
 * result budget, the shared scan slot, cancellation and the abort-listener
 * bookkeeping of the pause helper. The existing suite
 * (`tests/unit/background-discovery.test.ts`) already covers the happy-path
 * report shape, the disabled case, the shared-slot lease while a scan is in
 * flight, the configuration-scan interaction and the simulator run. These
 * cases only add behaviour that suite never exercised.
 *
 * Every dependency is an in-process fake. No network, printer, hardware or
 * external service is contacted, and the only filesystem fixture is a made-up
 * file inside the task temp directory.
 */

const tempDirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

/** A made-up absolute path for credential-file fields that are never read. */
function scratchPath(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'bg-discovery-boundaries-'))
  tempDirs.push(dir)
  const path = join(dir, name)
  writeFileSync(path, 'task-owned fixture\n', { mode: 0o600 })
  return path
}

const moonraker = (host: string, port?: number) =>
  ({
    vendor: 'moonraker',
    host,
    ...(port === undefined ? {} : { port }),
  }) as Printer

test('maps every collection version to its own vendor bindings', () => {
  // Version 1 is Moonraker only; the port comes from the origin.
  const legacy = discoveryBindings(
    parseCollectorConfig({
      version: 1,
      allowedOrigins: [
        'http://127.0.0.1:7125',
        'http://127.0.0.2',
        'https://127.0.0.3',
      ],
      printers: [
        { printerKey: 'explicit', origin: 'http://127.0.0.1:7125' },
        { printerKey: 'plain', origin: 'http://127.0.0.2' },
        { printerKey: 'secure', origin: 'https://127.0.0.3' },
      ],
    }),
  )
  expect(legacy).toEqual([
    { vendor: 'moonraker', host: '127.0.0.1', port: 7125 },
    { vendor: 'moonraker', host: '127.0.0.2', port: 80 },
    { vendor: 'moonraker', host: '127.0.0.3', port: 443 },
  ])

  // Version 3 adds Bambu, which is identified by serial and has no port.
  const bambu = discoveryBindings(
    parseCollectorConfig({
      version: 3,
      allowedOrigins: [],
      printers: [],
      bambu: {
        printers: [
          {
            printerKey: 'bambu-1',
            host: '192.168.1.20',
            port: 8883,
            serial: 'SERIAL-BAMBU-1',
            credentialFile: scratchPath('bambu-credential.json'),
            pinSha256: 'a'.repeat(64),
            allowedEndpoints: [{ host: '192.168.1.20', port: 8883 }],
          },
        ],
      },
    }),
  )
  expect(bambu).toEqual([
    { vendor: 'bambu', host: '192.168.1.20', serial: 'SERIAL-BAMBU-1' },
  ])

  // Version 4 adds Creality, which is identified by host only.
  expect(
    discoveryBindings(
      parseCollectorConfig({
        version: 4,
        allowedOrigins: [],
        printers: [],
        creality: {
          printers: [{ printerKey: 'creality-1', host: '127.0.0.5' }],
        },
      }),
    ),
  ).toEqual([{ vendor: 'creality', host: '127.0.0.5' }])

  // Version 5 adds Anycubic, which is identified by host only.
  expect(
    discoveryBindings(
      parseCollectorConfig({
        version: 5,
        allowedOrigins: [],
        printers: [],
        anycubic: {
          printers: [
            {
              printerKey: 'anycubic-1',
              host: '127.0.0.6',
              modelId: 'K3',
              deviceId: 'DEVICE-1',
              username: 'operator',
              passwordFile: scratchPath('anycubic-password.txt'),
            },
          ],
        },
      }),
    ),
  ).toEqual([{ vendor: 'anycubic', host: '127.0.0.6' }])

  // Version 6 keeps Moonraker first and adds SDCP, whose port is fixed.
  expect(
    discoveryBindings(
      parseCollectorConfig({
        version: 6,
        allowedOrigins: ['http://127.0.0.9:7125'],
        printers: [{ printerKey: 'moon', origin: 'http://127.0.0.9:7125' }],
        sdcp: {
          printers: [
            {
              printerKey: 'sdcp-1',
              host: '127.0.0.7',
              mainboardId: 'MAINBOARD-1',
              model: 'Saturn 4 Ultra',
            },
          ],
        },
      }),
    ),
  ).toEqual([
    { vendor: 'moonraker', host: '127.0.0.9', port: 7125 },
    {
      vendor: 'sdcp',
      host: '127.0.0.7',
      serial: 'MAINBOARD-1',
      port: 3030,
    },
  ])
})

test('pause releases its abort listener once the timer settles', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const pending = pause(1000, controller.signal)
  expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1000)
  await pending
  expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
})

test('pause settles on cancellation and clears the pending timer', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const pending = pause(60_000, controller.signal)
  controller.abort()
  await pending
  expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  expect(vi.getTimerCount()).toBe(0)
})

test('pause settles at once on an already aborted signal', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  controller.abort()
  const pending = pause(60_000, controller.signal)
  await pending
  expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  expect(vi.getTimerCount()).toBe(0)
})

test('the shared scan slot is released when a scan rejects', async () => {
  const failure = new Error('scan failed')
  await expect(
    startDiscoveryScan(async () => {
      throw failure
    }),
  ).rejects.toThrow(failure)
  // The rejected lease must not keep the slot busy for the next caller.
  await expect(startDiscoveryScan(async () => ['ready'])).resolves.toEqual([
    'ready',
  ])
})

test('cancellation before the first tick never starts a scan', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const scan = vi.fn()
  const report = vi.fn()
  const done = runBackgroundDiscovery({
    enabled: true,
    intervalMs: 100,
    signal: controller.signal,
    bindings: [],
    scan,
    report,
  })
  controller.abort()
  await vi.advanceTimersByTimeAsync(1000)
  await done
  expect(scan).not.toHaveBeenCalled()
  expect(report).not.toHaveBeenCalled()
})

test('a scan that finds nothing reports an empty result set', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const report = vi.fn()
  const done = runBackgroundDiscovery({
    enabled: true,
    intervalMs: 100,
    signal: controller.signal,
    bindings: [],
    scan: async () => [],
    report,
    now: () => 700,
  })
  await vi.advanceTimersByTimeAsync(100)
  controller.abort()
  await done
  expect(report).toHaveBeenCalledTimes(1)
  expect(report.mock.calls[0]).toEqual([[], 700])
})

test('invalid discovery rows are dropped without consuming the budget', async () => {
  vi.useFakeTimers()
  // The malformed-row diagnosis itself is covered by the Creality regression
  // suite; this case pins the bounded budget around it.
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const controller = new AbortController()
  const report = vi.fn()
  const done = runBackgroundDiscovery({
    enabled: true,
    intervalMs: 100,
    signal: controller.signal,
    bindings: [],
    scan: async () => [
      { vendor: 'unknown-vendor', host: '127.0.0.1' } as unknown as Printer,
      { vendor: 'moonraker', host: 'not-an-ip' } as unknown as Printer,
      {
        vendor: 'moonraker',
        host: '127.0.0.1',
        port: 70000,
      } as unknown as Printer,
      ...Array.from({ length: 70 }, (_, index) =>
        moonraker(`127.0.0.${index + 1}`),
      ),
    ],
    report,
    now: () => 900,
  })
  await vi.advanceTimersByTimeAsync(100)
  controller.abort()
  await done
  const results = report.mock.calls[0]?.[0] as DiscoveryResults
  // Three rejected rows do not take a slot of the bounded budget, so the
  // report still carries the full allowance of valid rows.
  expect(results).toHaveLength(64)
  expect(results.every((row) => row.vendor === 'moonraker')).toBe(true)
  expect(results[0]?.host).toBe('127.0.0.1')
})

test('adoption refuses a bound port mismatch', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const report = vi.fn()
  const done = runBackgroundDiscovery({
    enabled: true,
    intervalMs: 100,
    signal: controller.signal,
    bindings: [
      { vendor: 'moonraker', host: '127.0.0.1', port: 7125 },
      { vendor: 'moonraker', host: '127.0.0.4' },
    ],
    scan: async () => [
      moonraker('127.0.0.1', 7126),
      moonraker('127.0.0.4', 7126),
      moonraker('127.0.0.5', 7125),
    ],
    report,
    now: () => 500,
  })
  await vi.advanceTimersByTimeAsync(100)
  controller.abort()
  await done
  const results = report.mock.calls[0]?.[0] as DiscoveryResults
  expect(results.map((row) => [row.host, row.adopted])).toEqual([
    ['127.0.0.1', false],
    ['127.0.0.4', true],
    ['127.0.0.5', false],
  ])
})

test.each([
  ['a fractional clock', 1000.5, 1000],
  ['a clock below the epoch', -5, 0],
])('reports the discovered printer with %s', async (_case, clock, expected) => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const report = vi.fn()
  const done = runBackgroundDiscovery({
    enabled: true,
    intervalMs: 100,
    signal: controller.signal,
    bindings: [{ vendor: 'moonraker', host: '127.0.0.1', port: 7125 }],
    scan: async () => [moonraker('127.0.0.1', 7125)],
    report,
    now: () => clock,
  })
  await vi.advanceTimersByTimeAsync(100)
  controller.abort()
  await done
  // The reported clock is the queued record timestamp, so it is normalised
  // with the row timestamps.
  expect(report.mock.calls[0]?.[1]).toBe(expected)
  const results = report.mock.calls[0]?.[0] as DiscoveryResults
  expect(results).toHaveLength(1)
  expect(results[0]).toMatchObject({
    vendor: 'moonraker',
    host: '127.0.0.1',
    port: 7125,
    firstSeen: expected,
    lastSeen: expected,
    adopted: true,
  })
})

test('firstSeen survives a continuous presence and restarts after an absence', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const present = {
    vendor: 'moonraker',
    host: '127.0.0.1',
    port: 7125,
  } as const
  let tick = 0
  const report = vi.fn()
  const done = runBackgroundDiscovery({
    enabled: true,
    intervalMs: 100,
    signal: controller.signal,
    bindings: [{ vendor: 'moonraker', host: '127.0.0.1', port: 7125 }],
    scan: async () => {
      tick++
      // The third tick sees no printer at all.
      return tick === 3 ? [] : [present]
    },
    report,
    now: () => tick * 1000,
  })
  await vi.advanceTimersByTimeAsync(400)
  controller.abort()
  await done
  expect(report).toHaveBeenCalledTimes(4)
  const first = report.mock.calls[0]?.[0] as DiscoveryResults
  const second = report.mock.calls[1]?.[0] as DiscoveryResults
  const empty = report.mock.calls[2]?.[0] as DiscoveryResults
  const fourth = report.mock.calls[3]?.[0] as DiscoveryResults
  expect(first[0]).toMatchObject({ firstSeen: 1000, lastSeen: 1000 })
  expect(second[0]).toMatchObject({ firstSeen: 1000, lastSeen: 2000 })
  expect(empty).toEqual([])
  expect(fourth[0]).toMatchObject({ firstSeen: 4000, lastSeen: 4000 })
})
