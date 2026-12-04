import { describe, expect, test, vi } from 'vitest'
import type { Sql } from 'postgres'
import { IntegrationLimits } from '../../apps/farm/server/utils/integration-auth-limits.ts'
import type { IntegrationAuditEntry } from '../../apps/farm/server/services/integration-audit.ts'
import {
  listIntegrationAudit,
  type ListIntegrationAuditDeps,
} from '../../apps/farm/server/services/integration-audit-http.ts'

const farmId = '11111111-1111-4111-8111-111111111111'
const accountId = '22222222-2222-4222-8222-222222222222'
const appId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const printerId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

/** Values made only of the allowed characters that are still not UUIDs. */
const notUuids = [
  '-'.repeat(36),
  'a'.repeat(36),
  `${'a'.repeat(32)}----`,
  '1111111-11111-4111-8111-111111111111',
  '11111111-1111-4111-8111-11111111111-',
]

function setup(over: Partial<ListIntegrationAuditDeps> = {}) {
  const pool = vi.fn(async () => [])
  const listForOwner = vi.fn<
    NonNullable<ListIntegrationAuditDeps['listForOwner']>
  >(async () => [])
  const deps: ListIntegrationAuditDeps = {
    accountId,
    farmId,
    query: {},
    pool: pool as unknown as Sql,
    rateLimits: new IntegrationLimits(() => 10_000),
    rateLimitConfig: { read: 120, write: 30 },
    listForOwner,
    ...over,
  }
  return { deps, pool, listForOwner }
}

async function refusal(deps: ListIntegrationAuditDeps) {
  const error = await listIntegrationAudit(deps).then(
    () => {
      throw new Error('expected a refusal')
    },
    (caught: unknown) => caught as { status: number; message: string },
  )
  return { status: error.status, message: error.message }
}

const badFarm = { status: 404, message: 'Farm não encontrada.' }
const badFilter = { status: 400, message: 'Filtros inválidos.' }

function entry(id: number): IntegrationAuditEntry {
  return {
    id: String(id),
    farmId,
    appId,
    printerAssignmentId: null,
    actorKind: 'app',
    actorId: appId,
    action: 'job.submitted',
    resourceType: 'job',
    resourceId: null,
    outcome: 'accepted',
    occurredAt: 1,
    details: {},
  }
}

describe('integration audit HTTP boundaries (#576, #668)', () => {
  test.each(notUuids)(
    'farm id %s is refused before the store is read',
    async (value) => {
      const { deps, listForOwner } = setup({ farmId: value })
      expect(await refusal(deps)).toEqual(badFarm)
      expect(listForOwner).not.toHaveBeenCalled()
    },
  )

  test.each(
    (['appId', 'printerId'] as const).flatMap((field) =>
      notUuids.map((value) => [field, value] as const),
    ),
  )(
    'filter %s=%s is refused before the store is read',
    async (field, value) => {
      const { deps, listForOwner } = setup({ query: { [field]: value } })
      expect(await refusal(deps)).toEqual(badFilter)
      expect(listForOwner).not.toHaveBeenCalled()
    },
  )

  test.each([
    '9223372036854775808',
    '9999999999999999999',
    '10000000000000000000',
    '-1',
    '1.5',
    '1e3',
    '0x10',
    ' 1',
    '1\n',
  ])('cursor %j is refused before the store is read', async (before) => {
    const { deps, listForOwner } = setup({ query: { before } })
    expect(await refusal(deps)).toEqual(badFilter)
    expect(listForOwner).not.toHaveBeenCalled()
  })

  test('the largest bigint cursor is still forwarded unrounded', async () => {
    const { deps, listForOwner } = setup({
      query: { before: '9223372036854775807' },
    })
    await listIntegrationAudit(deps)
    expect(listForOwner).toHaveBeenCalledWith(accountId, {
      farmId,
      limit: 50,
      beforeId: '9223372036854775807',
    })
  })

  test('one malformed filter refuses the request despite valid siblings', async () => {
    const valid = { appId, printerId, before: '7' }
    for (const field of ['appId', 'printerId', 'before'] as const) {
      const { deps, listForOwner } = setup({
        query: { ...valid, [field]: 'segredo' },
      })
      expect(await refusal(deps)).toEqual(badFilter)
      expect(listForOwner).not.toHaveBeenCalled()
    }
  })

  test('refusals happen before the production store touches the pool', async () => {
    for (const over of [
      { farmId: '-'.repeat(36) },
      { query: { appId: '-'.repeat(36) } },
      { query: { before: '9223372036854775808' } },
    ]) {
      const { deps, pool } = setup({ ...over, listForOwner: undefined })
      await expect(listIntegrationAudit(deps)).rejects.toMatchObject({
        status: expect.any(Number),
      })
      expect(pool).not.toHaveBeenCalled()
    }
  })

  test('a malformed request spends no read allowance', async () => {
    const setHeaders = vi.fn()
    const { deps } = setup({
      rateLimitConfig: { read: 1, write: 30 },
      setHeaders,
    })
    expect(
      await refusal({ ...deps, query: { before: '9999999999999999999' } }),
    ).toEqual(badFilter)
    expect(setHeaders).not.toHaveBeenCalled()
    await expect(listIntegrationAudit(deps)).resolves.toEqual({
      entries: [],
      nextCursor: null,
    })
  })

  test('a rate-limited request never reads the store and says when to retry', async () => {
    const setHeaders = vi.fn()
    const { deps, listForOwner } = setup({
      rateLimitConfig: { read: 1, write: 30 },
      setHeaders,
    })
    await listIntegrationAudit(deps)
    expect(await refusal(deps)).toEqual({
      status: 429,
      message: 'Limite de solicitações atingido.',
    })
    expect(listForOwner).toHaveBeenCalledTimes(1)
    expect(setHeaders).toHaveBeenLastCalledWith(
      expect.objectContaining({ 'retry-after': expect.any(String) }),
    )
  })

  test('actor and farm scope come only from the session and route', async () => {
    const smuggled = {
      appId,
      printerId,
      farmId: '33333333-3333-4333-8333-333333333333',
      accountId: '44444444-4444-4444-8444-444444444444',
      limit: '1000',
    }
    const { deps, listForOwner } = setup({ query: smuggled })
    await listIntegrationAudit(deps)
    expect(listForOwner).toHaveBeenCalledExactlyOnceWith(accountId, {
      farmId,
      limit: 50,
      appId,
      printerAssignmentId: printerId,
    })
  })

  test('a farm the actor does not own is indistinguishable from a missing one', async () => {
    const { deps } = setup({ listForOwner: async () => null })
    expect(await refusal(deps)).toEqual(badFarm)
  })

  test('only a full page yields a cursor, and that cursor is accepted back', async () => {
    const page = Array.from({ length: 50 }, (_, index) => entry(100 - index))
    const full = setup({ listForOwner: async () => page })
    const { nextCursor } = await listIntegrationAudit(full.deps)
    expect(nextCursor).toBe('51')

    const next = setup({
      query: { before: nextCursor! },
      listForOwner: async () => page.slice(1),
    })
    await expect(listIntegrationAudit(next.deps)).resolves.toMatchObject({
      nextCursor: null,
    })
  })
})
