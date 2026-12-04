import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { after, beforeEach, test } from 'node:test'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'
import type { IntegrationScope } from '../../apps/farm/server/services/integration-apps.ts'

const state = {
  config: {} as unknown,
  configReads: 0,
  runtimeLoads: 0,
  runtimePool: null as unknown,
}
const stateKey = Symbol.for('api-read-scope-bounds')
;(globalThis as Record<symbol, unknown>)[stateKey] = state
const moduleUrl = (source: string) =>
  `data:text/javascript,${encodeURIComponent(source)}`
const lookup = `globalThis[Symbol.for('api-read-scope-bounds')]`
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/server/utils/integration-read.ts')) {
      if (specifier === 'nuxt/server')
        return {
          url: moduleUrl(
            `export const useRuntimeConfig = () => { ${lookup}.configReads++; return { integrationJobs: ${lookup}.config } }`,
          ),
          shortCircuit: true,
        }
      if (specifier === './integration-jobs-runtime.ts')
        return {
          url: moduleUrl(
            `export const integrationJobsRuntime = async () => { ${lookup}.runtimeLoads++; return { pool: ${lookup}.runtimePool } }`,
          ),
          shortCircuit: true,
        }
    }
    return next(specifier, context)
  },
})
const {
  inventoryGrantFarms,
  jobGrantScope,
  listIntegrationInventory,
  listIntegrationJobs,
  validInventoryCursor,
  validJobCursor,
} = await import('../../apps/farm/server/utils/integration-read.ts')
after(() => hooks.deregister())
beforeEach(() => {
  state.config = undefined
  state.configReads = 0
  state.runtimeLoads = 0
  state.runtimePool = null
})

const id = (digit: number) =>
  `${String(digit).repeat(8)}-1111-4111-8111-111111111111`
const farmA = id(1)
const farmB = id(2)
const printerA = id(3)
const printerB = id(4)
const connector = id(5)
const appId = id(6)
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

function principal(
  ...grants: [string, string | null, IntegrationScope[]][]
): IntegrationPrincipal {
  return {
    appId,
    // Token-level scopes alone must never widen a projection.
    scopes: ['inventory:read', 'inventory:write', 'jobs:read'],
    grants: grants.map(([farmId, printerAssignmentId, scopes], index) => ({
      id: `grant-${index}`,
      appId,
      farmId,
      printerAssignmentId,
      scopes,
      requiresApproval: false,
      createdAt: 0,
      disabledAt: null,
      disabledReason: null,
    })),
  }
}

function mockSql(rows: unknown[] = []) {
  const calls: unknown[][] = []
  const json: unknown[] = []
  const sql = Object.assign(
    async (_parts: TemplateStringsArray, ...values: unknown[]) => {
      calls.push(values)
      return rows
    },
    {
      json: (value: unknown) => {
        json.push(value)
        return value
      },
    },
  )
  return { sql: sql as never, calls, json }
}

test('inventory farms require a farm-wide grant with the exact scope', () => {
  const app = principal(
    [farmA, null, ['inventory:read']],
    [farmA, null, ['inventory:read']],
    [farmB, null, ['inventory:write']],
    [id(7), printerA, ['inventory:read', 'inventory:write']],
    [id(8), null, ['jobs:read']],
  )
  assert.deepEqual(inventoryGrantFarms(app), [farmA])
  assert.deepEqual(inventoryGrantFarms(app, farmA), [farmA])
  assert.deepEqual(inventoryGrantFarms(app, farmB), [])
  assert.deepEqual(inventoryGrantFarms(app, id(7)), [])
  assert.deepEqual(inventoryGrantFarms(app, id(9)), [])
  assert.deepEqual(inventoryGrantFarms(app, undefined, 'inventory:write'), [
    farmB,
  ])
  assert.deepEqual(inventoryGrantFarms(principal()), [])
})

test('job scope never borrows grants from another farm, printer or scope', () => {
  const app = principal(
    [farmA, printerA, ['jobs:read']],
    [farmA, printerA, ['jobs:read']],
    [farmB, null, ['jobs:read']],
    [farmB, printerB, ['jobs:read']],
    [id(7), null, ['inventory:read']],
    [id(8), id(9), ['inventory:read']],
  )
  assert.deepEqual(jobGrantScope(app), {
    farmWideFarmIds: [farmB],
    assignmentIds: [printerA, printerB],
  })
  assert.deepEqual(jobGrantScope(app, farmA), {
    farmWideFarmIds: [],
    assignmentIds: [printerA],
  })
  // The farm-wide grant stays; the query itself narrows rows to the printer.
  assert.deepEqual(jobGrantScope(app, undefined, printerA), {
    farmWideFarmIds: [farmB],
    assignmentIds: [printerA],
  })
  const empty = { farmWideFarmIds: [], assignmentIds: [] }
  assert.deepEqual(jobGrantScope(app, farmA, printerB), empty)
  assert.deepEqual(jobGrantScope(app, id(7)), empty)
  assert.deepEqual(jobGrantScope(principal()), empty)
})

test('cursors with non-string or incomplete positions are refused before any query', async () => {
  const forged = [
    encode({ farmId: [farmA], connectorId: connector }),
    encode({ farmId: farmA, connectorId: [connector] }),
    encode({ farmId: farmA }),
    encode(null),
    encode([farmA, connector]),
    `${encode({ farmId: farmA, connectorId: connector })}=`,
    '',
  ]
  const fake = mockSql()
  for (const cursor of forged) {
    assert.equal(validInventoryCursor(cursor), false, cursor)
    await assert.rejects(
      listIntegrationInventory(fake.sql, {
        farmIds: [farmA],
        limit: 1,
        cursor,
      }),
      /Invalid inventory cursor/,
    )
  }
  for (const cursor of [
    encode({ endedAt: '1', id: '1' }),
    encode({ endedAt: -1, id: '1' }),
    encode({ endedAt: 1.5, id: '1' }),
    encode({ endedAt: 1, id: 1 }),
    encode({ endedAt: 1, id: ['1'] }),
  ]) {
    assert.equal(validJobCursor(cursor), false, cursor)
    await assert.rejects(
      listIntegrationJobs(fake.sql, {
        farmWideFarmIds: [farmA],
        assignmentIds: [],
        printerId: null,
        since: null,
        until: null,
        limit: 1,
        cursor,
      }),
      /Invalid job cursor/,
    )
  }
  assert.equal(fake.calls.length, 0)
  assert.equal(validInventoryCursor(null), true)
  assert.equal(validJobCursor(null), true)
})

test('inventory without a granted farm exposes nothing and never queries', async () => {
  const fake = mockSql([{ farmId: farmB }])
  const foreign = encode({ farmId: farmB, connectorId: connector })
  for (const cursor of [null, foreign])
    assert.deepEqual(
      await listIntegrationInventory(fake.sql, {
        farmIds: [],
        limit: 10,
        cursor,
      }),
      { data: [], nextCursor: null },
    )
  await assert.rejects(
    listIntegrationInventory(fake.sql, {
      farmIds: [],
      limit: 10,
      cursor: '!',
    }),
    /Invalid inventory cursor/,
  )
  assert.equal(fake.calls.length, 0)
})

test('a cursor pointing at another farm does not widen the bound farm list', async () => {
  const fake = mockSql()
  const page = await listIntegrationInventory(fake.sql, {
    farmIds: [farmA],
    limit: 2,
    cursor: encode({ farmId: farmB, connectorId: connector }),
  })
  assert.deepEqual(page, { data: [], nextCursor: null })
  assert.deepEqual(fake.calls, [[[farmA], farmB, farmB, connector, 3]])
})

test('missing or inconsistent inventory snapshots fail the page without partial rows', async () => {
  const snapshot = { observedAt: 10, stale: false, total: 0, spools: [] }
  const good = { farmId: farmA, connectorId: connector, observedAt: 10 }
  const input = { farmIds: [farmA], limit: 5, cursor: null }
  for (const bad of [
    null,
    undefined,
    { ...snapshot, observedAt: 11 },
    { ...snapshot, farmId: farmB },
  ])
    await assert.rejects(
      listIntegrationInventory(
        mockSql([
          { ...good, snapshot },
          { ...good, snapshot: bad },
        ]).sql,
        input,
      ),
      /does not match its schema/,
    )
  // The lookahead row is only evidence of another page, never output.
  const page = await listIntegrationInventory(
    mockSql([
      { ...good, snapshot, internal: 'hidden' },
      { ...good, snapshot: null },
    ]).sql,
    { ...input, limit: 1 },
  )
  assert.deepEqual(page.data, [
    { farmId: farmA, connectorId: connector, ...snapshot },
  ])
  assert.ok(validInventoryCursor(page.nextCursor))
})

const jobRow = (rowId: string, endedAt: number) => ({
  id: rowId,
  farmId: farmA,
  printerId: printerA,
  agentId: connector,
  outcome: 'completed' as const,
  filename: null,
  printDurationSeconds: null,
  totalDurationSeconds: null,
  filamentUsage: null,
  endedAt,
})
const publicJob = (rowId: string, endedAt: number) => ({
  id: rowId,
  farmId: farmA,
  printerId: printerA,
  outcome: 'completed',
  endedAt,
})
const jobInput = {
  farmWideFarmIds: [farmA],
  assignmentIds: [] as string[],
  printerId: null,
  since: null,
  until: null,
  limit: 1,
  cursor: null,
}

test('job projection omits missing values and internal columns but keeps zeros', async () => {
  const fake = mockSql([
    { ...jobRow('3', 30), filamentUsage: [], internal: 'hidden' },
    {
      ...jobRow('2', 20),
      filename: '',
      printDurationSeconds: 0,
      totalDurationSeconds: 0,
      filamentUsage: [{ tool: 'extruder', grams: 0 }],
    },
  ])
  const page = await listIntegrationJobs(
    fake.sql,
    { ...jobInput, limit: 2 },
    null,
  )
  assert.deepEqual(page, {
    data: [
      publicJob('3', 30),
      {
        ...publicJob('2', 20),
        filename: '',
        printDurationSeconds: 0,
        totalDurationSeconds: 0,
        filamentUsage: [{ tool: 'extruder', grams: 0 }],
      },
    ],
    nextCursor: null,
  })
  assert.deepEqual(
    await listIntegrationJobs(mockSql().sql, jobInput, undefined),
    { data: [], nextCursor: null },
  )
  assert.equal(state.configReads, 0)
})

test('job links are looked up only for the requesting app and returned page', async () => {
  const rows = [jobRow('2', 20), jobRow('1', 10)]
  const links = mockSql([{ id: '2', jobId: id(9) }])
  const linked = await listIntegrationJobs(
    mockSql(rows).sql,
    { ...jobInput, appId },
    links.sql,
  )
  assert.deepEqual(linked.data, [{ jobId: id(9), ...publicJob('2', 20) }])
  assert.deepEqual(links.json, [
    [
      {
        id: '2',
        farm: farmA,
        printer: printerA,
        agent: connector,
        outcome: 'completed',
        ended: '20',
      },
    ],
  ])
  assert.ok(links.calls[0]!.includes(appId))

  const unused = mockSql([{ id: '2', jobId: id(9) }])
  const anonymous = await listIntegrationJobs(
    mockSql(rows).sql,
    jobInput,
    unused.sql,
  )
  assert.deepEqual(anonymous.data, [publicJob('2', 20)])
  assert.equal(unused.calls.length, 0)
})

test('the link runtime is used only when integration jobs are explicitly enabled', async () => {
  const links = mockSql([{ id: '2', jobId: id(9) }])
  state.runtimePool = links.sql
  const read = (linkSql?: null) =>
    listIntegrationJobs(
      mockSql([jobRow('2', 20)]).sql,
      { ...jobInput, appId },
      linkSql,
    )
  for (const config of [
    undefined,
    null,
    'enabled',
    {},
    { enabled: false },
    { enabled: 'true' },
  ]) {
    state.config = config
    assert.deepEqual((await read()).data, [publicJob('2', 20)])
  }
  state.config = { enabled: true }
  assert.deepEqual((await read(null)).data, [publicJob('2', 20)])
  assert.equal(state.runtimeLoads, 0)
  assert.equal(links.calls.length, 0)
  assert.deepEqual((await read()).data, [
    { jobId: id(9), ...publicJob('2', 20) },
  ])
  assert.equal(state.runtimeLoads, 1)
})
