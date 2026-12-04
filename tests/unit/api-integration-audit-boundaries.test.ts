import { describe, expect, test } from 'vitest'
import type { Sql } from 'postgres'
import {
  IntegrationAuditService,
  safeAuditDetails,
  type IntegrationAuditEntry,
  type IntegrationAuditFilter,
  type IntegrationAuditStore,
} from '../../apps/farm/server/services/integration-audit.ts'
import { listIntegrationAudit } from '../../apps/farm/server/services/integration-audit-http.ts'
import { IntegrationLimits } from '../../apps/farm/server/utils/integration-auth-limits.ts'

const farmId = '11111111-1111-4111-8111-111111111111'
const appId = '22222222-2222-4222-8222-222222222222'
const printerId = '33333333-3333-4333-8333-333333333333'
const ownerId = '44444444-4444-4444-8444-444444444444'

const input = {
  farmId,
  appId,
  printerAssignmentId: printerId,
  actorKind: 'connector' as const,
  actorId: 'agent-1',
  action: 'connector.result' as const,
  resourceType: 'job' as const,
  resourceId: 'job-1',
  outcome: 'refused' as const,
}

function row(id: string): IntegrationAuditEntry {
  return { ...input, id, occurredAt: 1, details: {} }
}

/** Records every call; the answers are whatever the test sets. No storage. */
class FakeStore implements IntegrationAuditStore {
  appended: Omit<IntegrationAuditEntry, 'id'>[] = []
  listed: { actorId: string; filter: IntegrationAuditFilter }[] = []
  page: IntegrationAuditEntry[] | null = []
  failure: Error | undefined
  async append(value: Omit<IntegrationAuditEntry, 'id'>) {
    this.appended.push(value)
    if (this.failure) throw this.failure
    return { ...value, id: String(this.appended.length) }
  }
  async listForOwner(actorId: string, filter: IntegrationAuditFilter) {
    this.listed.push({ actorId, filter })
    if (this.failure) throw this.failure
    return this.page
  }
}

describe('audit detail secret omission', () => {
  test('keeps every allow-listed key', () => {
    const details = {
      status: 'refused',
      count: 0,
      actionName: 'pause',
      approvalDecision: 'rejected',
      resultCode: 'awaiting-collection',
      refusalCode: 'expired',
      jobStatus: '',
      subscriptionEvent: null,
      credentialEvent: 'app-revoked',
      storageMode: false,
    }
    expect(safeAuditDetails(details)).toEqual(details)
  })

  test('drops secret-bearing, look-alike and prototype keys', () => {
    const details = JSON.parse(
      `{"status":"ok","Status":"s","status ":"s","statusToken":"s",
        "token":"s","accessToken":"s","refreshToken":"s","clientSecret":"s",
        "password":"s","authorization":"s","cookie":"s","apiKey":"s",
        "wire":"s","nonce":"s","detail":"s","message":"s","fileName":"s",
        "__proto__":{"count":9},"constructor":"s","toString":"s"}`,
    ) as unknown
    const safe = safeAuditDetails(details)
    expect(Object.keys(safe)).toEqual(['status'])
    expect(safe.status).toBe('ok')
    expect(safe.count).toBeUndefined()
    expect(Object.getPrototypeOf(safe)).toBe(Object.prototype)
  })

  test.each([
    ['nested object', { token: 'secret' }],
    ['array', ['secret']],
    ['bytes', new Uint8Array([1])],
    ['undefined', undefined],
    ['bigint', 1n],
    ['symbol', Symbol('secret')],
    ['function', () => 'secret'],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
  ])('drops a %s under an allowed key', (_name, value) => {
    expect(safeAuditDetails({ status: value, count: 1 })).toEqual({ count: 1 })
  })

  test('keeps strings up to 128 characters and drops longer ones whole', () => {
    expect(
      safeAuditDetails({
        status: 'a'.repeat(128),
        resultCode: 'b'.repeat(129),
      }),
    ).toStrictEqual({ status: 'a'.repeat(128) })
  })

  test('ignores inherited properties', () => {
    const value = Object.create({ status: 'inherited' }) as { count: number }
    value.count = 2
    expect(safeAuditDetails(value)).toStrictEqual({ count: 2 })
  })

  test.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'status=secret'],
    ['a number', 1],
    ['a boolean', true],
    ['an array', [{ status: 'ok' }]],
    ['an empty object', {}],
  ])('returns no details for %s', (_name, value) => {
    expect(safeAuditDetails(value)).toStrictEqual({})
  })
})

describe('audit recording', () => {
  test('appends once with the given scope, sanitized details and the clock', async () => {
    const store = new FakeStore()
    const details = { status: 'refused', accessToken: 'secret' }
    const saved = await new IntegrationAuditService(store, () => 5000).record({
      ...input,
      details,
    })
    expect(store.appended).toStrictEqual([
      { ...input, occurredAt: 5000, details: { status: 'refused' } },
    ])
    expect(saved.id).toBe('1')
    expect(details).toStrictEqual({ status: 'refused', accessToken: 'secret' })
  })

  test('keeps absent app, printer, actor and resource as null', async () => {
    const store = new FakeStore()
    const absent = {
      ...input,
      appId: null,
      printerAssignmentId: null,
      actorKind: 'system' as const,
      actorId: null,
      resourceId: null,
    }
    await new IntegrationAuditService(store, () => 1).record(absent)
    expect(store.appended[0]).toStrictEqual({
      ...absent,
      occurredAt: 1,
      details: {},
    })
  })

  test('keeps an explicit time of zero instead of reading the clock', async () => {
    const store = new FakeStore()
    await new IntegrationAuditService(store, () => {
      throw new Error('clock must not be read')
    }).record({ ...input, occurredAt: 0 })
    expect(store.appended[0]?.occurredAt).toBe(0)
  })

  test('surfaces a store failure without retrying the append', async () => {
    const store = new FakeStore()
    store.failure = new Error('store unavailable')
    await expect(new IntegrationAuditService(store).record(input)).rejects.toBe(
      store.failure,
    )
    expect(store.appended).toHaveLength(1)
  })
})

describe('owner listing delegation', () => {
  test('hands the store the exact actor and scope once', async () => {
    const store = new FakeStore()
    const filter: IntegrationAuditFilter = {
      farmId,
      appId,
      printerAssignmentId: printerId,
      beforeId: '90',
      limit: 10,
    }
    await new IntegrationAuditService(store).listForOwner(ownerId, filter)
    expect(store.listed).toHaveLength(1)
    expect(store.listed[0]?.actorId).toBe(ownerId)
    expect(store.listed[0]?.filter).toStrictEqual({
      farmId,
      appId,
      printerAssignmentId: printerId,
      beforeId: '90',
      limit: 10,
    })
  })

  test('keeps a refused owner (null) distinct from an empty farm ([])', async () => {
    const store = new FakeStore()
    const service = new IntegrationAuditService(store)
    store.page = null
    await expect(service.listForOwner(ownerId, { farmId })).resolves.toBeNull()
    store.page = []
    await expect(
      service.listForOwner(ownerId, { farmId }),
    ).resolves.toStrictEqual([])
  })

  test('surfaces a store failure without retrying or reporting empty', async () => {
    const store = new FakeStore()
    store.failure = new Error('store unavailable')
    await expect(
      new IntegrationAuditService(store).listForOwner(ownerId, { farmId }),
    ).rejects.toBe(store.failure)
    expect(store.listed).toHaveLength(1)
  })
})

describe('bounded cursor inputs reaching the service', () => {
  function list(store: FakeStore, query: Record<string, unknown>) {
    const service = new IntegrationAuditService(store)
    return listIntegrationAudit({
      accountId: ownerId,
      farmId,
      // Cast so a test can send parameters the route does not declare.
      query: query as Parameters<typeof listIntegrationAudit>[0]['query'],
      // Never touched: the fake store answers instead.
      pool: undefined as unknown as Sql,
      rateLimits: new IntegrationLimits(() => 10_000),
      rateLimitConfig: { read: 120, write: 30 },
      listForOwner: (actorId, filter) => service.listForOwner(actorId, filter),
    })
  }

  test('scopes to the session account and farm with a fixed page of 50', async () => {
    const store = new FakeStore()
    await list(store, {
      limit: '100000',
      farmId: appId,
      actorId: appId,
      accountId: appId,
    })
    expect(store.listed).toStrictEqual([
      { actorId: ownerId, filter: { farmId, limit: 50 } },
    ])
  })

  test('maps the app, printer and cursor filters', async () => {
    const store = new FakeStore()
    await list(store, { appId, printerId, before: '9'.repeat(18) })
    expect(store.listed[0]?.filter).toStrictEqual({
      farmId,
      limit: 50,
      appId,
      printerAssignmentId: printerId,
      beforeId: '9'.repeat(18),
    })
  })

  test.each([
    { before: '1'.repeat(20) },
    { before: '-1' },
    { before: '1.5' },
    { before: '1e3' },
    { before: ' 1' },
    { before: '1; DROP TABLE farm.integration_audit' },
    { appId: 'not-a-uuid' },
    { printerId: `${printerId}0` },
  ])('rejects %o before the store is called', async (query) => {
    const store = new FakeStore()
    await expect(list(store, query)).rejects.toMatchObject({
      status: 400,
      message: 'Filtros inválidos.',
    })
    expect(store.listed).toHaveLength(0)
  })

  test('answers a refused owner like a missing farm', async () => {
    const store = new FakeStore()
    store.page = null
    await expect(list(store, {})).rejects.toMatchObject({
      status: 404,
      message: 'Farm não encontrada.',
    })
  })

  test.each([
    [0, null],
    [49, null],
    [50, '1'],
  ])('a page of %i entries yields cursor %s', async (size, cursor) => {
    const store = new FakeStore()
    store.page = Array.from({ length: size }, (_, i) => row(String(size - i)))
    const result = await list(store, {})
    expect(result.entries).toHaveLength(size)
    expect(result.nextCursor).toBe(cursor)
  })
})
