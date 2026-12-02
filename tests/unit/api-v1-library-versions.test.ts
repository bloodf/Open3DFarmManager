import type { Sql } from 'postgres'
import { describe, expect, it, vi } from 'vitest'

vi.mock('nuxt/server', async () =>
  (await import('../helpers/api-v1-contract/mocks.ts')).nuxtServer(),
)
vi.mock('../../apps/farm/server/utils/integration-auth-runtime.ts', async () =>
  (await import('../helpers/api-v1-contract/mocks.ts')).authRuntime(),
)
vi.mock('../../apps/farm/server/utils/integration-jobs-runtime.ts', async () =>
  (await import('../helpers/api-v1-contract/mocks.ts')).jobsRuntime(),
)
vi.mock(
  '../../apps/farm/server/services/signalling-runtime-bootstrap.ts',
  async () =>
    (await import('../helpers/api-v1-contract/mocks.ts')).signalling(),
)
vi.mock(
  '../../apps/farm/server/storage/webhook-postgres.ts',
  async (original) =>
    (await import('../helpers/api-v1-contract/mocks.ts')).webhookStorage(
      original as never,
    ),
)

import {
  IntegrationLibraryService,
  MemoryLibraryStore,
  decodeLibraryVersionCursor,
  encodeLibraryVersionCursor,
  type IntegrationLibraryStore,
  type LibraryVersionPage,
  type NewLibraryVersion,
} from '../../apps/farm/server/services/integration-library.ts'
import { PostgresIntegrationLibrary } from '../../apps/farm/server/storage/integration-library-postgres.ts'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'
import { call } from '../helpers/api-v1-contract/router.ts'
import { scenariosFor, tokenFor } from '../helpers/api-v1-contract/scenarios.ts'
import {
  validateContent,
  validateValue,
} from '../helpers/api-v1-contract/schema.ts'
import { operations } from '../helpers/api-v1-contract/spec.ts'
import { freshWorld, ids } from '../helpers/api-v1-contract/world.ts'

type World = ReturnType<typeof freshWorld>
const OP = 'GET /library/{itemId}/versions'
const SERVER_ITEM = 'aaaaaaaa-2222-4222-8222-aaaaaaaaaaa3'
const FOREIGN_ITEM = 'aaaaaaaa-2222-4222-8222-aaaaaaaaaaf1'
const path = (itemId: string, query = '') =>
  `/library/${itemId}/versions${query}`
const versionId = (n: number) =>
  `aaaaaaaa-4444-4444-8444-${n.toString(16).padStart(12, '0')}`
const cursorOf = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')
/** A stored PNG thumbnail: signature plus filler, never listed. */
const THUMBNAIL_DATA = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03,
]).toString('base64')
const VERSION_KEYS = [
  'createdAt',
  'id',
  'itemId',
  'kind',
  'originalName',
  'plateCount',
  'sha256',
  'sizeBytes',
  'storageLocation',
  'versionNumber',
]

async function asToken(
  world: World,
  scopes: ('library:read' | 'library:write')[],
  grant: { farmId?: string; printerId?: string } = {},
) {
  const app = world.addApp([{ scopes, ...grant }])
  return { app, token: await tokenFor(world, app) }
}

const list = (token: string, itemId: string = ids.itemB, query = '') =>
  call({ method: 'GET', path: path(itemId, query), token })

function pageOf(result: { status: number; text: string; json: unknown }) {
  expect(result.status, result.text).toBe(200)
  return result.json as LibraryVersionPage
}

/** Adds a version of an existing item to the in-memory store. */
function addVersion(
  world: World,
  input: {
    itemId?: string
    farmId?: string
    n: number
    versionNumber: number
    storageLocation?: NewLibraryVersion['storageLocation']
    id?: string
  },
): NewLibraryVersion {
  const storageLocation = input.storageLocation ?? 'connector'
  const version: NewLibraryVersion = {
    id: input.id ?? versionId(input.n),
    itemId: input.itemId ?? ids.itemB,
    farmId: input.farmId ?? ids.farmA,
    title: 'newer',
    originalName: `v${input.n}.gcode`,
    kind: 'gcode',
    sha256: input.n.toString(16).padStart(64, '0'),
    sizeBytes: 100 + input.n,
    plateCount: 1,
    storageLocation,
    agentId: storageLocation === 'connector' ? ids.agentA : null,
    createdAt: 1_000 + input.n,
    versionNumber: input.versionNumber,
    metadata: {
      printerModel: 'secret-printer-model',
      thumbnail: { mimeType: 'image/png', data: THUMBNAIL_DATA },
    },
  }
  world.libraryStore.seed(version)
  return version
}

describe('library item versions contract', () => {
  const op = operations().find((entry) => entry.key === OP)!
  const scenarios = scenariosFor(OP)

  it('selects only this operation', () => {
    expect(scenarios.length).toBeGreaterThan(0)
    expect(new Set(scenarios.map((entry) => entry.op))).toEqual(new Set([OP]))
  })

  it('has a scenario for exactly the documented statuses', () => {
    expect([...new Set(scenarios.map((entry) => entry.status))].sort()).toEqual(
      op.responses.map((response) => response.status),
    )
  })

  it.each(scenarios)('$status: $name', async (scenario) => {
    const world = freshWorld()
    const { result } = await scenario.run(world)
    expect(result.status, result.text).toBe(Number(scenario.status))
    const response = op.responses.find(
      (entry) => entry.status === scenario.status,
    )!
    const type = result.headers.get('content-type')?.split(';')[0] ?? ''
    expect(Object.keys(response.content)).toContain(type)
    expect(validateContent(response.content[type]!, result)).toEqual([])
    for (const { name, schema } of response.headers) {
      const value = result.headers.get(name)
      expect(value, name).not.toBeNull()
      const typed =
        schema.type === 'integer' && /^\d+$/.test(value!)
          ? Number(value)
          : value
      expect(validateValue(schema, typed), name).toEqual([])
    }
    for (const app of world.apps.values())
      expect(result.text).not.toContain(app.secret)
  })
})

describe('library item versions through the v1 HTTP route (in-memory provider)', () => {
  it('returns the exact public version view, newest first', async () => {
    const world = freshWorld()
    addVersion(world, { n: 2, versionNumber: 2 })
    addVersion(world, { n: 3, versionNumber: 3, storageLocation: 'server' })
    const { token } = await asToken(world, ['library:read'])
    const page = pageOf(await list(token))
    expect(page.nextCursor).toBeNull()
    expect(page.data.map((version) => version.versionNumber)).toEqual([3, 2, 1])
    expect(page.data[0]).toEqual({
      id: versionId(3),
      itemId: ids.itemB,
      versionNumber: 3,
      sha256: (3).toString(16).padStart(64, '0'),
      sizeBytes: 103,
      storageLocation: 'server',
      originalName: 'v3.gcode',
      kind: 'gcode',
      plateCount: 1,
      createdAt: 1_003,
    })
    for (const version of page.data)
      expect(Object.keys(version).sort()).toEqual(VERSION_KEYS)
    const text = JSON.stringify(page)
    for (const secret of [
      THUMBNAIL_DATA,
      'secret-printer-model',
      'thumbnail',
      'metadata',
      'agentId',
      ids.agentA,
      'libraryJobFileUrl',
      'https://',
    ])
      expect(text).not.toContain(secret)
  })

  it('pages with a stable keyset across ties, inserts, deletes and title edits', async () => {
    const world = freshWorld()
    // Two versions share versionNumber 3: ties are ordered by id, descending.
    addVersion(world, { n: 2, versionNumber: 2 })
    addVersion(world, { n: 3, versionNumber: 3 })
    addVersion(world, { n: 4, versionNumber: 3 })
    addVersion(world, { n: 5, versionNumber: 4 })
    const { token } = await asToken(world, ['library:read', 'library:write'])

    const first = pageOf(await list(token, ids.itemB, '?limit=2'))
    expect(first.data.map((version) => version.id)).toEqual([
      versionId(5),
      versionId(4),
    ])
    expect(first.nextCursor).not.toBeNull()

    // Changes between pages: a newer version, a deletion and a title edit.
    addVersion(world, { n: 6, versionNumber: 5 })
    world.libraryStore.softDeleteVersion(versionId(2), 5_000)
    const renamed = await call({
      method: 'PATCH',
      path: `/library/${ids.itemB}/metadata`,
      token,
      body: { expectedMetadataRevision: 0, title: 'Renamed' },
    })
    expect(renamed.status, renamed.text).toBe(200)

    const second = pageOf(
      await list(token, ids.itemB, `?limit=2&cursor=${first.nextCursor}`),
    )
    expect(second.data.map((version) => version.id)).toEqual([
      versionId(3),
      ids.versionB,
    ])
    expect(second.nextCursor).toBeNull()
    // A cursor at the oldest version answers an empty last page.
    const past = encodeLibraryVersionCursor(ids.itemB, {
      versionNumber: 1,
      id: ids.versionB,
    })
    expect(pageOf(await list(token, ids.itemB, `?cursor=${past}`))).toEqual({
      data: [],
      nextCursor: null,
    })

    const seen = [...first.data, ...second.data].map((version) => version.id)
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen).not.toContain(versionId(6))
    expect(seen).not.toContain(versionId(2))

    // A fresh listing sees the new version and still skips the deleted one.
    const fresh = pageOf(await list(token))
    expect(fresh.data.map((version) => version.id)).toEqual([
      versionId(6),
      versionId(5),
      versionId(4),
      versionId(3),
      ids.versionB,
    ])
  })

  it('defaults to 50 per page and accepts 100 at most', async () => {
    const world = freshWorld()
    for (let n = 2; n <= 120; n += 1) addVersion(world, { n, versionNumber: n })
    const { token } = await asToken(world, ['library:read'])
    const byDefault = pageOf(await list(token))
    expect(byDefault.data).toHaveLength(50)
    expect(byDefault.data[0]?.versionNumber).toBe(120)
    expect(byDefault.nextCursor).not.toBeNull()
    const widest = pageOf(await list(token, ids.itemB, '?limit=100'))
    expect(widest.data).toHaveLength(100)
    const rest = pageOf(
      await list(token, ids.itemB, `?limit=100&cursor=${widest.nextCursor}`),
    )
    expect(rest.data.map((version) => version.versionNumber)).toEqual(
      Array.from({ length: 20 }, (_, index) => 20 - index),
    )
    expect(rest.nextCursor).toBeNull()
  })

  it('needs library:read; write alone answers 403', async () => {
    const world = freshWorld()
    const writer = await asToken(world, ['library:write'])
    const refused = await list(writer.token)
    expect(refused.status).toBe(403)
    expect(refused.json).toMatchObject({ code: 'insufficient-scope' })
  })

  it('conceals other farms, unknown items and printer-only grants before reading versions', async () => {
    const world = freshWorld()
    addVersion(world, {
      n: 9,
      versionNumber: 1,
      itemId: FOREIGN_ITEM,
      farmId: ids.farmB,
    })
    const versions = vi.spyOn(world.libraryStore, 'versions')
    const farmWide = await asToken(world, ['library:read'])
    const otherFarm = await asToken(world, ['library:read'], {
      farmId: ids.farmB,
    })
    const printerOnly = await asToken(world, ['library:read'], {
      printerId: ids.printerA1,
    })
    const responses = [
      await list(farmWide.token, FOREIGN_ITEM),
      await list(farmWide.token, ids.unknown),
      await list(otherFarm.token),
      await list(printerOnly.token),
    ]
    for (const response of responses) {
      expect(response.status, response.text).toBe(404)
      expect(response.json).toMatchObject({ code: 'not-found' })
      expect(response.text).not.toContain(versionId(9))
    }
    expect(versions).not.toHaveBeenCalled()
  })

  it('lists live versions in both storage modes without file access, after the bytes are gone', async () => {
    const world = freshWorld()
    world.libraryStore.modes.set(ids.farmA, 'server')
    addVersion(world, {
      n: 7,
      versionNumber: 2,
      itemId: SERVER_ITEM,
      storageLocation: 'server',
    })
    addVersion(world, { n: 8, versionNumber: 2, storageLocation: 'connector' })
    // Retention purged every file: no bytes remain anywhere.
    world.libraryStore.bytes.clear()
    const store = world.libraryStore
    const fileAccess = [
      vi.spyOn(store, 'version'),
      vi.spyOn(store, 'placeOn'),
      vi.spyOn(store, 'retain'),
      vi.spyOn(store, 'fits'),
      vi.spyOn(store, 'addVersion'),
      vi.spyOn(store, 'thumbnail'),
    ]
    const { token } = await asToken(world, ['library:read'])
    const server = pageOf(await list(token, SERVER_ITEM))
    const connector = pageOf(await list(token, ids.itemB))
    expect(server.data.map((version) => version.storageLocation)).toEqual([
      'server',
      'server',
    ])
    expect(connector.data.map((version) => version.storageLocation)).toEqual([
      'connector',
      'connector',
    ])
    for (const spy of fileAccess) expect(spy).not.toHaveBeenCalled()
    expect(store.bytes.size).toBe(0)
  })

  it('refuses unknown or repeated query parameters and bad limits with 400', async () => {
    const world = freshWorld()
    const { token } = await asToken(world, ['library:read'])
    for (const query of [
      '?includeDeleted=true',
      '?farmId=' + ids.farmA,
      '?limit=1&limit=1',
      '?cursor=a&cursor=a',
      '?limit=0',
      '?limit=101',
      '?limit=01',
      '?limit=-1',
      '?limit=1.5',
      '?limit=',
      '?cursor=',
      '?cursor=' + 'A'.repeat(513),
      '?cursor=a%2Bb',
    ]) {
      const response = await list(token, ids.itemB, query)
      expect(response.status, query).toBe(400)
      expect(response.json).toMatchObject({ code: 'invalid-request' })
    }
    const badId = await list(token, 'not-a-uuid')
    expect(badId.status).toBe(400)
  })

  it('refuses malformed, non-canonical or cross-item cursors with 400, never 401', async () => {
    const world = freshWorld()
    const { token } = await asToken(world, ['library:read'])
    const valid = cursorOf([ids.itemB, 1, ids.versionB])
    const json = JSON.stringify([ids.itemB, 1, ids.versionB])
    for (const cursor of [
      cursorOf([ids.itemA, 1, ids.versionA]),
      cursorOf([ids.itemB.toUpperCase(), 1, ids.versionB]),
      cursorOf([ids.itemB, 1, ids.versionB.toUpperCase()]),
      cursorOf([ids.itemB, 0, ids.versionB]),
      cursorOf([ids.itemB, -1, ids.versionB]),
      cursorOf([ids.itemB, 1.5, ids.versionB]),
      cursorOf([ids.itemB, 2 ** 53, ids.versionB]),
      cursorOf([ids.itemB, '1', ids.versionB]),
      cursorOf([ids.itemB, 1, 'not-a-uuid']),
      cursorOf([ids.itemB, 1]),
      cursorOf([ids.itemB, 1, ids.versionB, 'extra']),
      cursorOf({ itemId: ids.itemB, versionNumber: 1, id: ids.versionB }),
      cursorOf([1_000, ids.versionB]),
      Buffer.from(json.replace(',', ', ')).toString('base64url'),
      Buffer.from(` ${json}`).toString('base64url'),
      `${valid}A`,
      Buffer.from([0xff, 0xfe]).toString('base64url'),
      'bm90LWpzb24',
    ]) {
      const response = await list(token, ids.itemB, `?cursor=${cursor}`)
      expect(response.status, cursor).toBe(400)
      expect(response.json).toMatchObject({ code: 'invalid-request' })
    }
    expect((await list(token, ids.itemB, `?cursor=${valid}`)).status).toBe(200)
  })

  // Source-level bound only: version_number is a PostgreSQL integer and the
  // version SQL casts the cursor ::int. No real PostgreSQL is exercised here.
  it('refuses cursor version numbers beyond the stored integer range with 400 before reading versions', async () => {
    const world = freshWorld()
    const { token } = await asToken(world, ['library:read'])
    const versions = vi.spyOn(world.libraryStore, 'versions')
    for (const versionNumber of [2_147_483_648, Number.MAX_SAFE_INTEGER]) {
      const cursor = cursorOf([ids.itemB, versionNumber, ids.versionB])
      const response = await list(token, ids.itemB, `?cursor=${cursor}`)
      expect(response.status, String(versionNumber)).toBe(400)
      expect(response.json).toMatchObject({ code: 'invalid-request' })
    }
    expect(versions).not.toHaveBeenCalled()

    const largest = cursorOf([ids.itemB, 2_147_483_647, ids.versionB])
    const accepted = await list(token, ids.itemB, `?cursor=${largest}`)
    expect(accepted.status).toBe(200)
    expect(versions).toHaveBeenCalledTimes(1)
    expect(versions).toHaveBeenCalledWith(
      expect.objectContaining({
        after: { versionNumber: 2_147_483_647, id: ids.versionB },
      }),
    )
  })

  it('leaves item reads, metadata and the item list unchanged', async () => {
    const world = freshWorld()
    addVersion(world, { n: 2, versionNumber: 2 })
    const { token } = await asToken(world, ['library:read'])
    const before = await call({
      method: 'GET',
      path: `/library/${ids.itemB}/metadata`,
      token,
    })
    pageOf(await list(token))
    const after = await call({
      method: 'GET',
      path: `/library/${ids.itemB}/metadata`,
      token,
    })
    expect(after.json).toEqual(before.json)
    const thumbnail = await call({
      method: 'GET',
      path: `/library/versions/${versionId(2)}/thumbnail`,
      token,
    })
    expect(thumbnail.status).toBe(200)
    expect(thumbnail.headers.get('content-type')).toBe('image/png')
    const item = await call({
      method: 'GET',
      path: `/library/${ids.itemB}`,
      token,
    })
    expect(item.status).toBe(200)
    expect(item.json).toMatchObject({ id: ids.itemB, farmId: ids.farmA })
  })
})

describe('library item versions service', () => {
  const appId = 'aaaaaaaa-9999-4999-8999-aaaaaaaaaaaa'
  const principal = (
    scopes: ('library:read' | 'library:write')[],
  ): IntegrationPrincipal => ({
    appId,
    scopes,
    grants: [
      {
        id: 'aaaaaaaa-8888-4888-8888-aaaaaaaaaaaa',
        appId,
        farmId: ids.farmA,
        printerAssignmentId: null,
        scopes,
        requiresApproval: false,
        createdAt: 1,
        disabledAt: null,
        disabledReason: null,
      },
    ],
  })

  function seeded() {
    const store = new MemoryLibraryStore()
    store.seed({
      id: ids.versionB,
      itemId: ids.itemB,
      farmId: ids.farmA,
      title: 'item',
      originalName: 'item.gcode',
      kind: 'gcode',
      sha256: 'ab'.repeat(32),
      sizeBytes: 64,
      plateCount: 1,
      storageLocation: 'connector',
      agentId: ids.agentA,
      createdAt: 1,
      versionNumber: 1,
    })
    return store
  }

  it('answers service-unavailable for a store without version listing', async () => {
    const store = seeded()
    const legacy: IntegrationLibraryStore = {
      getMode: (farmId) => store.getMode(farmId),
      setMode: (farmId, mode) => store.setMode(farmId, mode),
      list: (farmId, after, limit) => store.list(farmId, after, limit),
      getItem: (itemId) => store.getItem(itemId),
      version: (id) => store.version(id),
      agentFor: (farmId) => store.agentFor(farmId),
      retain: (sha256, bytes, mode) => store.retain(sha256, bytes, mode),
      fits: (file) => store.fits(file),
      placeOn: () => store.placeOn(),
      addVersion: (version) => store.addVersion(version),
      insertAudit: () => store.insertAudit(),
    }
    const service = new IntegrationLibraryService(legacy)
    await expect(
      service.versions(principal(['library:read']), ids.itemB, null, 50),
    ).resolves.toEqual({ ok: false, problem: 'service-unavailable' })
    // Scope and validation still come first.
    await expect(
      service.versions(principal(['library:write']), ids.itemB, null, 50),
    ).resolves.toEqual({ ok: false, problem: 'insufficient-scope' })
    await expect(
      service.versions(principal(['library:read']), 'nope', null, 50),
    ).resolves.toEqual({ ok: false, problem: 'invalid-request' })
  })

  it('refuses bad limits and cursors before any store access', async () => {
    const store = seeded()
    const getItem = vi.spyOn(store, 'getItem')
    const versions = vi.spyOn(store, 'versions')
    const service = new IntegrationLibraryService(store)
    for (const [cursor, limit] of [
      [null, 0],
      [null, 101],
      [null, 1.5],
      [null, Number.NaN],
      ['!!', 10],
      [cursorOf([ids.itemA, 1, ids.versionA]), 10],
      [cursorOf([ids.itemB, 2_147_483_648, ids.versionB]), 10],
      [cursorOf([ids.itemB, Number.MAX_SAFE_INTEGER, ids.versionB]), 10],
    ] as const)
      await expect(
        service.versions(principal(['library:read']), ids.itemB, cursor, limit),
      ).resolves.toEqual({ ok: false, problem: 'invalid-request' })
    expect(getItem).not.toHaveBeenCalled()
    expect(versions).not.toHaveBeenCalled()
  })

  it('asks the store for limit + 1 rows of the authorized farm only', async () => {
    const store = seeded()
    const versions = vi.spyOn(store, 'versions')
    const service = new IntegrationLibraryService(store)
    const cursor = encodeLibraryVersionCursor(ids.itemB, {
      versionNumber: 9,
      id: ids.versionA,
    })
    const result = await service.versions(
      principal(['library:read']),
      ids.itemB,
      cursor,
      10,
    )
    expect(result).toEqual({
      ok: true,
      value: {
        data: [expect.objectContaining({ id: ids.versionB })],
        nextCursor: null,
      },
    })
    expect(versions).toHaveBeenCalledWith({
      farmId: ids.farmA,
      itemId: ids.itemB,
      after: { versionNumber: 9, id: ids.versionA },
      limit: 11,
    })
  })

  it('answers service-unavailable when the store fails', async () => {
    const store = seeded()
    vi.spyOn(store, 'versions').mockRejectedValue(new Error('pool down'))
    const service = new IntegrationLibraryService(store)
    await expect(
      service.versions(principal(['library:read']), ids.itemB, null, 50),
    ).resolves.toEqual({ ok: false, problem: 'service-unavailable' })
  })

  it('round-trips the cursor and binds it to its item', () => {
    const after = { versionNumber: 3, id: ids.versionB }
    const cursor = encodeLibraryVersionCursor(ids.itemB, after)
    expect(decodeLibraryVersionCursor(cursor, ids.itemB)).toEqual(after)
    expect(decodeLibraryVersionCursor(cursor, ids.itemA)).toBeNull()
    expect(decodeLibraryVersionCursor(null, ids.itemB)).toBeUndefined()
    const largest = { versionNumber: 2_147_483_647, id: ids.versionB }
    expect(
      decodeLibraryVersionCursor(
        encodeLibraryVersionCursor(ids.itemB, largest),
        ids.itemB,
      ),
    ).toEqual(largest)
  })
})

/**
 * Production integration store SQL proof with a narrowly mocked tagged
 * template. No PostgreSQL server, index, privilege or row is exercised here;
 * the stub only records the statement and returns canned rows.
 */
describe('PostgresIntegrationLibrary.versions (mocked SQL)', () => {
  function stub(rows: unknown[]) {
    const queries: { query: string; values: unknown[] }[] = []
    const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join('?')
      queries.push({ query, values })
      return Promise.resolve(
        query.includes('FROM farm.library_versions') ? rows : [],
      )
    }
    return { sql: sql as unknown as Sql, queries }
  }

  const row = {
    id: ids.versionB,
    itemId: ids.itemB,
    versionNumber: 2,
    sha256: 'ab'.repeat(32),
    sizeBytes: 64,
    storageLocation: 'connector',
    originalName: 'part.ctb',
    kind: '3mf',
    resinProfile: 'elegoo:saturn-4-ultra',
    plateCount: 1,
    createdAt: 10,
  }

  it('selects one bounded keyset page of live versions of an unarchived item', async () => {
    const { sql, queries } = stub([row])
    const rows = await new PostgresIntegrationLibrary(sql).versions({
      farmId: ids.farmA,
      itemId: ids.itemB,
      after: { versionNumber: 3, id: ids.versionA },
      limit: 51,
    })
    const statement = queries.find((entry) =>
      entry.query.includes('FROM farm.library_versions'),
    )!
    const text = statement.query.replace(/\s+/g, ' ')
    expect(text).toContain('v.farm_id = ?::uuid AND v.item_id = ?::uuid')
    expect(text).toContain('v.deleted_at IS NULL AND i.archived = false')
    expect(text).toContain(
      'JOIN farm.library_items i ON i.id = v.item_id AND i.farm_id = v.farm_id',
    )
    expect(text).toContain('v.version_number < ?::int')
    expect(text).toContain('v.id < ?::uuid')
    expect(text).toContain('ORDER BY v.version_number DESC, v.id DESC LIMIT ?')
    // Metadata only: no blob, thumbnail, agent or byte columns.
    expect(text).not.toContain('library_blobs')
    expect(text).not.toContain('thumbnail')
    expect(text).not.toContain('agent_id')
    expect(text).not.toContain('purged_at')
    expect(statement.values).toContain(ids.farmA)
    expect(statement.values).toContain(ids.itemB)
    expect(statement.values).toContain(3)
    expect(statement.values).toContain(ids.versionA)
    expect(statement.values.at(-1)).toBe(51)
    expect(rows).toEqual([
      {
        id: ids.versionB,
        itemId: ids.itemB,
        versionNumber: 2,
        sha256: 'ab'.repeat(32),
        sizeBytes: 64,
        storageLocation: 'connector',
        originalName: 'part.ctb',
        kind: 'resin',
        resinProfile: 'elegoo:saturn-4-ultra',
        plateCount: 1,
        createdAt: 10,
      },
    ])
  })

  it('passes null keyset bounds for the first page', async () => {
    const { sql, queries } = stub([
      { ...row, resinProfile: null, kind: 'gcode' },
    ])
    const rows = await new PostgresIntegrationLibrary(sql).versions({
      farmId: ids.farmA,
      itemId: ids.itemB,
      after: null,
      limit: 2,
    })
    const statement = queries.find((entry) =>
      entry.query.includes('FROM farm.library_versions'),
    )!
    expect(statement.values.filter((value) => value === null)).toHaveLength(4)
    expect(rows[0]).not.toHaveProperty('resinProfile')
    expect(rows[0]?.kind).toBe('gcode')
  })
})
