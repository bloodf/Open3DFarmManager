import { describe, expect, it } from 'vitest'
import {
  DiscoveryResult,
  MAX_DISCOVERY_RESULTS,
  decodeDiscoveryResult,
  discoveryRequest,
  discoveryTargetHash,
  encodeDiscoveryResult,
} from '../../packages/farm-protocol/src/configuration-discovery.ts'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'

const REQUEST_ID = '0f8b3a52-6c1d-4e2f-9a7b-1c2d3e4f5a6b'
const OPERATION_ID = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'

const printer = {
  vendor: 'moonraker',
  host: '192.168.50.20',
  port: 7125,
  serial: 'SN-0001',
  model: 'Voron 2.4',
  name: 'Bancada A',
} as const

const ok = { request_id: REQUEST_ID, ok: true, printers: [printer] } as const

function wire(value: unknown): string {
  return canonicalize(value)
}

describe('discovery target identity', () => {
  it('refuses ambiguous or non-IPv4 probe targets before hashing or framing', async () => {
    for (const host of [
      '',
      ' 192.168.50.20',
      '192.168.50.20 ',
      '192.168.050.20',
      '0192.168.50.20',
      '192.168.50',
      '192.168.50.20/24',
      '192.168.50.20:7125',
      'http://192.168.50.20',
      'printer.local',
      'localhost',
      '::1',
      '::ffff:192.168.50.20',
      '256.1.1.1',
    ]) {
      await expect(discoveryTargetHash(host), host).rejects.toThrow()
      await expect(
        discoveryRequest(REQUEST_ID, OPERATION_ID, host),
        host,
      ).rejects.toThrow()
    }
  })

  it('never lets a probe target collapse onto the scan capability target', async () => {
    const scan = await discoveryTargetHash()
    const probes = await Promise.all(
      ['192.168.50.20', '192.168.50.21', '0.0.0.0'].map((h) =>
        discoveryTargetHash(h),
      ),
    )
    expect(new Set([scan, ...probes]).size, 'distinct targets').toBe(4)
    expect(await discoveryTargetHash('192.168.50.20')).toBe(probes[0])
    expect(await discoveryTargetHash(undefined)).toBe(scan)
  })

  it('binds the status frame to the exact target at revision zero', async () => {
    const scan = await discoveryRequest(REQUEST_ID, OPERATION_ID)
    const probe = await discoveryRequest(
      REQUEST_ID,
      OPERATION_ID,
      '192.168.50.20',
    )
    expect(scan).toEqual({
      v: 1,
      protocol: 'config-v1',
      type: 'status',
      request_id: REQUEST_ID,
      operation_id: OPERATION_ID,
      expected_revision: 0,
      target_sha256: await discoveryTargetHash(),
    })
    expect(probe.target_sha256).toBe(await discoveryTargetHash('192.168.50.20'))
    expect(probe.target_sha256).not.toBe(scan.target_sha256)
  })
})

describe('discovery result refusals', () => {
  it('round-trips a canonical result', () => {
    const encoded = encodeDiscoveryResult(ok)
    expect(decodeDiscoveryResult(encoded)).toEqual(ok)
    const failed = { request_id: REQUEST_ID, ok: false, reason: 'busy' }
    expect(decodeDiscoveryResult(encodeDiscoveryResult(failed))).toEqual(failed)
  })

  it('refuses cross-field mixing of success and failure branches', () => {
    for (const value of [
      { ...ok, reason: 'failed' },
      { request_id: REQUEST_ID, ok: false, reason: 'failed', printers: [] },
      { request_id: REQUEST_ID, ok: false, printers: [printer] },
      { request_id: REQUEST_ID, ok: true },
      { request_id: REQUEST_ID, printers: [printer] },
      { request_id: REQUEST_ID, ok: 'true', printers: [printer] },
    ]) {
      expect(() => decodeDiscoveryResult(wire(value))).toThrow()
      expect(() => encodeDiscoveryResult(value)).toThrow()
    }
  })

  it('never qualifies unknown vendors, reasons or request identities', () => {
    for (const value of [
      { ...ok, printers: [{ ...printer, vendor: 'unknown' }] },
      { ...ok, printers: [{ ...printer, vendor: 'Moonraker' }] },
      { ...ok, printers: [{ ...printer, vendor: '' }] },
      { request_id: REQUEST_ID, ok: false, reason: 'unknown' },
      { request_id: REQUEST_ID, ok: false, reason: 'unauthorized' },
      { ...ok, request_id: REQUEST_ID.toUpperCase() },
      { ...ok, request_id: 'scan-1' },
    ]) {
      expect(() => decodeDiscoveryResult(wire(value))).toThrow()
      expect(() => encodeDiscoveryResult(value)).toThrow()
    }
  })

  it('refuses credential or extra fields on printers and envelopes', () => {
    for (const value of [
      { ...ok, printers: [{ ...printer, password: 'must-not-leak' }] },
      { ...ok, printers: [{ ...printer, access_code: '12345678' }] },
      { ...ok, printers: [{ ...printer, url: 'http://192.168.50.20' }] },
      { ...ok, token: 'must-not-leak' },
      { request_id: REQUEST_ID, ok: false, reason: 'busy', detail: 'x' },
    ]) {
      const encoded = wire(value)
      expect(() => decodeDiscoveryResult(encoded)).toThrow()
      expect(() => encodeDiscoveryResult(value)).toThrow()
    }
  })

  it('refuses non-canonical printer identity fields', () => {
    for (const patch of [
      { host: '192.168.050.20' },
      { host: 'printer.local' },
      { host: '::1' },
      { host: '192.168.50.20:7125' },
      { port: 0 },
      { port: 65536 },
      { port: 7125.5 },
      { port: '7125' },
      { serial: '' },
      { name: 'x'.repeat(129) },
      { name: 'Bancada\nA' },
      { model: 'Voron\u0000' },
      { name: 'Impressora ação' },
      { serial: '\u007f' },
    ]) {
      const value = { ...ok, printers: [{ ...printer, ...patch }] }
      expect(
        () => decodeDiscoveryResult(wire(value)),
        JSON.stringify(patch),
      ).toThrow()
      expect(() => encodeDiscoveryResult(value)).toThrow()
    }
    const minimal = { vendor: 'sdcp', host: '192.168.50.21' }
    expect(decodeDiscoveryResult(wire({ ...ok, printers: [minimal] }))).toEqual(
      { ...ok, printers: [minimal] },
    )
  })

  it('refuses result counts above the bounded maximum', () => {
    const printers = Array.from(
      { length: MAX_DISCOVERY_RESULTS + 1 },
      (_, i) => ({ vendor: 'moonraker', host: `192.168.50.${i + 1}` }),
    )
    expect(
      DiscoveryResult.safeParse({ ...ok, printers: printers.slice(0, -1) })
        .success,
    ).toBe(true)
    expect(() => decodeDiscoveryResult(wire({ ...ok, printers }))).toThrow()
    expect(() => encodeDiscoveryResult({ ...ok, printers })).toThrow()
  })

  it('refuses non-canonical, duplicate-key and non-string wires', () => {
    const canonical = encodeDiscoveryResult(ok)
    expect(() => decodeDiscoveryResult(` ${canonical}`)).toThrow()
    expect(() => decodeDiscoveryResult(JSON.stringify(ok, null, 1))).toThrow()
    expect(() =>
      decodeDiscoveryResult(
        JSON.stringify({
          request_id: REQUEST_ID,
          printers: [printer],
          ok: true,
        }),
      ),
    ).toThrow()
    expect(() =>
      decodeDiscoveryResult(
        `{"ok":false,"reason":"busy","reason":"failed","request_id":"${REQUEST_ID}"}`,
      ),
    ).toThrow()
    expect(() => decodeDiscoveryResult(ok)).toThrow()
    expect(() => decodeDiscoveryResult(undefined)).toThrow()
    expect(() => decodeDiscoveryResult('x'.repeat(60_001))).toThrow()
  })
})
