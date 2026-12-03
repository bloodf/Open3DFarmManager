/**
 * #994: integration uploads are idempotent by content identity, before any
 * client reference exists. The real upload service and HTTP handler run over
 * the in-process `MemoryLibraryStore`. This proves the service contract and
 * the Memory model only: it is not evidence of Postgres locking, contention or
 * retention, which the deferred Postgres cases in rv-940f cover. No printer is
 * involved and no command is sent.
 */
import { createHash, randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => {
  const kept: Buffer[] = []
  return {
    service: undefined as unknown,
    kept,
    serverPut: vi.fn((body: AsyncIterable<Uint8Array>) => keep(body)),
    connectorPut: vi.fn(
      (input: {
        body: AsyncIterable<Uint8Array>
        farmId: string
        agentId: string
      }) => keep(input.body),
    ),
  }
})

vi.mock('nuxt/server', () => ({
  useRuntimeConfig: () => ({ library: { enabled: true } }),
}))
vi.mock('../../apps/farm/server/utils/integration-jobs-runtime.ts', () => ({
  integrationLibraryRuntime: async () => ({ service: state.service }),
}))
vi.mock('../../apps/farm/server/utils/library/runtime.ts', () => ({
  libraryRuntime: async () => ({
    blobs: { put: state.serverPut },
    relay: { put: state.connectorPut },
  }),
}))

import {
  IntegrationLibraryService,
  LibraryBusy,
  MemoryLibraryStore,
  type IntegrationLibraryStore,
  type IntegrationLibraryUploads,
  type LibraryFile,
  type NewLibraryVersion,
} from '../../apps/farm/server/services/integration-library.ts'
import { PostgresIntegrationLibrary } from '../../apps/farm/server/storage/integration-library-postgres.ts'
import type { IntegrationGrant } from '../../apps/farm/server/services/integration-apps.ts'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'
import { uploadIntegrationLibrary } from '../../apps/farm/server/utils/integration-library-http.ts'

afterEach(() => vi.restoreAllMocks())

const sha = (data: Uint8Array) =>
  createHash('sha256').update(data).digest('hex')
const gcode = (label: string) =>
  Buffer.from(`; ${label}\nG28\n${'G1 X10 Y10\n'.repeat(20)}`)

async function keep(body: AsyncIterable<Uint8Array>) {
  const parts: Buffer[] = []
  for await (const part of body) parts.push(Buffer.from(part))
  const bytes = Buffer.concat(parts)
  state.kept.push(bytes)
  return { sha256: sha(bytes), size: bytes.length, created: true }
}

const FARM = '11111111-1111-4111-8111-111111111111'
const OTHER_FARM = '22222222-2222-4222-8222-222222222222'
const AGENT = '33333333-3333-4333-8333-333333333333'
const NEW_AGENT = '44444444-4444-4444-8444-444444444444'
const APP = '55555555-5555-4555-8555-555555555555'

function principalFor(farms: string[]): IntegrationPrincipal {
  const scopes: IntegrationGrant['scopes'] = ['library:read', 'library:write']
  return {
    appId: APP,
    scopes,
    grants: farms.map((farmId) => ({
      id: randomUUID(),
      appId: APP,
      farmId,
      printerAssignmentId: null,
      scopes,
      requiresApproval: false,
      createdAt: 1,
      disabledAt: null,
      disabledReason: null,
    })),
  }
}
const principal = principalFor([FARM, OTHER_FARM])

function storeWith(mode: 'server' | 'connector' = 'connector') {
  const store = new MemoryLibraryStore()
  store.modes.set(FARM, mode)
  store.modes.set(OTHER_FARM, mode)
  store.agents.set(FARM, AGENT)
  store.agents.set(OTHER_FARM, AGENT)
  return store
}

let seeded = 0
/** An existing version, as an earlier upload stored it. */
function version(
  bytes: Uint8Array,
  fields: Partial<NewLibraryVersion> = {},
): NewLibraryVersion {
  seeded += 1
  return {
    id: randomUUID(),
    itemId: randomUUID(),
    farmId: FARM,
    title: `seeded ${seeded}`,
    originalName: 'part.gcode',
    kind: 'gcode',
    sha256: sha(bytes),
    sizeBytes: bytes.length,
    plateCount: 1,
    storageLocation: 'connector',
    agentId: AGENT,
    createdAt: 1_000 + seeded,
    versionNumber: 1,
    ...fields,
  }
}

const upload = (
  service: IntegrationLibraryService,
  bytes: Uint8Array,
  name = 'part.gcode',
  extra: { farmId?: string; resinProfile?: string } = {},
) =>
  service.upload(
    principal,
    {
      farmId: extra.farmId ?? FARM,
      name,
      bytes,
      ...(extra.resinProfile === undefined
        ? {}
        : { resinProfile: extra.resinProfile }),
    },
    1 << 20,
  )

async function uploaded(result: ReturnType<typeof upload>) {
  const settled = await result
  if (!settled.ok) throw new Error(settled.problem)
  return settled.value
}

const versionCount = async (store: MemoryLibraryStore, farmId = FARM) =>
  (await store.list(farmId, null, 1_000)).length

describe('rowless adapter compatibility', () => {
  it.each(['server', 'connector'] as const)(
    'uses Memory upload rows and the real Postgres retain callback in %s mode',
    async (mode) => {
      // postgres() is lazy; any accidental query must fail this upload.
      const sql = postgres('postgres://fixture:fixture@127.0.0.1:1/fixture', {
        connect_timeout: 1,
      })
      const rows = storeWith(mode)
      class RowlessLibrary extends PostgresIntegrationLibrary {
        override readonly uploads: IntegrationLibraryUploads = rows.uploads
        override getMode(farmId: string) {
          return rows.getMode(farmId)
        }
        override agentFor(farmId: string) {
          return rows.agentFor(farmId)
        }
        override async fits() {
          return true
        }
        override async insertAudit() {}
      }
      try {
        state.kept = []
        state.serverPut.mockClear()
        state.connectorPut.mockClear()
        const store = new RowlessLibrary(sql)
        const find = vi.spyOn(rows.uploads, 'find')
        const findOrCreate = vi.spyOn(rows.uploads, 'findOrCreate')
        const retain = vi.spyOn(store, 'retain')
        const bytes = gcode(`rowless ${mode}`)
        const service = new IntegrationLibraryService(store)
        const first = await uploaded(upload(service, bytes))
        const again = await uploaded(upload(service, bytes))

        expect(first.deduplicated).toBe(false)
        expect(again).toEqual({ ...first, deduplicated: true })
        expect(await versionCount(rows)).toBe(1)
        expect(find).toHaveBeenCalledTimes(2)
        expect(findOrCreate).toHaveBeenCalledTimes(2)
        const target = {
          farmId: FARM,
          agentId: mode === 'server' ? null : AGENT,
        }
        // Memory has no blob bytes: server findOrCreate also invokes rewrite.
        const writes = mode === 'server' ? 4 : 2
        expect(retain.mock.calls).toEqual(
          Array.from({ length: writes }, () => [
            sha(bytes),
            bytes,
            mode,
            target,
          ]),
        )
        expect(state.kept).toEqual(Array.from({ length: writes }, () => bytes))
        expect(state.serverPut).toHaveBeenCalledTimes(
          mode === 'server' ? writes : 0,
        )
        expect(state.connectorPut).toHaveBeenCalledTimes(
          mode === 'connector' ? writes : 0,
        )
        if (mode === 'connector')
          for (const [input] of state.connectorPut.mock.calls)
            expect(input).toMatchObject(target)
      } finally {
        await sql.end()
      }
    },
  )
})

describe('content identity', () => {
  it('resolves to a matching version older than 100 newer items and adds nothing', async () => {
    const store = storeWith()
    const bytes = gcode('old')
    const old = version(bytes, { createdAt: 1 })
    store.seed(old)
    for (let n = 0; n < 100; n += 1)
      store.seed(version(gcode(`newer ${n}`), { createdAt: 10_000 + n }))
    expect(
      (await store.list(FARM, null, 100)).map((item) => item.latest.id),
    ).not.toContain(old.id)
    const service = new IntegrationLibraryService(store)

    const value = await uploaded(upload(service, bytes, 'renamed.gcode'))
    expect(value).toEqual({
      item: {
        id: old.itemId,
        farmId: FARM,
        title: old.title,
        storageMode: 'connector',
      },
      version: {
        id: old.id,
        itemId: old.itemId,
        versionNumber: 1,
        sha256: sha(bytes),
        sizeBytes: bytes.length,
        storageLocation: 'connector',
        originalName: 'part.gcode',
        kind: 'gcode',
        plateCount: 1,
        createdAt: 1,
      },
      storageMode: 'connector',
      deduplicated: true,
    })
    expect(await versionCount(store)).toBe(101)
    expect(service.events).toEqual([])
    expect(service.audits).toEqual([])
  })

  it('returns the matching historical version, not its item’s latest one', async () => {
    const store = storeWith()
    const bytes = gcode('historical')
    const first = version(bytes, { createdAt: 5 })
    const latest = version(gcode('latest'), {
      itemId: first.itemId,
      versionNumber: 2,
      createdAt: 6,
      originalName: 'latest.gcode',
    })
    store.seed(first)
    store.seed(latest)
    const before = await store.version(first.id)
    const service = new IntegrationLibraryService(store)

    const value = await uploaded(upload(service, bytes))
    expect(value.deduplicated).toBe(true)
    expect(value.item.id).toBe(first.itemId)
    expect(value.version).toMatchObject({
      id: first.id,
      versionNumber: 1,
      sha256: sha(bytes),
    })
    expect(value.version.id).not.toBe(latest.id)
    // Neither version changed and nothing was added.
    expect(await store.version(first.id)).toEqual(before)
    expect(await store.version(latest.id)).toMatchObject({ id: latest.id })
    expect(await versionCount(store)).toBe(2)
  })

  it('picks the oldest of existing duplicates and keeps them all', async () => {
    const store = storeWith()
    const bytes = gcode('duplicates')
    const newer = version(bytes, { createdAt: 20 })
    const older = version(bytes, { createdAt: 10 })
    store.seed(newer)
    store.seed(older)
    const service = new IntegrationLibraryService(store)
    for (let attempt = 0; attempt < 2; attempt += 1)
      expect((await uploaded(upload(service, bytes))).version.id).toBe(older.id)
    expect(await versionCount(store)).toBe(2)
  })

  it('never matches across farms, storage locations or deleted versions', async () => {
    const store = storeWith()
    const bytes = gcode('isolated')
    store.seed(version(bytes, { farmId: OTHER_FARM }))
    store.seed(version(bytes, { storageLocation: 'server', agentId: null }))
    const deleted = version(bytes)
    store.seed(deleted)
    store.softDeleteVersion(deleted.id, 99)
    const service = new IntegrationLibraryService(store)

    const value = await uploaded(upload(service, bytes))
    expect(value.deduplicated).toBe(false)
    expect(value.version.id).not.toBe(deleted.id)
    expect(value.version.storageLocation).toBe('connector')
    expect(service.events).toEqual([
      {
        type: 'library.version.created',
        farmId: FARM,
        itemId: value.item.id,
        versionId: value.version.id,
        storageMode: 'connector',
        sha256: sha(bytes),
      },
    ])
    expect(await versionCount(store, OTHER_FARM)).toBe(1)
  })

  it.each(['server', 'connector'] as const)(
    'in %s mode, separates kind, resin profile and resin format',
    async (mode) => {
      const store = storeWith(mode)
      const service = new IntegrationLibraryService(store)
      const bytes = gcode(`formats ${mode}`)
      const ids = [
        await uploaded(upload(service, bytes, 'part.gcode')),
        await uploaded(
          upload(service, bytes, 'part.ctb', {
            resinProfile: 'elegoo:saturn-4-ultra',
          }),
        ),
        await uploaded(
          upload(service, bytes, 'part.goo', {
            resinProfile: 'elegoo:saturn-4-ultra',
          }),
        ),
        await uploaded(
          upload(service, bytes, 'part.ctb', {
            resinProfile: 'elegoo:mars-5-ultra',
          }),
        ),
      ]
      expect(ids.map((value) => value.deduplicated)).toEqual([
        false,
        false,
        false,
        false,
      ])
      expect(new Set(ids.map((value) => value.version.id)).size).toBe(4)
      expect(ids.map((value) => value.version.storageLocation)).toEqual([
        mode,
        mode,
        mode,
        mode,
      ])

      // The same identity again, whatever the name's case or stem.
      const again = await uploaded(
        upload(service, bytes, 'Other.CTB', {
          resinProfile: 'elegoo:saturn-4-ultra',
        }),
      )
      expect(again).toMatchObject({
        deduplicated: true,
        version: {
          id: ids[1]!.version.id,
          kind: 'resin',
          resinProfile: 'elegoo:saturn-4-ultra',
          originalName: 'part.ctb',
        },
      })
      expect(
        (await uploaded(upload(service, bytes, 'copy.gcode'))).version.id,
      ).toBe(ids[0]!.version.id)
      expect(await versionCount(store)).toBe(4)
      expect(service.events).toHaveLength(4)
      expect(
        service.audits.filter((entry) => entry.outcome === 'created'),
      ).toHaveLength(4)
    },
  )
})

describe('kept files', () => {
  it('restores a purged server file and revives its version where it was', async () => {
    const store = storeWith('server')
    const bytes = gcode('purged server')
    const old = version(bytes, { storageLocation: 'server', agentId: null })
    // Seeded without bytes: retention removed the file.
    store.seed(old)
    expect(store.bytes.has(sha(bytes))).toBe(false)
    const retain = vi.spyOn(store, 'retain')
    const service = new IntegrationLibraryService(store)

    const value = await uploaded(upload(service, bytes))
    expect(value).toMatchObject({ deduplicated: true, version: { id: old.id } })
    expect(retain.mock.calls).toEqual([
      [sha(bytes), bytes, 'server', { farmId: FARM, agentId: null }],
    ])
    expect(store.bytes.get(sha(bytes))).toEqual(bytes)
    expect(await store.version(old.id)).toMatchObject({
      id: old.id,
      storageMode: 'server',
    })
    expect(await versionCount(store)).toBe(1)
  })

  it('restores a connector file on its original Connector, never the farm’s current one', async () => {
    const store = storeWith('connector')
    const bytes = gcode('original holder')
    const old = version(bytes, { agentId: AGENT })
    store.seed(old)
    // Uploads now go to another Connector.
    store.agents.set(FARM, NEW_AGENT)
    const retain = vi.spyOn(store, 'retain')
    const fits = vi.spyOn(store, 'fits')
    const service = new IntegrationLibraryService(store)

    const value = await uploaded(upload(service, bytes))
    expect(value).toMatchObject({ deduplicated: true, version: { id: old.id } })
    const target = { farmId: FARM, agentId: AGENT }
    expect(retain.mock.calls).toEqual([
      [sha(bytes), bytes, 'connector', target],
    ])
    expect(fits.mock.calls.map(([file]) => file.agentId)).toEqual([
      AGENT,
      AGENT,
    ])
    expect(await store.version(old.id)).toMatchObject({ agentId: AGENT })
  })

  it('fails closed when the matched version has no Connector to restore to', async () => {
    const store = storeWith('connector')
    const bytes = gcode('no holder')
    store.seed(version(bytes, { agentId: null }))
    const retain = vi.spyOn(store, 'retain')
    const service = new IntegrationLibraryService(store)
    expect(await upload(service, bytes)).toEqual({
      ok: false,
      problem: 'service-unavailable',
    })
    expect(retain).not.toHaveBeenCalled()
    expect(await versionCount(store)).toBe(1)
  })
})

describe('concurrent uploads', () => {
  it('add one version and one created event; the other returns it', async () => {
    const store = storeWith()
    const service = new IntegrationLibraryService(store)
    const bytes = gcode('concurrent')
    // Both uploads finish the unlocked lookup before either records anything,
    // so only the serialized find-or-create can tell them apart.
    const find = store.uploads.find
    let looked = 0
    let release!: () => void
    const both = new Promise<void>((resolve) => (release = resolve))
    vi.spyOn(store.uploads, 'find').mockImplementation(async (identity) => {
      const found = await find(identity)
      if (++looked === 2) release()
      await both
      return found
    })

    const values = await Promise.all([
      uploaded(upload(service, bytes)),
      uploaded(upload(service, bytes)),
    ])
    expect(looked).toBe(2)
    expect(values.map((value) => value.deduplicated).sort()).toEqual([
      false,
      true,
    ])
    expect(values[1]!.version).toEqual(values[0]!.version)
    expect(values[1]!.item).toEqual(values[0]!.item)
    expect(await versionCount(store)).toBe(1)
    expect(service.events).toEqual([
      {
        type: 'library.version.created',
        farmId: FARM,
        itemId: values[0]!.item.id,
        versionId: values[0]!.version.id,
        storageMode: 'connector',
        sha256: sha(bytes),
      },
    ])
    expect(service.audits).toHaveLength(1)
  })
})

describe('failures keep nothing', () => {
  it('a failed byte write records no version', async () => {
    const store = storeWith('server')
    vi.spyOn(store, 'retain').mockRejectedValue(new Error('disk full'))
    const service = new IntegrationLibraryService(store)
    expect(await upload(service, gcode('failed write'))).toEqual({
      ok: false,
      problem: 'service-unavailable',
    })
    expect(await versionCount(store)).toBe(0)
    expect(service.events).toEqual([])
    expect(service.audits).toEqual([])
  })

  it('a failed rewrite under the farm serialization records no version', async () => {
    const store = storeWith('server')
    // The first write reports success but keeps nothing; writing again fails.
    vi.spyOn(store, 'retain')
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(new Error('disk full'))
    const service = new IntegrationLibraryService(store)
    expect(await upload(service, gcode('failed rewrite'))).toEqual({
      ok: false,
      problem: 'service-unavailable',
    })
    expect(await versionCount(store)).toBe(0)
    expect(service.events).toEqual([])
  })

  it('refuses over quota before writing, and again when the recheck refuses', async () => {
    const store = storeWith('server')
    const retain = vi.spyOn(store, 'retain')
    const service = new IntegrationLibraryService(store)
    const refused = {
      ok: false,
      problem: 'payload-too-large',
      reason: 'quota-exceeded',
    }
    store.quotaBytes = 8
    expect(await upload(service, gcode('over quota'))).toEqual(refused)
    expect(retain).not.toHaveBeenCalled()

    store.quotaBytes = 1 << 20
    vi.spyOn(store, 'fits').mockResolvedValueOnce(true).mockResolvedValue(false)
    expect(await upload(service, gcode('recheck'))).toEqual(refused)
    expect(await versionCount(store)).toBe(0)
    expect(service.events).toEqual([])
  })

  it('answers library-busy unchanged', async () => {
    const store = storeWith()
    vi.spyOn(store.uploads, 'findOrCreate').mockRejectedValue(new LibraryBusy())
    expect(
      await upload(new IntegrationLibraryService(store), gcode('busy')),
    ).toEqual({
      ok: false,
      problem: 'service-unavailable',
      reason: 'library-busy',
    })
    expect(await versionCount(store)).toBe(0)
  })
})

describe('a store without atomic uploads', () => {
  function legacy() {
    const store = storeWith('server')
    const calls = {
      getMode: vi.spyOn(store, 'getMode'),
      retain: vi.spyOn(store, 'retain'),
      list: vi.spyOn(store, 'list'),
      addVersion: vi.spyOn(store, 'addVersion'),
    }
    const without: IntegrationLibraryStore = {
      getMode: (farmId) => store.getMode(farmId),
      setMode: (farmId, mode) => store.setMode(farmId, mode),
      list: (farmId, after, limit) => store.list(farmId, after, limit),
      getItem: (itemId) => store.getItem(itemId),
      version: (id) => store.version(id),
      agentFor: (farmId) => store.agentFor(farmId),
      retain: (digest, bytes, mode) => store.retain(digest, bytes, mode),
      fits: (file) => store.fits(file),
      placeOn: () => store.placeOn(),
      addVersion: (added) => store.addVersion(added),
      insertAudit: () => store.insertAudit(),
    }
    return { service: new IntegrationLibraryService(without), calls }
  }

  it('answers service-unavailable before storing any bytes', async () => {
    const { service, calls } = legacy()
    expect(await upload(service, gcode('legacy'))).toEqual({
      ok: false,
      problem: 'service-unavailable',
    })
    for (const call of Object.values(calls)) expect(call).not.toHaveBeenCalled()
    // Scope and validation still come first.
    expect(
      await service.upload(
        { ...principal, scopes: ['library:read'] },
        { farmId: FARM, name: 'part.gcode', bytes: gcode('scope') },
        1 << 20,
      ),
    ).toEqual({ ok: false, problem: 'insufficient-scope' })
    expect(
      await service.upload(
        principal,
        { farmId: FARM, name: 'notes.txt', bytes: gcode('kind') },
        1 << 20,
      ),
    ).toEqual({ ok: false, problem: 'unsupported-media-type' })
  })

  it('answers 503 over HTTP', async () => {
    state.service = legacy().service
    const response = await httpUpload(gcode('legacy http'))
    expect(response.status).toBe(503)
  })
})

function httpUpload(bytes: Uint8Array) {
  return uploadIntegrationLibrary(
    new Request('https://farm.test/api/integrations/v1/library', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        farmId: FARM,
        name: 'part.gcode',
        contentBase64: Buffer.from(bytes).toString('base64'),
      }),
    }),
    principal,
  ) as Promise<Response>
}

describe('over HTTP', () => {
  it('reports the authoritative outcome in the unchanged body shape', async () => {
    const store = storeWith()
    state.service = new IntegrationLibraryService(store)
    const bytes = gcode('http')

    const first = await httpUpload(bytes)
    expect(first.status).toBe(201)
    const created = (await first.json()) as Record<string, unknown>
    expect(Object.keys(created).sort()).toEqual([
      'deduplicated',
      'item',
      'storageMode',
      'version',
    ])
    expect(created.deduplicated).toBe(false)

    const second = await httpUpload(bytes)
    expect(second.status).toBe(201)
    expect(await second.json()).toEqual({ ...created, deduplicated: true })
    expect(await versionCount(store)).toBe(1)
  })
})

// Memory-store contract only, not evidence of PostgreSQL transaction locking.
describe('upload storage mode ownership', () => {
  it('refuses a stale candidate without recording a version', async () => {
    const store = storeWith('server')
    const candidate = version(Buffer.from('stale connector candidate'))
    const rewrite = vi.fn(async () => {})
    await expect(
      store.uploads.findOrCreate({
        candidate,
        rewrite,
        client: { appId: principal.appId, reference: 'stale-mode' },
      }),
    ).rejects.toThrow('library storage mode changed')
    expect(await store.list(FARM, null, 100)).toHaveLength(0)
    expect(rewrite).not.toHaveBeenCalled()
  })

  it('preserves an existing version location after the mode changes', async () => {
    const store = storeWith('connector')
    const bytes = Buffer.from('immutable stored location')
    const existing = version(bytes)
    store.seed(existing)
    await store.setMode(FARM, 'server')
    const connectorRewrite = vi.fn(async (): Promise<void> => {
      throw new Error('existing Connector bytes must stay')
    })
    const outcome = await store.uploads.findOrCreate({
      candidate: version(bytes),
      rewrite: connectorRewrite,
    })
    expect(connectorRewrite).not.toHaveBeenCalled()
    expect(outcome.deduplicated).toBe(true)
    expect(outcome.item.storageMode).toBe('server')
    expect(outcome.version.id).toBe(existing.id)
    expect(outcome.version.storageLocation).toBe('connector')
    expect(outcome.version.sha256).toBe(sha(bytes))
    expect(outcome.version.sizeBytes).toBe(bytes.length)
    expect(store.bytes.has(sha(bytes))).toBe(false)
    expect(await store.version(existing.id)).toMatchObject({
      id: existing.id,
      farmId: FARM,
      sha256: sha(bytes),
      sizeBytes: bytes.length,
      storageMode: 'connector',
      agentId: AGENT,
    })
    expect(await store.list(FARM, null, 100)).toHaveLength(1)

    const serverStore = storeWith('server')
    const purgedBytes = Buffer.from('purged server location')
    const existingServer = version(purgedBytes, {
      storageLocation: 'server',
      agentId: null,
    })
    serverStore.seed(existingServer)
    await serverStore.setMode(FARM, 'connector')
    const serverRewrite = vi.fn(async (file: LibraryFile) => {
      await serverStore.retain(file.sha256, purgedBytes, file.mode)
    })
    const serverOutcome = await serverStore.uploads.findOrCreate({
      candidate: version(purgedBytes, {
        storageLocation: 'server',
        agentId: null,
      }),
      rewrite: serverRewrite,
    })
    expect(serverRewrite.mock.calls).toEqual([
      [
        {
          farmId: FARM,
          sha256: sha(purgedBytes),
          sizeBytes: purgedBytes.length,
          mode: 'server',
          agentId: null,
        },
      ],
    ])
    expect(serverOutcome.deduplicated).toBe(true)
    expect(serverOutcome.item.storageMode).toBe('connector')
    expect(serverOutcome.version.id).toBe(existingServer.id)
    expect(serverOutcome.version.storageLocation).toBe('server')
    expect(serverStore.bytes.get(sha(purgedBytes))).toEqual(purgedBytes)
    expect(await serverStore.version(existingServer.id)).toMatchObject({
      id: existingServer.id,
      farmId: FARM,
      sha256: sha(purgedBytes),
      sizeBytes: purgedBytes.length,
      storageMode: 'server',
    })
    expect(await serverStore.list(FARM, null, 100)).toHaveLength(1)
  })
})
