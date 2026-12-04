import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  IntegrationPrincipal,
  IntegrationPrinterRow,
} from '../../apps/farm/server/utils/integration-auth.ts'
import type { IntegrationPrinterReader } from '../../apps/farm/server/utils/integration-printers.ts'
import { listBulkPrinterStatus } from '../../apps/farm/server/utils/webhooks/bulk-status.ts'

const farmA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const farmB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const printer1 = '11111111-1111-4111-8111-111111111111'
const printer2 = '22222222-2222-4222-8222-222222222222'
const printer3 = '33333333-3333-4333-8333-333333333333'
const now = 1_700_000_000_000

type Grant = IntegrationPrincipal['grants'][number]
type ReadInput = Parameters<IntegrationPrinterReader['readPrinters']>[0]

function grant(
  farmId = farmA,
  printerAssignmentId: string | null = null,
  scopes: Grant['scopes'] = ['printers:read'],
): Grant {
  return {
    id: 'grant',
    appId: 'app',
    farmId,
    printerAssignmentId,
    scopes,
    requiresApproval: false,
    createdAt: now,
    disabledAt: null,
    disabledReason: null,
  }
}

function principal(...grants: Grant[]): IntegrationPrincipal {
  return {
    appId: 'app',
    scopes: ['printers:read'],
    grants: grants.length ? grants : [grant()],
  }
}

function state(extra: Record<string, unknown> = {}) {
  return {
    printerKey: 'printer',
    state: 'printing',
    progress: 0.5,
    observedAt: now,
    ...extra,
  }
}

function row(
  id: string,
  extra: Partial<IntegrationPrinterRow> = {},
): IntegrationPrinterRow {
  return {
    id,
    farmId: farmA,
    printerKey: 'printer',
    sandbox: false,
    state: state(),
    observedAt: now,
    ...extra,
  }
}

function reader(rows: IntegrationPrinterRow[] = []) {
  const calls: ReadInput[] = []
  return {
    calls,
    async readPrinters(input: ReadInput) {
      calls.push(input)
      return rows
    },
    async readPrinter(): Promise<never> {
      throw new Error('bulk status must not read printers one by one')
    },
  }
}

async function list(
  source: IntegrationPrinterReader,
  query = '',
  who = principal(),
) {
  return listBulkPrinterStatus(who, source, new URLSearchParams(query), now)
}

async function page(
  source: IntegrationPrinterReader,
  query = '',
  who = principal(),
) {
  const result = await list(source, query, who)
  assert.ok('data' in result && result.data)
  return result
}

const cursorFor = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

test('an unnamed material slot does not fail the page or its neighbours', async () => {
  const result = await page(
    reader([
      row(printer1, {
        state: state({
          materials: [
            { slot: '', materialType: 'PLA' },
            { slot: 'external', materialType: 'PETG' },
          ],
        }),
      }),
      row(printer2, {
        state: state({ materials: [{ slot: '', materialType: 'ABS' }] }),
      }),
      row(printer3, {
        state: state({ materials: [{ slot: 'ams:0:0' }] }),
      }),
    ]),
  )

  assert.deepEqual(
    result.data.map(({ printerId, state, activeSpools }) => ({
      printerId,
      state,
      activeSpools,
    })),
    [
      {
        printerId: printer1,
        state: 'printing',
        activeSpools: [{ slot: 'external', material: 'PETG' }],
      },
      { printerId: printer2, state: 'printing', activeSpools: undefined },
      {
        printerId: printer3,
        state: 'printing',
        activeSpools: [{ slot: 'ams:0:0' }],
      },
    ],
  )
  assert.equal('activeSpools' in result.data[1]!, false)
})

test('malformed or oversized stored state degrades only its own printer', async () => {
  const rejected: unknown[] = [
    null,
    'printing',
    state({ unexpected: true }),
    state({ progress: 1.01 }),
    state({ filename: 'x'.repeat(100_000) }),
    state({
      materials: Array.from({ length: 18 }, (_, index) => ({
        slot: `slot-${index}`,
      })),
    }),
  ]
  for (const bad of rejected) {
    const result = await page(
      reader([row(printer1, { state: bad }), row(printer2)]),
    )
    const [broken, healthy] = result.data
    const { alerts, ...fields } = broken!
    assert.deepEqual(fields, {
      printerId: printer1,
      farmId: farmA,
      printerKey: 'printer',
      state: 'unknown',
      observedAt: now,
    })
    assert.deepEqual(
      alerts.map(({ id }) => id),
      [`${printer1}:offline-or-stale`],
    )
    assert.equal(healthy!.state, 'printing')
    assert.equal(healthy!.progress, 0.5)
    assert.deepEqual(healthy!.alerts, [])
  }
})

test('all seventeen material slots are published', async () => {
  const materials = Array.from({ length: 17 }, (_, index) => ({
    slot: `slot-${index}`,
  }))
  const result = await page(
    reader([row(printer1, { state: state({ materials }) })]),
  )
  assert.deepEqual(result.data[0]!.activeSpools, materials)
})

test('ambiguous or out-of-range queries are refused before any read', async () => {
  const source = reader([row(printer1)])
  for (const query of [
    `farmId=${farmA}&farmId=${farmA}`,
    'limit=1&limit=1',
    `cursor=${cursorFor({ id: printer1, snapshotAt: now })}&cursor=x`,
    'farmId=',
    'farmId=not-a-farm',
    `farmId=${farmA}0`,
    'limit=',
    'limit=0',
    'limit=101',
    'limit=-1',
    'limit=1.5',
    'limit=1e2',
    'limit=%201',
    `limit=${'9'.repeat(400)}`,
  ])
    assert.deepEqual(
      await list(source, query),
      { error: 'invalid-request' },
      query,
    )
  assert.equal(source.calls.length, 0)
})

test('the page limit bounds the read at one lookahead row', async () => {
  for (const [query, limit] of [
    ['', 51],
    ['limit=1', 2],
    ['limit=100', 101],
  ] as const) {
    const source = reader()
    await page(source, query)
    assert.equal(source.calls[0]!.limit, limit)
  }
})

test('forged cursors are refused before any read', async () => {
  const source = reader([row(printer1)])
  const valid = { id: printer1, snapshotAt: now }
  for (const cursor of [
    '',
    '!',
    `${cursorFor(valid)}=`,
    Buffer.from('{').toString('base64url'),
    cursorFor(null),
    cursorFor([printer1, now]),
    cursorFor({ id: printer1 }),
    cursorFor({ ...valid, id: 'printer-1' }),
    cursorFor({ ...valid, snapshotAt: -1 }),
    cursorFor({ ...valid, snapshotAt: 1.5 }),
    cursorFor({ ...valid, snapshotAt: Number.MAX_SAFE_INTEGER + 1 }),
    cursorFor({ ...valid, snapshotAt: String(now) }),
  ])
    assert.deepEqual(
      await list(source, `cursor=${encodeURIComponent(cursor)}`),
      { error: 'invalid-request' },
      cursor,
    )
  assert.equal(source.calls.length, 0)
})

test('the cursor length limit is 512 characters', async () => {
  const padded = (bytes: number) => {
    const base = { id: printer1, snapshotAt: now, pad: '' }
    const pad = 'x'.repeat(bytes - JSON.stringify(base).length)
    return cursorFor({ ...base, pad })
  }
  const atLimit = padded(384)
  const overLimit = padded(385)
  assert.equal(atLimit.length, 512)
  assert.ok(overLimit.length > 512)

  const source = reader()
  await page(source, `cursor=${atLimit}`)
  assert.equal(source.calls[0]!.afterId, printer1)
  assert.deepEqual(await list(source, `cursor=${overLimit}`), {
    error: 'invalid-request',
  })
  assert.equal(source.calls.length, 1)
})

test('the lookahead row is neither published nor used to read alert rules', async () => {
  const errored = { state: state({ state: 'error' }) }
  const source = reader([
    row(printer1, errored),
    row(printer2, errored),
    row(printer3, { ...errored, farmId: farmB }),
  ])
  const ruleReads: string[][] = []
  const first = await listBulkPrinterStatus(
    principal(grant(farmA), grant(farmB)),
    source,
    new URLSearchParams('limit=2'),
    now,
    async (farmIds) => {
      ruleReads.push(farmIds)
      return [{ farmId: farmB, kind: 'error' }]
    },
  )
  assert.ok('data' in first && first.data)
  assert.deepEqual(
    first.data.map(({ printerId, alerts }) => [printerId, alerts.length]),
    [
      [printer1, 1],
      [printer2, 1],
    ],
  )
  assert.deepEqual(ruleReads, [[farmA]])

  // The next page keeps the first page's snapshot, not the later clock.
  await listBulkPrinterStatus(
    principal(),
    source,
    new URLSearchParams({ cursor: first.nextCursor! }),
    now + 60_000,
  )
  assert.equal(source.calls[1]!.afterId, printer2)
  assert.equal(source.calls[1]!.snapshotAt, now)
})

test('only printers:read grants shape the ownership filter of the read', async () => {
  const who = principal(
    grant(farmA),
    grant(farmA),
    grant(farmB, printer2),
    grant(farmB, printer2),
    grant(farmB, null, ['inventory:read']),
    grant(farmB, printer3, ['events:subscribe']),
  )
  const all = reader()
  await page(all, '', who)
  assert.deepEqual(all.calls[0], {
    farmIds: [farmA, farmB],
    farmWideFarmIds: [farmA],
    assignmentIds: [printer2],
    snapshotAt: now,
    limit: 51,
  })

  const filtered = reader()
  await page(filtered, `farmId=${farmB.toUpperCase()}`, who)
  assert.deepEqual(filtered.calls[0], {
    farmIds: [farmB],
    farmWideFarmIds: [],
    assignmentIds: [printer2],
    farmId: farmB,
    snapshotAt: now,
    limit: 51,
  })
})

test('a farm without a printers:read grant is not found and never read', async () => {
  const source = reader([row(printer1)])
  assert.deepEqual(await list(source, `farmId=${farmB}`), {
    error: 'not-found',
  })
  assert.deepEqual(
    await list(source, '', principal(grant(farmA, null, ['inventory:read']))),
    { error: 'not-found' },
  )
  assert.equal(source.calls.length, 0)
})
