// Boundaries of the validated read-only configuration discovery dispatch
// (issues #576 and #668). The Connector must refuse a host the operator's
// network policy does not allow before any network work and without taking
// the shared scan lease, must dispatch exactly one read-only source per
// request, and must let only validated protocol rows leave the dispatch.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vitest'
import {
  DISCOVERY_TIMEOUT_MS,
  DiscoveryResult,
} from '../../packages/farm-protocol/src/configuration-discovery.ts'
import type { ConfigurationAuthority } from '../../packages/connector/src/runtime/configuration-authority.ts'
import { scanConfigurationDiscovery } from '../../packages/connector/src/runtime/configuration-discovery.ts'

const authority = {} as ConfigurationAuthority
const allows = { allows: () => true }
const refuses = { allows: () => false }

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('a refused host reaches neither the scanner nor the probe and keeps the lease free', async () => {
  const scan = vi.fn(async () => [])
  const probe = vi.fn(async (_host: string) => undefined)
  const requestId = randomUUID()

  const refused = await scanConfigurationDiscovery(
    authority,
    requestId,
    scan,
    '10.0.0.9',
    refuses,
    probe,
  )

  expect(refused).toEqual({
    request_id: requestId,
    ok: false,
    reason: 'failed',
  })
  expect(scan).not.toHaveBeenCalled()
  expect(probe).not.toHaveBeenCalled()
  // The refusal must not hold the shared scan lease: the next request runs.
  const next = await scanConfigurationDiscovery(
    authority,
    randomUUID(),
    async () => [],
  )
  expect(next).toEqual({ request_id: next.request_id, ok: true, printers: [] })
})

test('a probed host runs only the probe, with the requested host', async () => {
  const scan = vi.fn(async () => [])
  const probe = vi.fn(async (_host: string) => ({
    vendor: 'moonraker' as const,
    host: '10.0.0.1',
    port: 7125,
  }))
  const requestId = randomUUID()

  const probed = await scanConfigurationDiscovery(
    authority,
    requestId,
    scan,
    '10.0.0.1',
    allows,
    probe,
  )

  expect(probe).toHaveBeenCalledTimes(1)
  expect(probe).toHaveBeenCalledWith('10.0.0.1')
  expect(scan).not.toHaveBeenCalled()
  expect(probed).toEqual({
    request_id: requestId,
    ok: true,
    printers: [{ vendor: 'moonraker', host: '10.0.0.1', port: 7125 }],
  })
})

test('a full scan runs the scanner once with a budget below the dispatch deadline', async () => {
  const scan = vi.fn(async (options?: { timeout?: number }) => [])
  const probe = vi.fn(async (_host: string) => undefined)
  const requestId = randomUUID()

  const scanned = await scanConfigurationDiscovery(
    authority,
    requestId,
    scan,
    undefined,
    undefined,
    probe,
  )

  expect(probe).not.toHaveBeenCalled()
  expect(scan).toHaveBeenCalledTimes(1)
  const budget = scan.mock.calls[0]?.[0]?.timeout
  expect(budget).toBeTypeOf('number')
  expect(budget).toBeGreaterThan(0)
  // The scanner has to be able to settle before the deadline expires.
  expect(budget).toBeLessThan(DISCOVERY_TIMEOUT_MS)
  expect(scanned).toEqual({ request_id: requestId, ok: true, printers: [] })
})

test('only validated protocol rows leave the dispatch', async () => {
  const rows = [
    { vendor: 'moonraker', host: '10.0.0.1', port: 7125, serial: 'S1' },
    {
      vendor: 'moonraker',
      host: '10.0.0.2',
      port: 7125,
      api_key: 'must-not-leak',
    },
    { vendor: 'moonraker', host: '10.0.0.3', port: 0 },
    { vendor: 'moonraker', host: '10.0.0.4', port: 70000 },
    { vendor: 'moonraker', host: '10.0.0.5', port: 7125.5 },
    { vendor: 'moonraker', host: 'printer.local', port: 7125 },
    { vendor: 'unsupported', host: '10.0.0.6', port: 7125 },
    null,
    'not-a-printer',
  ]
  const requestId = randomUUID()

  const result = await scanConfigurationDiscovery(
    authority,
    requestId,
    async () => rows as never,
  )

  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error('expected discovered printers')
  expect(result.printers).toEqual([
    { vendor: 'moonraker', host: '10.0.0.1', port: 7125, serial: 'S1' },
    { vendor: 'moonraker', host: '10.0.0.2', port: 7125 },
  ])
  expect(JSON.stringify(result)).not.toContain('must-not-leak')
  expect(DiscoveryResult.parse(result)).toEqual(result)
})

test('a rejected row never consumes a slot of the result budget', async () => {
  const valid = Array.from({ length: 60 }, (_, index) => ({
    vendor: 'moonraker',
    host: `10.0.0.${index + 1}`,
    port: 7125,
  }))

  const result = await scanConfigurationDiscovery(
    authority,
    randomUUID(),
    async () =>
      [
        ...valid,
        { vendor: 'moonraker', host: '10.0.0.200', port: 0 },
        { vendor: 'moonraker', host: 'printer.local', port: 7125 },
        { vendor: 'unsupported', host: '10.0.0.201', port: 7125 },
      ] as never,
  )

  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error('expected discovered printers')
  expect(result.printers).toHaveLength(valid.length)
})

test('the dispatch never returns more rows than the protocol accepts', async () => {
  const rows = Array.from({ length: 65 }, (_, index) => ({
    vendor: 'moonraker',
    host: `10.0.0.${index + 1}`,
    port: 7125,
  }))

  const result = await scanConfigurationDiscovery(
    authority,
    randomUUID(),
    async () => rows as never,
  )

  // The protocol schema caps the row count, so parsing it proves the
  // dispatch respected the payload boundary.
  const parsed = DiscoveryResult.parse(result)
  expect(parsed.ok).toBe(true)
  if (!parsed.ok) throw new Error('expected discovered printers')
  expect(parsed.printers.length).toBeGreaterThan(0)
  expect(parsed.printers.length).toBeLessThan(rows.length)
})

test('a scan that yields no usable result is a failure, not a deadline expiry', async () => {
  const requestId = randomUUID()

  const result = await scanConfigurationDiscovery(
    authority,
    requestId,
    async () => null as never,
  )

  expect(result).toEqual({ request_id: requestId, ok: false, reason: 'failed' })
})

test('a scan that fails after the deadline releases the shared lease', async () => {
  vi.useFakeTimers()
  let fail: (error: Error) => void = () => {}
  const requestId = randomUUID()

  const abandoned = scanConfigurationDiscovery(
    authority,
    requestId,
    async () =>
      new Promise<never[]>((_resolve, reject) => {
        fail = reject
      }),
  )
  await Promise.resolve()
  await vi.advanceTimersByTimeAsync(DISCOVERY_TIMEOUT_MS + 1)

  expect(await abandoned).toEqual({
    request_id: requestId,
    ok: false,
    reason: 'timeout',
  })
  // The abandoned scan still holds the shared lease.
  const busy = await scanConfigurationDiscovery(
    authority,
    randomUUID(),
    async () => [],
  )
  expect(busy.ok).toBe(false)

  // The late failure releases the lease and never escapes unhandled.
  fail(new Error('late scanner failure'))
  await vi.advanceTimersByTimeAsync(1)
  const recovered = await scanConfigurationDiscovery(
    authority,
    randomUUID(),
    async () => [],
  )
  expect(recovered).toEqual({
    request_id: recovered.request_id,
    ok: true,
    printers: [],
  })
})
