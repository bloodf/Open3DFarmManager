import { describe, expect, it, vi } from 'vitest'
import {
  readSystemServices,
  serviceCommand,
} from '../../packages/connector/src/moonraker/control-system-services.ts'
import { PrinterDetailStreamUpdate } from '../../packages/farm-protocol/src/printer-detail-stream.ts'

const reads = [
  ['machine.proc_stats'],
  ['machine.update.status', { refresh: false }],
  ['server.info'],
]

const healthy: Record<string, unknown> = {
  'machine.proc_stats': {
    system_cpu_usage: { cpu: 9 },
    system_memory: { used: 1024 },
    cpu_temp: 47,
  },
  'machine.update.status': {
    version_info: { klipper: { version: 'v1', remote_version: 'v2' } },
  },
  'server.info': { klippy_state: 'ready' },
}

const answering = (replies: Record<string, unknown>) =>
  vi.fn(async (method: string) => replies[method])

/** The detail stream drops the whole frame when any system field is invalid. */
const fitsDetailFrame = (detail: unknown) =>
  PrinterDetailStreamUpdate.safeParse({
    v: 1,
    t: 'detail.update',
    printerKey: 'sv06',
    seq: 0,
    capabilities: ['system'],
    detail,
  }).success

describe('service command allowlist', () => {
  it.each([
    ['klipper_restart', 'printer.restart'],
    ['firmware_restart', 'printer.firmware_restart'],
    ['moonraker_restart', 'server.restart'],
  ])('builds %s as one fixed method without parameters', (op, method) => {
    expect(serviceCommand({ op })).toStrictEqual({ method })
  })

  it.each([
    ['no arguments', undefined],
    ['null', null],
    ['a bare operation string', 'klipper_restart'],
    ['an array', ['klipper_restart']],
    ['an empty object', {}],
    ['an operation list', { op: ['klipper_restart'] }],
    ['an unknown operation', { op: 'host_reboot' }],
    ['a raw RPC method', { op: 'machine.reboot' }],
    ['an allowed RPC method name', { op: 'server.restart' }],
    ['a different case', { op: 'Klipper_Restart' }],
    ['a padded operation', { op: 'klipper_restart ' }],
    ['a prototype key', { op: '__proto__' }],
    ['an inherited property', { op: 'toString' }],
    ['a service name', { op: 'klipper_restart', service: 'sshd' }],
    ['a method override', { op: 'klipper_restart', method: 'machine.reboot' }],
    ['extra parameters', { op: 'moonraker_restart', params: {} }],
  ])('refuses %s', (_, args) => {
    expect(() => serviceCommand(args)).toThrow()
  })
})

describe('system service reads', () => {
  it('asks each read-only method once and never refreshes or restarts', async () => {
    const request = answering(healthy)
    await readSystemServices(request)
    expect(request.mock.calls).toEqual(reads)
  })

  it('returns nothing, without retry or fallback, when every read fails', async () => {
    const request = vi.fn(async () => {
      throw new Error('Moonraker query failed')
    })
    expect(await readSystemServices(request)).toStrictEqual({})
    expect(request.mock.calls).toEqual(reads)
  })

  it.each([
    ['machine.proc_stats', 'host', ['firmware', 'updates']],
    ['machine.update.status', 'updates', ['firmware', 'host']],
    ['server.info', 'firmware', ['host', 'updates']],
  ])('omits only what a failed %s provides', async (failed, omitted, kept) => {
    const request = vi.fn(async (method: string) => {
      if (method === failed) throw new Error('Moonraker query failed')
      return healthy[method]
    })
    const result = await readSystemServices(request)
    expect(result).not.toHaveProperty(omitted)
    expect(Object.keys(result).sort()).toEqual(kept)
    expect(request.mock.calls).toEqual(reads)
  })

  it.each([
    ['null', null],
    ['no result', undefined],
    ['text', 'ok'],
    ['a number', 42],
    ['a boolean', false],
    ['an array', [{ klippy_state: 'ready' }]],
    ['an empty object', {}],
    [
      'wrongly shaped members',
      {
        system_cpu_usage: [9],
        system_memory: 'full',
        cpu_temp: '47',
        version_info: [{ version: 'v1' }],
        klippy_state: { state: 'ready' },
      },
    ],
    [
      'wrongly typed readings',
      {
        system_cpu_usage: { cpu: '9' },
        system_memory: { used: '1024' },
        cpu_temp: null,
        version_info: 'v1',
        klippy_state: 1,
      },
    ],
  ])('invents no reading from %s', async (_, reply) => {
    const request = vi.fn(async () => reply)
    const result = await readSystemServices(request)
    expect(result.firmware).toBeUndefined()
    expect(result.host?.cpuLoad).toBeUndefined()
    expect(result.host?.memoryBytes).toBeUndefined()
    expect(result.host?.temperatureC).toBeUndefined()
    expect(result.updates ?? []).toEqual([])
    expect(fitsDetailFrame(result)).toBe(true)
    expect(request.mock.calls).toEqual(reads)
  })

  it.each([
    [-5, 0],
    [250, 100],
  ])('clamps a CPU load of %s to %s', async (cpu, cpuLoad) => {
    const result = await readSystemServices(
      answering({ 'machine.proc_stats': { system_cpu_usage: { cpu } } }),
    )
    expect(result.host?.cpuLoad).toBe(cpuLoad)
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'drops non-finite %s readings',
    async (value) => {
      const result = await readSystemServices(
        answering({
          'machine.proc_stats': {
            system_cpu_usage: { cpu: value },
            system_memory: { used: value },
            cpu_temp: value,
          },
        }),
      )
      expect(result.host?.cpuLoad).toBeUndefined()
      expect(result.host?.memoryBytes).toBeUndefined()
      expect(result.host?.temperatureC).toBeUndefined()
      expect(fitsDetailFrame(result)).toBe(true)
    },
  )

  it('keeps oversized and hostile replies inside the detail frame limits', async () => {
    const long = 'x'.repeat(4096)
    const loneSurrogate = '\uD800'
    const component = {
      version: long,
      remote_version: loneSurrogate,
      command: 'machine.reboot',
    }
    const request = answering({
      'machine.proc_stats': {
        system_cpu_usage: { cpu: 1e308 },
        system_memory: { used: Number.MAX_VALUE },
        cpu_temp: -1e308,
      },
      'machine.update.status': {
        version_info: Object.fromEntries([
          [`${loneSurrogate}${long}`, component],
          ...Array.from({ length: 100 }, (_, i) => [`part${i}`, component]),
        ]),
      },
      'server.info': { klippy_state: `${long}${loneSurrogate}` },
    })
    const result = await readSystemServices(request)
    expect(result.updates).toHaveLength(64)
    expect(result.updates?.[0]).toStrictEqual({
      name: `�${'x'.repeat(127)}`,
      installed: 'x'.repeat(128),
      available: '�',
    })
    expect(result.firmware).toStrictEqual({
      state: 'x'.repeat(128),
      message: '',
    })
    expect(fitsDetailFrame(result)).toBe(true)
    expect(request.mock.calls).toEqual(reads)
  })
})
