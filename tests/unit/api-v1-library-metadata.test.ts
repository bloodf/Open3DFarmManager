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
  type IntegrationLibraryStore,
} from '../../apps/farm/server/services/integration-library.ts'
import { PostgresIntegrationLibrary } from '../../apps/farm/server/storage/integration-library-postgres.ts'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'
import {
  itemMetadataPatchSchema,
  normalizeItemMetadataPatch,
  type NormalizedItemMetadataPatch,
} from '../../apps/farm/server/utils/library/item-metadata.ts'
import { call } from '../helpers/api-v1-contract/router.ts'
import { scenariosFor, tokenFor } from '../helpers/api-v1-contract/scenarios.ts'
import {
  validateContent,
  validateValue,
} from '../helpers/api-v1-contract/schema.ts'
import { operations } from '../helpers/api-v1-contract/spec.ts'
import { freshWorld, ids } from '../helpers/api-v1-contract/world.ts'

type World = ReturnType<typeof freshWorld>
const SERVER_ITEM = 'aaaaaaaa-2222-4222-8222-aaaaaaaaaaa3'
const path = (itemId: string) => `/library/${itemId}/metadata`

async function asToken(
  world: World,
  scopes: ('library:read' | 'library:write')[],
  grant: { farmId?: string; printerId?: string } = {},
) {
  const app = world.addApp([{ scopes, ...grant }])
  return { app, token: await tokenFor(world, app) }
}

const read = (token: string, itemId: string = ids.itemB) =>
  call({ method: 'GET', path: path(itemId), token })
const patch = (
  token: string,
  body: Record<string, unknown>,
  itemId: string = ids.itemB,
) => call({ method: 'PATCH', path: path(itemId), token, body })

describe('library item metadata contract', () => {
  for (const key of [
    'GET /library/{itemId}/metadata',
    'PATCH /library/{itemId}/metadata',
  ]) {
    describe(key, () => {
      const op = operations().find((entry) => entry.key === key)!
      const scenarios = scenariosFor(key)

      it('has a scenario for exactly the documented statuses', () => {
        expect(
          [...new Set(scenarios.map((entry) => entry.status))].sort(),
        ).toEqual(op.responses.map((response) => response.status))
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
  }
})

describe('library item metadata through the v1 HTTP routes (in-memory provider)', () => {
  it('reads the exact public representation without caching', async () => {
    const world = freshWorld()
    const { token } = await asToken(world, ['library:read'])
    const result = await read(token)
    expect(result.status).toBe(200)
    expect(result.headers.get('cache-control')).toBe('no-store')
    expect(result.json).toEqual({
      id: ids.itemB,
      farmId: ids.farmA,
      title: 'newer',
      tags: [],
      notes: '',
      metadataRevision: 0,
    })
  })

  it('needs library:read to read and library:write to change', async () => {
    const world = freshWorld()
    const reader = await asToken(world, ['library:read'])
    const writer = await asToken(world, ['library:write'])
    const refusedChange = await patch(reader.token, {
      expectedMetadataRevision: 0,
      title: 'x',
    })
    const refusedRead = await read(writer.token)
    expect(refusedChange.status).toBe(403)
    expect(refusedChange.json).toMatchObject({ code: 'insufficient-scope' })
    expect(refusedRead.status).toBe(403)
    await expect(
      world.libraryStore.itemMetadata.read({
        farmId: ids.farmA,
        itemId: ids.itemB,
      }),
    ).resolves.toMatchObject({ title: 'newer', metadataRevision: 0 })
  })

  it('conceals other farms, unknown items and printer-only grants alike', async () => {
    const world = freshWorld()
    world.libraryStore.seed({
      id: 'aaaaaaaa-3333-4333-8333-aaaaaaaaaae2',
      itemId: 'aaaaaaaa-2222-4222-8222-aaaaaaaaaae2',
      farmId: ids.farmB,
      title: 'secret-title',
      originalName: 'secret.gcode',
      kind: 'gcode',
      sha256: 'ab'.repeat(32),
      sizeBytes: 64,
      plateCount: 1,
      storageLocation: 'connector',
      agentId: ids.agentB,
      createdAt: 1,
      versionNumber: 1,
    })
    const farmWide = await asToken(world, ['library:read', 'library:write'])
    const printerOnly = await asToken(
      world,
      ['library:read', 'library:write'],
      { printerId: ids.printerA1 },
    )
    const responses = [
      await read(farmWide.token, 'aaaaaaaa-2222-4222-8222-aaaaaaaaaae2'),
      await patch(
        farmWide.token,
        { expectedMetadataRevision: 0, title: 'stolen' },
        'aaaaaaaa-2222-4222-8222-aaaaaaaaaae2',
      ),
      await read(farmWide.token, ids.unknown),
      await read(printerOnly.token),
      await patch(printerOnly.token, {
        expectedMetadataRevision: 0,
        title: 'x',
      }),
    ]
    for (const response of responses) {
      expect(response.status).toBe(404)
      expect(response.json).toMatchObject({ code: 'not-found' })
      expect(response.text).not.toContain('secret-title')
    }
    expect(world.libraryStore.metadataAudits).toEqual([])
    expect(world.library.audits).toEqual([])
  })

  it('applies the item editor normalization and increments the revision', async () => {
    const world = freshWorld()
    const { token } = await asToken(world, ['library:read', 'library:write'])
    const changed = await patch(token, {
      expectedMetadataRevision: 0,
      title: '  Bracket  ',
      tags: [' PLA ', 'PLA', '', 'pla', '  '],
      notes: '  Brim on  ',
    })
    expect(changed.status, changed.text).toBe(200)
    expect(changed.headers.get('cache-control')).toBe('no-store')
    expect(changed.json).toEqual({
      id: ids.itemB,
      farmId: ids.farmA,
      title: 'Bracket',
      tags: ['PLA', 'pla'],
      notes: '  Brim on  ',
      metadataRevision: 1,
    })
    const kept = await patch(token, {
      expectedMetadataRevision: 1,
      notes: '',
    })
    expect(kept.json).toMatchObject({
      title: 'Bracket',
      tags: ['PLA', 'pla'],
      notes: '',
      metadataRevision: 2,
    })
    expect((await read(token)).json).toEqual(kept.json)
  })

  it('accepts the exact limits and refuses one past each', async () => {
    const world = freshWorld()
    const { token } = await asToken(world, ['library:write'])
    const atLimit = await patch(token, {
      expectedMetadataRevision: 0,
      title: 't'.repeat(200),
      tags: Array.from({ length: 32 }, (_, index) =>
        `${index}`.padEnd(64, 'x'),
      ),
      notes: 'n'.repeat(2000),
    })
    expect(atLimit.status, atLimit.text).toBe(200)
    for (const change of [
      { title: 't'.repeat(201) },
      { title: '   ' },
      { title: 'a\u0007b' },
      { tags: ['x'.repeat(65)] },
      { tags: ['a\u0000'] },
      { notes: 'n'.repeat(2001) },
      { notes: 'a\u0000b' },
      { tags: 'PLA' },
      {},
    ]) {
      const response = await patch(token, {
        expectedMetadataRevision: 1,
        ...change,
      })
      expect(response.status, JSON.stringify(change)).toBe(400)
      expect(response.json).toMatchObject({ code: 'invalid-request' })
    }
    for (const expectedMetadataRevision of [-1, 1.5, 2 ** 53, '1'])
      expect(
        (await patch(token, { expectedMetadataRevision, title: 'x' })).status,
      ).toBe(400)
    expect(world.libraryStore.metadataAudits).toHaveLength(1)
  })

  it('refuses NUL in notes without writing and keeps other notes as sent', async () => {
    const world = freshWorld()
    const { token } = await asToken(world, ['library:read', 'library:write'])
    const refused = await patch(token, {
      expectedMetadataRevision: 0,
      notes: 'linha 1\n\u0000',
    })
    expect(refused.status, refused.text).toBe(400)
    expect(refused.json).toMatchObject({ code: 'invalid-request' })
    expect(world.libraryStore.metadataAudits).toEqual([])
    expect((await read(token)).json).toMatchObject({
      notes: '',
      metadataRevision: 0,
    })
    const kept = '  linha 1\r\n\tcoluna\u0007\u001f\u007f  '
    const changed = await patch(token, {
      expectedMetadataRevision: 0,
      notes: kept,
    })
    expect(changed.status, changed.text).toBe(200)
    expect(changed.json).toMatchObject({ notes: kept, metadataRevision: 1 })
    expect((await read(token)).json).toMatchObject({ notes: kept })
  })

  it('refuses a stale revision with 409 and changes nothing', async () => {
    const world = freshWorld()
    const { token } = await asToken(world, ['library:read', 'library:write'])
    expect(
      (await patch(token, { expectedMetadataRevision: 0, title: 'First' }))
        .status,
    ).toBe(200)
    const stale = await patch(token, {
      expectedMetadataRevision: 0,
      title: 'Second',
    })
    expect(stale.status).toBe(409)
    expect(stale.json).toMatchObject({ code: 'metadata-revision-stale' })
    expect(stale.headers.get('retry-after')).toBeNull()
    expect((await read(token)).json).toMatchObject({
      title: 'First',
      metadataRevision: 1,
    })
    expect(world.libraryStore.metadataAudits).toHaveLength(1)
  })

  it('changes metadata only, in both storage modes, without file access', async () => {
    const world = freshWorld()
    const { token } = await asToken(world, ['library:read', 'library:write'])
    const before = await Promise.all(
      [ids.itemB, SERVER_ITEM].map((itemId) =>
        world.libraryStore.getItem(itemId),
      ),
    )
    const bytes = new Map(world.libraryStore.bytes)
    const store = world.libraryStore
    const fileAccess = [
      vi.spyOn(store, 'retain'),
      vi.spyOn(store, 'placeOn'),
      vi.spyOn(store, 'version'),
      vi.spyOn(store, 'fits'),
      vi.spyOn(store, 'addVersion'),
      vi.spyOn(store, 'thumbnail'),
    ]
    for (const itemId of [ids.itemB, SERVER_ITEM])
      expect(
        (
          await patch(
            token,
            { expectedMetadataRevision: 0, title: 'Renamed', tags: ['ABS'] },
            itemId,
          )
        ).status,
      ).toBe(200)
    for (const spy of fileAccess) expect(spy).not.toHaveBeenCalled()
    expect(world.libraryStore.bytes).toEqual(bytes)
    const after = await Promise.all(
      [ids.itemB, SERVER_ITEM].map((itemId) =>
        world.libraryStore.getItem(itemId),
      ),
    )
    expect(after.map((item) => item?.latest)).toEqual(
      before.map((item) => item?.latest),
    )
    expect(after.map((item) => item?.latest.storageLocation)).toEqual([
      'connector',
      'server',
    ])
    expect(after.map((item) => item?.title)).toEqual(['Renamed', 'Renamed'])
  })

  it('records the app audit with revisions and field names only', async () => {
    const world = freshWorld()
    const { app, token } = await asToken(world, ['library:write'])
    await patch(token, {
      expectedMetadataRevision: 0,
      tags: ['PLA'],
      notes: 'private-note-text',
    })
    const expected = {
      farmId: ids.farmA,
      appId: app.appId,
      action: 'library.changed',
      resourceType: 'library',
      resourceId: ids.itemB,
      outcome: 'succeeded',
      details: {
        status: 'item.metadata',
        priorRevision: 0,
        newRevision: 1,
        fields: 'tags,notes',
      },
    }
    expect(world.libraryStore.metadataAudits).toEqual([expected])
    expect(world.library.audits).toEqual([expected])
    expect(JSON.stringify(world.library.audits)).not.toContain(
      'private-note-text',
    )
    expect(JSON.stringify(world.library.audits)).not.toContain(app.secret)
  })

  it('keeps nothing when the audit entry cannot be stored', async () => {
    const world = freshWorld()
    const { token } = await asToken(world, ['library:read', 'library:write'])
    world.libraryStore.failMetadataAudit = true
    const refused = await patch(token, {
      expectedMetadataRevision: 0,
      title: 'Unaudited',
    })
    expect(refused.status).toBe(503)
    expect(refused.json).toMatchObject({ code: 'service-unavailable' })
    world.libraryStore.failMetadataAudit = false
    expect((await read(token)).json).toMatchObject({
      title: 'newer',
      metadataRevision: 0,
    })
    expect(world.libraryStore.metadataAudits).toEqual([])
    expect(world.library.audits).toEqual([])
  })
})

describe('library item metadata service', () => {
  const farmId = ids.farmA
  const itemId = ids.itemB
  const principal = (
    scopes: ('library:read' | 'library:write')[],
  ): IntegrationPrincipal =>
    ({
      appId: 'aaaaaaaa-9999-4999-8999-aaaaaaaaaaaa',
      scopes,
      grants: [{ farmId, printerAssignmentId: null, scopes }],
    }) as unknown as IntegrationPrincipal
  function seeded() {
    const store = new MemoryLibraryStore()
    store.seed({
      id: ids.versionB,
      itemId,
      farmId,
      title: 'part',
      originalName: 'part.gcode',
      kind: 'gcode',
      sha256: 'cd'.repeat(32),
      sizeBytes: 64,
      plateCount: 1,
      storageLocation: 'connector',
      agentId: ids.agentA,
      createdAt: 1,
      versionNumber: 1,
    })
    return store
  }

  it('refuses a revision that would pass the safe-integer limit', async () => {
    const store = seeded()
    store.metadata.set(itemId, {
      tags: [],
      notes: '',
      metadataRevision: Number.MAX_SAFE_INTEGER,
    })
    const result = await new IntegrationLibraryService(
      store,
    ).updateItemMetadata(principal(['library:write']), itemId, {
      expectedMetadataRevision: Number.MAX_SAFE_INTEGER,
      title: 'x',
    })
    expect(result).toEqual({ ok: false, problem: 'service-unavailable' })
    expect(store.metadata.get(itemId)?.metadataRevision).toBe(
      Number.MAX_SAFE_INTEGER,
    )
    expect(store.metadataAudits).toEqual([])
  })

  it('answers service-unavailable for a store without item metadata', async () => {
    // A store that predates item metadata; no other member is reached.
    const service = new IntegrationLibraryService({} as IntegrationLibraryStore)
    expect(
      await service.itemMetadata(principal(['library:read']), itemId),
    ).toEqual({ ok: false, problem: 'service-unavailable' })
    expect(
      await service.updateItemMetadata(principal(['library:write']), itemId, {
        expectedMetadataRevision: 0,
        title: 'x',
      }),
    ).toEqual({ ok: false, problem: 'service-unavailable' })
  })

  it('refuses unnormalizable input before any store access', async () => {
    const store = seeded()
    const farmOf = vi.spyOn(store.itemMetadata, 'farmOf')
    const service = new IntegrationLibraryService(store)
    for (const change of [
      { expectedMetadataRevision: 0 },
      { expectedMetadataRevision: Number.MAX_SAFE_INTEGER + 1, title: 'x' },
      { expectedMetadataRevision: 0, tags: ['a\u0000'] },
      { expectedMetadataRevision: 0, notes: '\u0000' },
    ])
      expect(
        await service.updateItemMetadata(
          principal(['library:write']),
          itemId,
          change,
        ),
      ).toEqual({ ok: false, problem: 'invalid-request' })
    expect(farmOf).not.toHaveBeenCalled()
  })

  it('shares one normalization between the body schema and the store check', () => {
    const body = {
      expectedMetadataRevision: 3,
      title: '  Part  ',
      tags: [' a ', 'a', '', 'A'],
    }
    const parsed = itemMetadataPatchSchema.parse(body)
    expect(parsed).toEqual({
      expectedMetadataRevision: 3,
      title: 'Part',
      tags: ['a', 'A'],
    })
    expect(normalizeItemMetadataPatch(body)).toEqual({
      ...parsed,
      fields: ['title', 'tags'],
    })
    const { expectedMetadataRevision, title, tags, notes } = parsed
    const validated = {
      expectedMetadataRevision,
      ...(title === undefined ? {} : { title }),
      ...(tags === undefined ? {} : { tags }),
      ...(notes === undefined ? {} : { notes }),
    }
    expect(normalizeItemMetadataPatch(validated)).toEqual(
      normalizeItemMetadataPatch(body),
    )
    for (const notes of ['a\u0000', '\u0000'])
      expect(
        itemMetadataPatchSchema.safeParse({ expectedMetadataRevision: 0, notes })
          .success,
      ).toBe(false)
    for (const notes of ['', '\n\tx\u0007\u001b\r\n  '])
      expect(
        normalizeItemMetadataPatch({ expectedMetadataRevision: 0, notes }),
      ).toEqual({ expectedMetadataRevision: 0, fields: ['notes'], notes })
    expect(
      normalizeItemMetadataPatch({ expectedMetadataRevision: 0, notes: 'a\u0000' }),
    ).toBeNull()
  })
})

/**
 * Production integration store SQL/callback proof with a narrowly mocked
 * transaction object. No PostgreSQL server, row lock, privilege or rollback is
 * exercised here; the stub only records statements and settles the callback.
 */
describe('PostgresIntegrationLibrary item metadata transaction (mocked SQL)', () => {
  const farmId = ids.farmA
  const itemId = ids.itemB
  const appId = 'aaaaaaaa-9999-4999-8999-aaaaaaaaaaaa'
  const row = {
    id: itemId,
    title: 'Original',
    tags: ['PLA'],
    archived: false,
    createdAt: 900,
    notes: 'Snapshot',
    metadataRevision: 4,
  }
  const patch: NormalizedItemMetadataPatch = {
    expectedMetadataRevision: 4,
    fields: ['title', 'notes'],
    title: 'Renamed',
    notes: 'private-note-text',
  }

  function stub(options: { fail?: 'audit'; conditionalMiss?: boolean } = {}) {
    const queries: { query: string; values: unknown[] }[] = []
    const settled: ('resolved' | 'rejected')[] = []
    const committed: unknown[][] = []
    let pending: unknown[][] = []
    const tx = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const query = strings.join('?')
        queries.push({ query, values })
        if (query.includes('UPDATE farm.library_items'))
          return options.conditionalMiss
            ? []
            : [
                {
                  ...row,
                  title: 'Renamed',
                  notes: 'private-note-text',
                  metadataRevision: 5,
                },
              ]
        if (query.includes('FROM farm.library_items')) return [row]
        if (query.includes('INSERT INTO farm.integration_audit')) {
          if (options.fail === 'audit') throw new Error('audit unavailable')
          pending.push(values)
        }
        return []
      },
      { json: (value: unknown) => value },
    )
    const sql = Object.assign(tx, {
      begin: async (callback: (scoped: typeof tx) => Promise<unknown>) => {
        pending = []
        try {
          const result = await callback(tx)
          committed.push(...pending)
          settled.push('resolved')
          return result
        } catch (error) {
          settled.push('rejected')
          throw error
        }
      },
    }) as unknown as Sql
    return { sql, queries, settled, committed }
  }
  const audit = (receipt: {
    farmId: string
    itemId: string
    priorRevision: number
    newRevision: number
    fields: readonly string[]
  }) => ({
    farmId: receipt.farmId,
    appId,
    action: 'library.changed' as const,
    resourceType: 'library' as const,
    resourceId: receipt.itemId,
    outcome: 'succeeded' as const,
    details: {
      status: 'item.metadata',
      priorRevision: receipt.priorRevision,
      newRevision: receipt.newRevision,
      fields: receipt.fields.join(','),
    },
  })
  const update = (sql: Sql) =>
    new PostgresIntegrationLibrary(sql).itemMetadata.update({
      farmId,
      itemId,
      patch,
      audit,
      now: 1_234,
    })

  it('locks, compares the revision and audits in one callback', async () => {
    const recorded = stub()
    expect(await update(recorded.sql)).toEqual({
      ok: true,
      item: {
        ...row,
        title: 'Renamed',
        notes: 'private-note-text',
        metadataRevision: 5,
      },
    })
    expect(recorded.settled).toEqual(['resolved'])
    const text = recorded.queries.map(({ query }) => query)
    expect(
      text.some(
        (query) =>
          query.includes('FROM farm.library_items') &&
          query.includes('FOR UPDATE'),
      ),
    ).toBe(true)
    expect(text).toContain('AND archived = false')
    const change = recorded.queries.find(({ query }) =>
      query.includes('UPDATE farm.library_items'),
    )!
    expect(change.query).toContain('metadata_revision=metadata_revision+1')
    expect(change.query).toContain('AND metadata_revision=')
    expect(change.query).not.toMatch(/sha256|size_bytes|storage_location/)
    expect(recorded.committed).toHaveLength(1)
    expect(recorded.committed[0]).toEqual([
      farmId,
      appId,
      appId,
      'library.changed',
      'library',
      itemId,
      'succeeded',
      1_234,
      {
        status: 'item.metadata',
        priorRevision: 4,
        newRevision: 5,
        fields: 'title,notes',
      },
    ])
    expect(JSON.stringify(recorded.committed)).not.toContain(
      'private-note-text',
    )
    expect(text.join('\n')).not.toMatch(
      /(?:UPDATE|INSERT INTO) farm\.library_(?:versions|blobs)|library_item_metadata_audit/,
    )
  })

  it('an audit failure rejects the transaction callback', async () => {
    const recorded = stub({ fail: 'audit' })
    await expect(update(recorded.sql)).rejects.toThrow('audit unavailable')
    expect(recorded.settled).toEqual(['rejected'])
    expect(recorded.committed).toEqual([])
  })

  it('a missed conditional update is stale and writes no audit', async () => {
    const recorded = stub({ conditionalMiss: true })
    expect(await update(recorded.sql)).toEqual({
      ok: false,
      reason: 'stale-revision',
    })
    expect(recorded.committed).toEqual([])
    expect(
      recorded.queries.some(({ query }) =>
        query.includes('INSERT INTO farm.integration_audit'),
      ),
    ).toBe(false)
  })
})
