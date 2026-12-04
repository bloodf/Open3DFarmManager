import { describe, expect, it } from 'vitest'
import { adoptionPrinter } from '../../apps/farm/app/utils/network-adoption.ts'
import type { NetworkDiscovered } from '../../apps/farm/app/utils/network-map.ts'
import {
  discoveryLabel,
  discoveryPrefill,
  discoveryStatus,
  discoveryVendorLabel,
} from '../../apps/farm/app/utils/printer-discovery-view.ts'
import {
  DiscoveryResult,
  MAX_DISCOVERY_RESULTS,
} from '../../packages/farm-protocol/src/configuration-discovery.ts'
import { ConfigurationMoonrakerOrigin } from '../../packages/farm-protocol/src/configuration-target.ts'

const requestId = '00000000-0000-4000-8000-000000000001'
const host = '192.168.1.20'
const vendors = [
  'bambu',
  'moonraker',
  'creality',
  'anycubic',
  'kobra-x',
  'sdcp',
] as const

// Each of these would change where, or as whom, a built origin connects.
const hostileHosts = [
  'printer.local',
  'user@192.168.1.20',
  '192.168.1.20@10.0.0.1',
  '192.168.1.20:80',
  '192.168.1.20/path',
  '192.168.1.20?q=1',
  '192.168.1.20#fragment',
  '192.168.1.20%2F',
  '%31%39%32.168.1.20',
  '192.168.1.20\n',
  ' 192.168.1.20',
  '::1',
  '',
]

const found = (printer: Record<string, unknown>) => ({
  request_id: requestId,
  ok: true,
  printers: [printer],
})

// `host: undefined` models a report that carries no address at all.
type ReportOverrides = Partial<Omit<NetworkDiscovered, 'host'>> & {
  host?: string | undefined
}

const reported = (overrides: ReportOverrides) =>
  ({
    agentId: 'agent',
    vendor: 'moonraker',
    host,
    adopted: false,
    lastSeen: 1_767_225_600_000,
    ...overrides,
  }) as NetworkDiscovered

describe('untrusted discovery data never reaches the view', () => {
  it('rejects unknown vendors, fields, reasons and shapes', () => {
    expect(
      DiscoveryResult.safeParse(found({ vendor: 'bambu', host })).success,
    ).toBe(true)

    for (const result of [
      found({ vendor: 'prusa', host }),
      found({ host }),
      found({ vendor: 'bambu', host, compatible: true }),
      found({ vendor: 'bambu', host, status: 'ready' }),
      found({ vendor: 'bambu', host, serial: '' }),
      found({ vendor: 'bambu', host, serial: null }),
      found({ vendor: 'bambu', host, name: 'a'.repeat(129) }),
      found({ vendor: 'moonraker', host, port: 0 }),
      found({ vendor: 'moonraker', host, port: 65536 }),
      found({ vendor: 'moonraker', host, port: '7125' }),
      { request_id: requestId, ok: 'true', printers: [] },
      { request_id: requestId, ok: true },
      { request_id: requestId, ok: false, reason: 'unknown' },
      { request_id: requestId, ok: false, reason: 'busy', printers: [] },
      {
        request_id: requestId,
        ok: true,
        printers: Array.from({ length: MAX_DISCOVERY_RESULTS + 1 }, () => ({
          vendor: 'bambu',
          host,
        })),
      },
    ])
      expect(
        DiscoveryResult.safeParse(result).success,
        JSON.stringify(result).slice(0, 120),
      ).toBe(false)
  })

  it('rejects hosts that are not a bare IPv4 address', () => {
    for (const hostile of hostileHosts) {
      expect(
        DiscoveryResult.safeParse(found({ vendor: 'moonraker', host: hostile }))
          .success,
        JSON.stringify(hostile),
      ).toBe(false)
      expect(
        adoptionPrinter(reported({ host: hostile })),
        JSON.stringify(hostile),
      ).toBeUndefined()
    }
  })

  it('offers no adoption for an unknown vendor or an incomplete report', () => {
    expect(adoptionPrinter(reported({}))).toBeDefined()
    expect(adoptionPrinter(reported({ vendor: 'prusa' }))).toBeUndefined()
    expect(adoptionPrinter(reported({ host: undefined }))).toBeUndefined()
    expect(adoptionPrinter(reported({ port: 65536 }))).toBeUndefined()
    expect(adoptionPrinter(reported({ adopted: true }))).toBeUndefined()
  })

  it('turns nullable report fields into absent identity', () => {
    const printer = adoptionPrinter(
      reported({
        vendor: 'bambu',
        port: null,
        serial: null,
        model: null,
        name: null,
      }),
    )!
    expect(discoveryPrefill(printer)).toStrictEqual({
      family: 'bambu-lan',
      ip: host,
      serial: '',
      label: '',
    })
  })
})

describe('discovery prefill identity', () => {
  it('invents no identity for a printer that reported only its address', () => {
    expect(discoveryPrefill({ vendor: 'bambu', host })).toStrictEqual({
      family: 'bambu-lan',
      ip: host,
      serial: '',
      label: '',
    })
    expect(discoveryPrefill({ vendor: 'creality', host })).toStrictEqual({
      family: 'creality-native',
      host,
      label: '',
    })
    expect(discoveryPrefill({ vendor: 'anycubic', host })).toStrictEqual({
      family: 'anycubic-lan',
      host,
      port: undefined,
      modelId: undefined,
      deviceId: undefined,
      label: '',
    })
  })

  it('never uses the model as a serial or as the saved label', () => {
    expect(
      discoveryPrefill({ vendor: 'bambu', host, model: 'X1C' }),
    ).toStrictEqual({
      family: 'bambu-lan',
      ip: host,
      serial: '',
      label: '',
    })
  })

  it('keeps only the address and name of a Kobra X', () => {
    expect(
      discoveryPrefill({
        vendor: 'kobra-x',
        host,
        port: 18910,
        serial: 'SERIAL',
        model: 'Anycubic Kobra X',
        name: 'Mesa',
      }),
    ).toStrictEqual({ family: 'anycubic-kobra-x', ip: host, label: 'Mesa' })
  })

  it('offers no setup family for SDCP, however complete the answer', () => {
    expect(
      discoveryPrefill({
        vendor: 'sdcp',
        host,
        port: 3030,
        serial: 'SERIAL',
        model: 'Saturn',
        name: 'Resina',
      }),
    ).toBeNull()
  })

  it('builds a Moonraker origin that targets exactly the discovered address', () => {
    for (const address of ['0.0.0.0', '10.0.0.1', '255.255.255.255'])
      for (const port of [undefined, 1, 80, 443, 7125, 65535]) {
        const prefill = discoveryPrefill({
          vendor: 'moonraker',
          host: address,
          ...(port === undefined ? {} : { port }),
          name: '@evil.example/path',
        })
        if (prefill?.family !== 'klipper-moonraker')
          throw new Error('expected a Moonraker prefill')

        expect(prefill.origin).toBe(
          port === undefined
            ? `http://${address}`
            : `http://${address}:${port}`,
        )
        expect(
          ConfigurationMoonrakerOrigin.safeParse(prefill.origin).success,
        ).toBe(true)
        const url = new URL(prefill.origin)
        expect(url.hostname).toBe(address)
        expect(Number(url.port || 80)).toBe(port ?? 80)
        expect(url.username).toBe('')
        expect(url.pathname).toBe('/')
      }
  })
})

describe('discovery labels and status', () => {
  it('labels every known vendor distinctly', () => {
    const labels = vendors.map((vendor) => discoveryVendorLabel(vendor))
    expect(labels).toEqual([
      'Bambu Lab',
      'Moonraker',
      'Creality',
      'Anycubic',
      'Anycubic Kobra X',
      'Elegoo SDCP',
    ])
  })

  it('prefers the reported name, then the model, then the vendor', () => {
    const printer = { vendor: 'sdcp', host } as const
    expect(discoveryLabel({ ...printer, model: 'Saturn', name: 'A' })).toBe('A')
    expect(discoveryLabel({ ...printer, model: 'Saturn' })).toBe('Saturn')
    expect(discoveryLabel(printer)).toBe('Elegoo SDCP')
  })

  it('reports no printer count for any failure reason', () => {
    for (const reason of ['busy', 'timeout', 'failed', 'rejected'] as const)
      expect(
        discoveryStatus({ request_id: requestId, ok: false, reason }),
      ).toBe('Não foi possível procurar impressoras. Tente novamente.')
  })

  it('counts exactly the printers received, up to the protocol limit', () => {
    for (const count of [1, 2, MAX_DISCOVERY_RESULTS])
      expect(
        discoveryStatus({
          request_id: requestId,
          ok: true,
          printers: Array.from({ length: count }, () => ({
            vendor: 'bambu' as const,
            host,
          })),
        }),
      ).toBe(`${count} impressora(s) encontrada(s).`)
  })
})
