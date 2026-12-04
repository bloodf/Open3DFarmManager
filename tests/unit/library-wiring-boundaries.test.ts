import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  createConnectorLibrary,
  createPrinterProfiles,
  DEFAULT_LIBRARY_CACHE_BYTES,
} from '../../packages/connector/src/runtime/library-print-wiring.ts'
import type { PrinterState } from '../../packages/farm-protocol/src/state.ts'

// Every runtime dependency of the wiring is a double: no directory, file,
// socket or request is created by this file.
const doubles = vi.hoisted(() => ({
  createLibraryCache: vi.fn(),
  createHttpsLibraryDownloader: vi.fn(),
  createLibraryPrintStarter: vi.fn(),
  migrateLibrary: vi.fn(),
  createLibraryRelay: vi.fn(),
  createLibraryStore: vi.fn(),
}))
vi.mock('../../packages/connector/src/runtime/library-cache.ts', () => ({
  createLibraryCache: doubles.createLibraryCache,
}))
vi.mock('../../packages/connector/src/runtime/library-print-start.ts', () => ({
  createHttpsLibraryDownloader: doubles.createHttpsLibraryDownloader,
  createLibraryPrintStarter: doubles.createLibraryPrintStarter,
}))
vi.mock('../../packages/connector/src/runtime/library-migration.ts', () => ({
  migrateLibrary: doubles.migrateLibrary,
}))
vi.mock('../../packages/connector/src/runtime/library-relay.ts', () => ({
  createLibraryRelay: doubles.createLibraryRelay,
}))
vi.mock('../../packages/connector/src/runtime/library-store.ts', () => ({
  createLibraryStore: doubles.createLibraryStore,
}))

const cache = { name: 'cache' }
const store = { name: 'store' }
const download = vi.fn()
const run = vi.fn()
const signLibraryProof = vi.fn()
const dataDirectory = '/connector-data'
const sha256 = 'a'.repeat(64)

function config(
  extra: Partial<Parameters<typeof createConnectorLibrary>[0]> = {},
): Parameters<typeof createConnectorLibrary>[0] {
  return {
    endpoint: 'https://farm.test/api/connector/telemetry',
    credential: {
      device_token: 'device-token',
      farm_id: 'farm-1',
      agent_id: 'agent-1',
    },
    identity: { signLibraryProof },
    dataDirectory,
    ...extra,
  }
}

async function enabled(
  extra: Partial<Parameters<typeof createConnectorLibrary>[0]> = {},
) {
  const library = await createConnectorLibrary(config(extra))
  if (!library) throw new Error('library should be enabled')
  return library
}

const downloaderConfig = () =>
  doubles.createHttpsLibraryDownloader.mock.calls[0]![0]

beforeEach(() => {
  vi.resetAllMocks()
  doubles.createLibraryCache.mockResolvedValue(cache)
  doubles.createLibraryStore.mockResolvedValue(store)
  doubles.createHttpsLibraryDownloader.mockReturnValue(download)
  doubles.createLibraryRelay.mockReturnValue({ run })
  run.mockResolvedValue(undefined)
  signLibraryProof.mockReturnValue({ 'x-proof': 'signed' })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('library disabled', () => {
  test.each([
    '',
    'farm.test',
    '/api/connector/telemetry',
    'http://farm.test',
    'ws://farm.test',
    'wss://farm.test',
    'file:///srv/farm',
  ])('endpoint %j builds nothing and signs nothing', async (endpoint) => {
    await expect(
      createConnectorLibrary(config({ endpoint })),
    ).resolves.toBeUndefined()
    for (const factory of Object.values(doubles))
      expect(factory).not.toHaveBeenCalled()
    expect(signLibraryProof).not.toHaveBeenCalled()
  })
})

describe('library enabled', () => {
  test('uses defaults under the data directory and starts nothing by itself', async () => {
    const library = await enabled()

    expect(library.store).toBe(store)
    expect(DEFAULT_LIBRARY_CACHE_BYTES).toBe(2 * 1024 ** 3)
    expect(doubles.createLibraryCache).toHaveBeenCalledExactlyOnceWith({
      directory: join(dataDirectory, 'library-cache'),
      maxBytes: DEFAULT_LIBRARY_CACHE_BYTES,
    })
    // Unset limits stay absent, so the store applies its own defaults.
    expect(doubles.createLibraryStore.mock.calls).toStrictEqual([
      [{ directory: join(dataDirectory, 'library') }],
    ])
    expect(Object.keys(downloaderConfig()).sort()).toEqual([
      'baseUrl',
      'headers',
    ])
    expect(download).not.toHaveBeenCalled()
    expect(doubles.createLibraryPrintStarter).not.toHaveBeenCalled()
    expect(doubles.migrateLibrary).not.toHaveBeenCalled()
    expect(doubles.createLibraryRelay).not.toHaveBeenCalled()
    expect(signLibraryProof).not.toHaveBeenCalled()
  })

  test('passes the configured directory and limits to the store and cache', async () => {
    await enabled({
      library: {
        directory: '/srv/library',
        quotaBytes: 10,
        retentionDays: 7,
        keepVersions: 3,
        cacheMaxBytes: 20,
      },
    })

    expect(doubles.createLibraryStore.mock.calls).toStrictEqual([
      [
        {
          directory: '/srv/library',
          quotaBytes: 10,
          retentionDays: 7,
          keepVersions: 3,
        },
      ],
    ])
    expect(doubles.createLibraryCache).toHaveBeenCalledWith({
      directory: join(dataDirectory, 'library-cache'),
      maxBytes: 20,
    })
  })

  test('an explicit cache bound wins over the runtime configuration', async () => {
    await enabled({ cacheMaxBytes: 5, library: { cacheMaxBytes: 20 } })

    expect(doubles.createLibraryCache).toHaveBeenCalledWith(
      expect.objectContaining({ maxBytes: 5 }),
    )
  })

  test('only the server origin and the configured trust anchor reach the network ports', async () => {
    const library = await enabled({
      endpoint: 'https://user:secret@farm.test:8443/api/x?token=1#part',
      ca: 'private-ca',
    })
    const signal = new AbortController().signal
    await library.serveRelay(signal)

    expect(downloaderConfig()).toMatchObject({
      baseUrl: 'https://farm.test:8443',
      ca: 'private-ca',
    })
    expect(doubles.createLibraryRelay.mock.calls[0]![0]).toStrictEqual({
      baseUrl: 'https://farm.test:8443',
      headers: downloaderConfig().headers,
      store,
      signal,
      ca: 'private-ca',
    })
  })

  test('every request carries the credential and a fresh proof', async () => {
    vi.useFakeTimers()
    signLibraryProof.mockImplementation(({ now }: { now: number }) => ({
      'x-proof': `proof-${now}`,
    }))
    await enabled()
    const { headers } = downloaderConfig()

    for (const now of [1_000, 9_000]) {
      vi.setSystemTime(now)
      expect(headers()).toStrictEqual({
        authorization: 'Bearer device-token',
        'x-connector-agent': 'agent-1',
        'x-connector-farm': 'farm-1',
        'x-proof': `proof-${now}`,
      })
      expect(signLibraryProof).toHaveBeenLastCalledWith({
        token: 'device-token',
        agentId: 'agent-1',
        farmId: 'farm-1',
        now,
      })
    }
    expect(signLibraryProof).toHaveBeenCalledTimes(2)
  })

  test('a signing failure yields no headers, never unproven ones', async () => {
    const failure = new Error('no key')
    signLibraryProof.mockImplementation(() => {
      throw failure
    })
    await enabled()

    expect(() => downloaderConfig().headers()).toThrow(failure)
  })
})

describe('missing dependencies', () => {
  test('an unusable cache rejects before the store is opened', async () => {
    const failure = new Error('cache unavailable')
    doubles.createLibraryCache.mockRejectedValue(failure)

    await expect(createConnectorLibrary(config())).rejects.toBe(failure)
    expect(doubles.createLibraryStore).not.toHaveBeenCalled()
  })

  test('an unusable store rejects instead of returning a partial library', async () => {
    const failure = new Error('store unavailable')
    doubles.createLibraryStore.mockRejectedValue(failure)

    await expect(createConnectorLibrary(config())).rejects.toBe(failure)
  })
})

describe('refusal propagation', () => {
  test('a starter is wired to this library and its refusal passes through', async () => {
    const refusal = { ok: false, code: 'download-failed', message: 'recusado' }
    const starter = { start: vi.fn().mockResolvedValue(refusal) }
    doubles.createLibraryPrintStarter.mockReturnValue(starter)
    const library = await enabled()
    const profile = async () => undefined
    const built = library.starterFor(profile)

    expect(doubles.createLibraryPrintStarter).toHaveBeenCalledExactlyOnceWith({
      cache,
      download,
      local: store,
      profile,
    })
    expect(built).toBe(starter)
    await expect(built.start({} as never)).resolves.toBe(refusal)
  })

  async function transferFor() {
    const direction = 'server-to-connector' as const
    const outcomes = [{ outcome: 'stays', reason: 'refused' }]
    doubles.migrateLibrary.mockResolvedValue(outcomes)
    const library = await enabled()
    const controller = new AbortController()
    const versions = [{ version_id: 'v1' }] as never

    await expect(
      library.migrate(direction, versions, controller.signal),
    ).resolves.toBe(outcomes)
    const input = doubles.migrateLibrary.mock.calls[0]![0]
    expect(input).toMatchObject({ direction, versions, store })
    return { transfer: input.transfer, signal: controller.signal }
  }

  test('migration pulls once under the caller signal and keeps the failure', async () => {
    const { transfer, signal } = await transferFor()
    const stream = { name: 'stream' }
    download.mockResolvedValueOnce({ stream, size: 4 })

    await expect(transfer.pull(sha256, 4)).resolves.toBe(stream)
    expect(download).toHaveBeenLastCalledWith(sha256, signal)

    const failure = new Error('download-failed')
    download.mockRejectedValue(failure)
    await expect(transfer.pull(sha256, 4)).rejects.toBe(failure)
    expect(download).toHaveBeenCalledTimes(2)
  })

  test('pushing to the server is refused without any request', async () => {
    const { transfer } = await transferFor()

    await expect(transfer.push(sha256, 4, [])).rejects.toThrow(
      'Server receiver for Connector files is not available',
    )
    expect(download).not.toHaveBeenCalled()
    expect(doubles.createLibraryRelay).not.toHaveBeenCalled()
  })

  test('a failed migration rejects with the original error', async () => {
    const failure = new Error('index-unreadable')
    doubles.migrateLibrary.mockRejectedValue(failure)
    const library = await enabled()

    await expect(
      library.migrate('server-to-connector', [], new AbortController().signal),
    ).rejects.toBe(failure)
    expect(doubles.migrateLibrary).toHaveBeenCalledTimes(1)
  })

  test('the relay forwards diagnostics and is not restarted after it fails', async () => {
    const failure = new Error('relay refused')
    run.mockRejectedValue(failure)
    const library = await enabled()
    const onDiagnostic = vi.fn()

    await expect(
      library.serveRelay(new AbortController().signal, onDiagnostic),
    ).rejects.toBe(failure)
    expect(doubles.createLibraryRelay).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ onDiagnostic }),
    )
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('observed printer profile', () => {
  const report = (printerKey: string, extra: Record<string, unknown>) =>
    ({ printerKey, ...extra }) as unknown as PrinterState

  test('an empty nozzle list is no profile', () => {
    const profiles = createPrinterProfiles()
    profiles.observe(report('a', { machine: { nozzleDiametersMm: [] } }))

    expect(profiles.read('a')).toBeUndefined()
  })

  test('one printer never lends its machine report to another', () => {
    const profiles = createPrinterProfiles()
    profiles.observe(
      report('a', {
        machine: {
          nozzleDiametersMm: [0.4],
          bedSizeMm: { x: 1, y: 2, z: 3, extra: 4 },
        },
      }),
    )
    profiles.observe(report('b', { identity: { model: 'Modelo B' } }))

    expect(profiles.read('b')).toBeUndefined()
    expect(profiles.read('a')).toStrictEqual({
      model: '',
      nozzleDiameters: [0.4],
      bedSize: { x: 1, y: 2, z: 3 },
    })
  })
})
