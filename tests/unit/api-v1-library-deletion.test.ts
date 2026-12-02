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

import { IntegrationLibraryDeletionService } from '../../apps/farm/server/services/integration-library-deletion.ts'
import { PostgresIntegrationLibraryDeletion } from '../../apps/farm/server/storage/integration-library-deletion-postgres.ts'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'
import { PostgresLibrary } from '../../apps/farm/server/utils/library/store.ts'
import { isLibraryVersionInUse } from '../../apps/farm/server/utils/library/version-delete.ts'
import { call } from '../helpers/api-v1-contract/router.ts'
import { scenariosFor, tokenFor } from '../helpers/api-v1-contract/scenarios.ts'
import {
  validateContent,
  validateValue,
} from '../helpers/api-v1-contract/schema.ts'
import { operations } from '../helpers/api-v1-contract/spec.ts'
import { freshWorld, ids } from '../helpers/api-v1-contract/world.ts'

type World = ReturnType<typeof freshWorld>
const KEY = 'DELETE /library/items/{itemId}/versions/{versionId}'
const FARM = '11111111-1111-4111-8111-111111111111'
const APP = '22222222-2222-4222-8222-222222222222'
const VERSION = '44444444-4444-4444-8444-444444444444'
const ITEM = '55555555-5555-4555-8555-555555555555'

/** The guard's exact refusal, as postgres.js surfaces a PostgreSQL error. */
const inUseError = () =>
  Object.assign(
    new Error('Library version is used by an unresolved print job'),
    { code: '23514', constraint_name: 'library_version_in_use' },
  )

async function asToken(
  world: World,
  scopes: ('library:read' | 'library:write')[],
  grant: { farmId?: string; printerId?: string } = {},
) {
  const app = world.addApp([{ scopes, ...grant }])
  return { app, token: await tokenFor(world, app) }
}

const remove = (token: string | undefined, versionId: string = ids.versionB) =>
  call({
    method: 'DELETE',
    path: `/library/items/${ids.itemB}/versions/${versionId}`,
    ...(token ? { token } : {}),
  })

describe('library version deletion contract (DELETE only)', () => {
  const op = operations().find((entry) => entry.key === KEY)!
  const scenarios = scenariosFor(KEY)

  it('is documented with exactly the covered statuses', () => {
    expect(op).toBeDefined()
    expect(op.responses.map((response) => response.status)).toEqual([
      '204',
      '400',
      '401',
      '403',
      '404',
      '405',
      '409',
      '429',
      '503',
    ])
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
    const types = Object.keys(response.content)
    if (types.length === 0) expect(result.text).toBe('')
    else {
      const type = result.headers.get('content-type')?.split(';')[0] ?? ''
      expect(types).toContain(type)
      expect(validateContent(response.content[type]!, result)).toEqual([])
    }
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

describe('DELETE /library/items/{itemId}/versions/{versionId} through the v1 HTTP routes (in-memory world)', () => {
  it('soft-deletes with 204, an empty uncached body and the app audit entry', async () => {
    const world = freshWorld()
    const { app, token } = await asToken(world, [
      'library:read',
      'library:write',
    ])
    const result = await remove(token, ids.versionB.toUpperCase())
    expect(result.status).toBe(204)
    expect(result.text).toBe('')
    expect(result.headers.get('cache-control')).toBe('no-store')
    expect(world.libraryDeletionStore.audits).toEqual([
      {
        farmId: ids.farmA,
        versionId: ids.versionB,
        appId: app.appId,
        deletedAt: world.clock,
      },
    ])
    const versions = await call({
      method: 'GET',
      path: `/library/${ids.itemB}/versions`,
      token,
    })
    expect(versions.status).toBe(200)
    expect(
      (versions.json as { data: { id: string }[] }).data.map((v) => v.id),
    ).not.toContain(ids.versionB)
    // Deleted means deleted: a second request is not found and audits nothing.
    expect((await remove(token)).status).toBe(404)
    expect(world.libraryDeletionStore.audits).toHaveLength(1)
  })

  it('answers 409 library-version-in-use and changes nothing while the guard refuses', async () => {
    const world = freshWorld()
    world.libraryDeletionStore.inUse.add(ids.versionB)
    const { token } = await asToken(world, ['library:write'])
    const result = await remove(token)
    expect(result.status).toBe(409)
    expect(result.headers.get('cache-control')).toBe('no-store')
    expect(result.json).toMatchObject({
      status: 409,
      code: 'library-version-in-use',
      type: 'https://openfarm.dev/problems/library-version-in-use',
    })
    expect(world.libraryDeletionStore.audits).toEqual([])
    expect(await world.libraryStore.thumbnail(ids.versionB)).not.toBeNull()
  })

  it.each([['no token', undefined, 401, 'invalid-token']] as const)(
    '%s answers %i',
    async (_name, token, status, code) => {
      const world = freshWorld()
      const result = await remove(token)
      expect(result.status).toBe(status)
      expect(result.json).toMatchObject({ code })
      expect(world.libraryDeletionStore.audits).toEqual([])
    },
  )

  it('refuses scope, tenant and printer-only grants before any change', async () => {
    const world = freshWorld()
    const reader = await asToken(world, ['library:read'])
    expect((await remove(reader.token)).json).toMatchObject({
      status: 403,
      code: 'insufficient-scope',
    })
    const other = await asToken(world, ['library:write'], {
      farmId: ids.farmB,
    })
    expect((await remove(other.token)).json).toMatchObject({
      status: 404,
      code: 'not-found',
    })
    const printerOnly = await asToken(world, ['library:write'], {
      printerId: ids.printerA1,
    })
    expect((await remove(printerOnly.token)).status).toBe(404)
    expect(world.libraryDeletionStore.audits).toEqual([])
    expect(await world.libraryStore.thumbnail(ids.versionB)).not.toBeNull()
  })

  it('refuses a different or nonexistent item without deleting or auditing the version', async () => {
    const world = freshWorld()
    const { token } = await asToken(world, ['library:write'])
    for (const itemId of [ids.itemA, ids.unknown]) {
      const result = await call({
        method: 'DELETE',
        path: `/library/items/${itemId}/versions/${ids.versionB}`,
        token,
      })
      expect(result.status).toBe(404)
      expect(result.json).toMatchObject({ code: 'not-found' })
      expect(world.libraryDeletionStore.audits).toEqual([])
      expect(await world.libraryStore.thumbnail(ids.versionB)).not.toBeNull()
    }
  })

  it('refuses a malformed item ID without a write', async () => {
    const world = freshWorld()
    const { token } = await asToken(world, ['library:write'])
    const result = await call({
      method: 'DELETE',
      path: `/library/items/not-a-uuid/versions/${ids.versionB}`,
      token,
    })
    expect(result.status).toBe(400)
    expect(result.json).toMatchObject({ code: 'invalid-request' })
    expect(world.libraryDeletionStore.audits).toEqual([])
    expect(await world.libraryStore.thumbnail(ids.versionB)).not.toBeNull()
  })

  it('answers 400 for a malformed ID or any query string', async () => {
    const world = freshWorld()
    const { token } = await asToken(world, ['library:write'])
    expect((await remove(token, 'not-a-uuid')).status).toBe(400)
    const query = await call({
      method: 'DELETE',
      path: `/library/items/${ids.itemB}/versions/${ids.versionB}?farmId=${ids.farmA}`,
      token,
    })
    expect(query.status).toBe(400)
    expect(world.libraryDeletionStore.audits).toEqual([])
  })
})

describe('IntegrationLibraryDeletionService', () => {
  const principal = (
    grants: IntegrationPrincipal['grants'],
    scopes: IntegrationPrincipal['scopes'] = ['library:write'],
  ) => ({ appId: APP, scopes, grants }) as unknown as IntegrationPrincipal
  const farmWide = [
    { farmId: FARM, printerAssignmentId: null, scopes: ['library:write'] },
  ] as unknown as IntegrationPrincipal['grants']

  it('maps store outcomes and a thrown store to the public problems', async () => {
    const outcomes = ['deleted', 'not-found', 'in-use'] as const
    for (const outcome of outcomes) {
      const softDelete = vi.fn(async () => outcome)
      const service = new IntegrationLibraryDeletionService(
        { farmOf: async () => FARM, softDelete },
        () => 7,
      )
      const result = await service.delete(principal(farmWide), ITEM, VERSION)
      expect(result).toEqual(
        outcome === 'deleted'
          ? { ok: true }
          : {
              ok: false,
              problem:
                outcome === 'in-use' ? 'library-version-in-use' : 'not-found',
            },
      )
      expect(softDelete).toHaveBeenCalledWith({
        farmId: FARM,
        itemId: ITEM,
        versionId: VERSION,
        appId: APP,
        now: 7,
      })
    }
    const broken = new IntegrationLibraryDeletionService({
      farmOf: async () => FARM,
      softDelete: async () => {
        throw new Error('connection reset')
      },
    })
    expect(await broken.delete(principal(farmWide), ITEM, VERSION)).toEqual({
      ok: false,
      problem: 'service-unavailable',
    })
  })

  it('never reaches the store write without a farm-wide library:write grant', async () => {
    const softDelete = vi.fn(async () => 'deleted' as const)
    const service = new IntegrationLibraryDeletionService({
      farmOf: async () => FARM,
      softDelete,
    })
    const printerOnly = [
      { farmId: FARM, printerAssignmentId: VERSION, scopes: ['library:write'] },
    ] as unknown as IntegrationPrincipal['grants']
    const readOnly = [
      { farmId: FARM, printerAssignmentId: null, scopes: ['library:read'] },
    ] as unknown as IntegrationPrincipal['grants']
    expect(await service.delete(principal(printerOnly), ITEM, VERSION)).toEqual(
      {
        ok: false,
        problem: 'not-found',
      },
    )
    expect(await service.delete(principal(readOnly), ITEM, VERSION)).toEqual({
      ok: false,
      problem: 'not-found',
    })
    expect(
      await service.delete(
        principal(farmWide, ['library:read']),
        ITEM,
        VERSION,
      ),
    ).toEqual({ ok: false, problem: 'insufficient-scope' })
    expect(await service.delete(principal(farmWide), ITEM, 'nope')).toEqual({
      ok: false,
      problem: 'invalid-request',
    })
    expect(await service.delete(principal(farmWide), 'nope', VERSION)).toEqual({
      ok: false,
      problem: 'invalid-request',
    })
    expect(softDelete).not.toHaveBeenCalled()
  })
})

/**
 * Unit mock of the postgres.js transaction contract: the begin callback's
 * resolution commits and its rejection rolls back. These prove the control
 * flow and the exact error classification only; PostgreSQL's guard, rollback
 * and locking require the deferred library-version-in-use-postgres.test.ts run.
 */
function stubSql(onUpdate: () => unknown[]) {
  const statements: { query: string; values: unknown[] }[] = []
  const settled: ('resolved' | 'rejected')[] = []
  const tx = Object.assign(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join('?')
      statements.push({ query, values })
      if (query.includes('UPDATE farm.library_versions')) return onUpdate()
      if (query.includes('FROM farm.session_accounts'))
        return [{ id: 'acct_1', sessionVersion: 1, disabled: false }]
      if (query.includes('FROM farm.account_sessions'))
        return [
          {
            id: 'sess_1',
            accountId: 'acct_1',
            accountVersion: 1,
            createdAt: 1_000,
            lastSeenAt: 1_000,
            absoluteExpiresAt: 10_000,
            revokedAt: null,
          },
        ]
      if (query.includes('FROM farm.memberships'))
        return [{ role: 'owner', revoked_at: null }]
      return []
    },
    { json: (value: unknown) => ({ json: value }) },
  )
  const sql = {
    begin: async (callback: (t: typeof tx) => Promise<unknown>) => {
      try {
        const result = await callback(tx)
        settled.push('resolved')
        return result
      } catch (error) {
        settled.push('rejected')
        throw error
      }
    },
  } as unknown as Sql
  const audits = () =>
    statements.filter(({ query }) =>
      /INSERT INTO farm\.(integration_audit|library_version_delete_audit)/.test(
        query,
      ),
    )
  return { sql, statements, settled, audits }
}

describe('PostgresIntegrationLibraryDeletion (postgres.js callback mock)', () => {
  const input = {
    farmId: FARM,
    itemId: ITEM,
    versionId: VERSION,
    appId: APP,
    now: 1_234,
  }

  it('marks the version and writes the app audit entry in the same callback', async () => {
    const stub = stubSql(() => [
      { id: VERSION, itemId: ITEM, deletedAt: 1_234 },
    ])
    const store = new PostgresIntegrationLibraryDeletion(stub.sql)
    expect(await store.softDelete(input)).toBe('deleted')
    expect(stub.settled).toEqual(['resolved'])
    const update = stub.statements.find(({ query }) =>
      query.includes('UPDATE farm.library_versions'),
    )
    expect(update?.values).toEqual([1_234, VERSION, FARM, ITEM, ITEM])
    expect(update?.query).toContain('AND deleted_at IS NULL')
    expect(update?.query).toContain('WHERE id=?::uuid AND farm_id=?::uuid')
    expect(update?.query).toContain('AND (?::uuid IS NULL OR item_id=?::uuid)')
    const [audit] = stub.audits()
    expect(audit?.query).toContain('INSERT INTO farm.integration_audit')
    expect(audit?.query).toContain("'app'")
    expect(audit?.values).toEqual([
      FARM,
      APP,
      APP,
      VERSION,
      1_234,
      {
        json: {
          operation: 'version.deleted',
          versionId: VERSION,
          itemId: ITEM,
        },
      },
    ])
  })

  it('binds a mismatched expected item in the UPDATE and leaves no audit when no row matches', async () => {
    const stub = stubSql(() => [])
    const store = new PostgresIntegrationLibraryDeletion(stub.sql)
    const otherItem = '66666666-6666-4666-8666-666666666666'
    expect(await store.softDelete({ ...input, itemId: otherItem })).toBe(
      'not-found',
    )
    const update = stub.statements.find(({ query }) =>
      query.includes('UPDATE farm.library_versions'),
    )
    expect(update?.query).toContain('WHERE id=?::uuid AND farm_id=?::uuid')
    expect(update?.query).toContain('AND (?::uuid IS NULL OR item_id=?::uuid)')
    expect(update?.values).toEqual([1_234, VERSION, FARM, otherItem, otherItem])
    expect(stub.settled).toEqual(['resolved'])
    expect(stub.audits()).toEqual([])
  })

  it('reports a missing or deleted version without an audit entry', async () => {
    const stub = stubSql(() => [])
    const store = new PostgresIntegrationLibraryDeletion(stub.sql)
    expect(await store.softDelete(input)).toBe('not-found')
    expect(stub.audits()).toEqual([])
  })

  it('classifies the guard refusal only after the callback rejected', async () => {
    const stub = stubSql(() => {
      throw inUseError()
    })
    const store = new PostgresIntegrationLibraryDeletion(stub.sql)
    expect(await store.softDelete(input)).toBe('in-use')
    expect(stub.settled).toEqual(['rejected'])
    expect(stub.audits()).toEqual([])
  })

  it.each([
    ['another check constraint', { code: '23514', constraint_name: 'other' }],
    ['a serialization failure', { code: '40001' }],
    ['a lost connection', { code: 'ECONNRESET' }],
  ])('rethrows %s as a storage failure (503)', async (_name, fields) => {
    const stub = stubSql(() => {
      throw Object.assign(new Error('sql'), fields)
    })
    const store = new PostgresIntegrationLibraryDeletion(stub.sql)
    await expect(store.softDelete(input)).rejects.toMatchObject(fields)
    expect(stub.settled).toEqual(['rejected'])
    const service = new IntegrationLibraryDeletionService({
      farmOf: async () => FARM,
      softDelete: (entry) => store.softDelete(entry),
    })
    expect(
      await service.delete(
        {
          appId: APP,
          scopes: ['library:write'],
          grants: [
            {
              farmId: FARM,
              printerAssignmentId: null,
              scopes: ['library:write'],
            },
          ],
        } as unknown as IntegrationPrincipal,
        ITEM,
        VERSION,
      ),
    ).toEqual({ ok: false, problem: 'service-unavailable' })
  })
})

describe('farm library session delete keeps its authority and audit (postgres.js callback mock)', () => {
  const clockOf = (...times: number[]) => {
    const queue = [...times]
    return () => queue.shift() ?? Number.NaN
  }
  const authority = {
    sessionRecordId: 'sess_1',
    policy: { idleTimeoutMs: 100 },
    farmId: FARM,
    versionId: VERSION,
  }

  it('maps the guard refusal to in-use after rollback, with no session touch or audit', async () => {
    const stub = stubSql(() => {
      throw inUseError()
    })
    const library = new PostgresLibrary(stub.sql, clockOf(1_050, 1_060))
    expect(await library.softDeleteVersion(authority)).toEqual({
      ok: false,
      reason: 'in-use',
    })
    expect(stub.settled).toEqual(['rejected'])
    expect(stub.audits()).toEqual([])
    expect(
      stub.statements.some(({ query }) =>
        query.includes('UPDATE farm.account_sessions'),
      ),
    ).toBe(false)
  })

  it('keeps other SQL failures storage-unavailable', async () => {
    const stub = stubSql(() => {
      throw Object.assign(new Error('sql'), {
        code: '23514',
        constraint_name: 'library_versions_location_agent_check',
      })
    })
    const library = new PostgresLibrary(stub.sql, clockOf(1_050, 1_060))
    expect(await library.softDeleteVersion(authority)).toEqual({
      ok: false,
      reason: 'storage-unavailable',
    })
  })

  it('still writes the account audit entry through the shared write', async () => {
    const stub = stubSql(() => [
      { id: VERSION, itemId: ITEM, deletedAt: 1_050 },
    ])
    const library = new PostgresLibrary(stub.sql, clockOf(1_050, 1_060))
    expect(await library.softDeleteVersion(authority)).toEqual({
      ok: true,
      deletedAt: 1_050,
    })
    const [audit] = stub.audits()
    expect(audit?.query).toContain(
      'INSERT INTO farm.library_version_delete_audit',
    )
    expect(audit?.values).toEqual([FARM, VERSION, ITEM, 'acct_1', 1_050])
  })
})

describe('isLibraryVersionInUse', () => {
  it('accepts only SQLSTATE 23514 on library_version_in_use', () => {
    expect(isLibraryVersionInUse(inUseError())).toBe(true)
    expect(
      isLibraryVersionInUse({
        code: '23514',
        constraint_name: 'integration_job_library_version_live',
      }),
    ).toBe(false)
    expect(
      isLibraryVersionInUse({
        code: 'P0001',
        constraint_name: 'library_version_in_use',
      }),
    ).toBe(false)
    expect(isLibraryVersionInUse(new Error('library_version_in_use'))).toBe(
      false,
    )
    expect(isLibraryVersionInUse(null)).toBe(false)
  })
})
