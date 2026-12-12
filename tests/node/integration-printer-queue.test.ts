import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import type { Sql } from 'postgres'
import { parse } from 'yaml'
import {
  HELD_TTL_MS,
  IntegrationJobsService,
  type IntegrationJobsStore,
  type JobRecord,
} from '../../apps/farm/server/services/integration-jobs.ts'
import { PostgresIntegrationJobs } from '../../apps/farm/server/storage/integration-jobs-postgres.ts'
import type {
  IntegrationAuth,
  IntegrationPrincipal,
} from '../../apps/farm/server/utils/integration-auth.ts'
import { authorizeIntegrationRequest } from '../../apps/farm/server/utils/integration-auth-http.ts'
import { IntegrationLimits } from '../../apps/farm/server/utils/integration-auth-limits.ts'
import { getPrinterHeldQueueRequest } from '../../apps/farm/server/utils/integration-jobs-http.ts'

const app = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const farm = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const printer = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const other = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const now = 1_700_000_000_000
const row = (id: string, createdAt = now - 1): JobRecord => ({
  id,
  appId: app,
  grantId: other,
  farmId: farm,
  printerAssignmentId: printer,
  idempotencyKey: id,
  requestHash: 'private',
  fileUrl: 'https://private.invalid/file',
  sha256: 'ab'.repeat(32),
  sizeBytes: 123,
  displayName: 'part.gcode',
  status: 'held',
  createdAt,
  updatedAt: createdAt,
})
const principal = (): IntegrationPrincipal => ({
  appId: app,
  scopes: ['jobs:read'],
  grants: [
    {
      id: other,
      appId: app,
      farmId: farm,
      printerAssignmentId: printer,
      scopes: ['jobs:read'],
      requiresApproval: true,
      createdAt: 1,
      disabledAt: null,
      disabledReason: null,
    },
  ],
})
function fixture() {
  const user = principal()
  const calls: unknown[][] = []
  let ticks = 0
  let failure: 'target' | 'list' | undefined
  const store: IntegrationJobsStore = {
    async target(id) {
      if (failure === 'target') throw new Error('private storage error')
      return id === printer ? { farmId: farm, agentId: other } : null
    },
    async listHeld(...args) {
      calls.push(args)
      if (failure === 'list') throw new Error('private storage error')
      return [
        row(app, now - HELD_TTL_MS + 1),
        {
          ...row(farm),
          libraryVersionId: other,
          plate: 2,
        },
        row(printer),
      ].slice(0, args[3])
    },
    async create() {
      throw new Error('read must never create')
    },
    async get() {
      throw new Error('read must never poll envelopes')
    },
  }
  const service = new IntegrationJobsService({
    store,
    now: () => {
      ticks++
      return now
    },
  })
  // Only token verification is stubbed; real route scope/target/grant policy runs.
  const auth = {
    async verify(token: string) {
      return token === 'fixture' ? user : null
    },
    store: {
      async activePrinterFarm(id: string) {
        return id === printer ? farm : null
      },
    },
  } as unknown as IntegrationAuth
  const limits = new IntegrationLimits(() => now)
  return {
    user,
    store,
    service,
    calls,
    ticks: () => ticks,
    fail(at: typeof failure) {
      failure = at
    },
    async request(query = '', id = printer) {
      const path = '/printers/' + id + '/queue'
      const request = new Request(
        'http://localhost/api/integrations/v1' + path + query,
        {
          headers: { authorization: 'Bearer fixture' },
        },
      )
      const authorized = await authorizeIntegrationRequest(
        request,
        path,
        () => auth,
        limits,
      )
      if (authorized instanceof Response) return authorized
      return getPrinterHeldQueueRequest(
        request,
        authorized.principal,
        id,
        service,
        authorized.headers,
      )
    },
  }
}
async function problem(response: Response, status: number, code: string) {
  assert.equal(response.status, status)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal((await response.json()).code, code)
}

test('approval queue bounds results, normalizes UUIDs, uses one clock and allows only public fields', async () => {
  const f = fixture()
  const response = await f.request('?limit=2', printer.toUpperCase())
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.ok(response.headers.has('ratelimit-limit'))
  const body = await response.json()
  assert.deepEqual(body, {
    printerId: printer,
    items: [
      {
        id: app,
        status: 'held',
        position: 0,
        displayName: 'part.gcode',
        sha256: 'ab'.repeat(32),
        sizeBytes: 123,
        createdAt: now - HELD_TTL_MS + 1,
        expiresAt: now + 1,
      },
      {
        id: farm,
        status: 'held',
        position: 1,
        displayName: 'part.gcode',
        sha256: 'ab'.repeat(32),
        sizeBytes: 123,
        libraryVersionId: other,
        plate: 2,
        createdAt: now - 1,
        expiresAt: now - 1 + HELD_TTL_MS,
      },
    ],
    truncated: true,
  })
  assert.deepEqual(f.calls, [[app, printer, now, 3]])
  assert.equal(f.ticks(), 1)
  const all = await f.request()
  assert.equal((await all.json()).truncated, false)
  assert.deepEqual(f.calls[1], [app, printer, now, 51])
  assert.equal((await f.request('?limit=100')).status, 200)
  assert.deepEqual(f.calls[2], [app, printer, now, 101])
})

test('middleware and service preserve scope, farm and printer boundaries', async () => {
  const f = fixture()
  f.user.scopes = ['printers:read']
  await problem(await f.request(), 403, 'insufficient-scope')
  f.user.scopes = ['jobs:read']
  await problem(await f.request('', 'invalid'), 404, 'not-found')
  await problem(await f.request('', other), 404, 'not-found')
  assert.deepEqual(await f.service.heldQueue(f.user, other, 1), {
    error: 'not-found',
  })
  f.user.grants = [{ ...f.user.grants[0]!, farmId: other }]
  await problem(await f.request(), 404, 'not-found')
  assert.deepEqual(await f.service.heldQueue(f.user, printer, 1), {
    error: 'not-found',
  })
  f.user.grants = [
    { ...f.user.grants[0]!, farmId: farm, scopes: ['printers:read'] },
  ]
  await problem(await f.request(), 404, 'not-found')
  f.user.grants = [
    { ...f.user.grants[0]!, scopes: ['jobs:read'], printerAssignmentId: other },
  ]
  await problem(await f.request(), 404, 'not-found')
  f.user.grants = [{ ...f.user.grants[0]!, printerAssignmentId: null }]
  assert.equal((await f.request()).status, 200)
  f.user.grants = []
  await problem(await f.request(), 404, 'not-found')
})

test('queue rejects unknown/repeated keys and malformed limits after authorization', async () => {
  const f = fixture()
  for (const query of [
    '?cursor=x',
    '?limit=1&limit=2',
    '?limit=',
    '?limit=0',
    '?limit=101',
    '?limit=01',
    '?limit=1.5',
    '?limit=-1',
    '?limit=1e1',
  ])
    await problem(await f.request(query), 400, 'invalid-request')
  assert.equal(f.calls.length, 0)
})

test('missing adapter and storage failures are unavailable, never successful empty queues', async () => {
  const f = fixture()
  f.fail('target')
  await problem(await f.request(), 503, 'service-unavailable')
  f.fail('list')
  await problem(await f.request(), 503, 'service-unavailable')
  f.fail(undefined)
  delete f.store.listHeld
  await problem(await f.request(), 503, 'service-unavailable')
  f.store.listHeld = async () => []
  assert.deepEqual(await (await f.request()).json(), {
    printerId: printer,
    items: [],
    truncated: false,
  })
})

test('Postgres adapter binds app, printer, strict expiry, stable order and lookahead without writes', async () => {
  type Fragment = { text: string; values: unknown[] }
  let captured: Fragment | undefined
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const fragment: Fragment = { text: '', values: [] }
    strings.forEach((part, index) => {
      fragment.text += part
      if (index === values.length) return
      const value = values[index]
      if (value && typeof value === 'object' && 'text' in value) {
        fragment.text += (value as Fragment).text
        fragment.values.push(...(value as Fragment).values)
      } else {
        fragment.text += '?'
        fragment.values.push(value)
      }
    })
    if (/SELECT/.test(fragment.text)) {
      captured = fragment
      return Promise.resolve([
        {
          ...row(app),
          libraryVersionId: null,
          plate: null,
          storageMode: null,
          resinProfile: null,
        },
      ])
    }
    return fragment
  }
  const store = new PostgresIntegrationJobs(tag as unknown as Sql)
  assert.deepEqual(await store.listHeld(app, printer, now, 3), [row(app)])
  assert.ok(captured)
  const sql = captured.text.replace(/\s+/g, ' ')
  assert.match(
    sql,
    /WHERE j.app_id = \?::uuid AND j.printer_assignment_id = \?::uuid AND j.status = 'held' AND j.created_at > \? ORDER BY j.created_at, j.id LIMIT \?$/,
  )
  assert.deepEqual(captured.values, [app, printer, now - HELD_TTL_MS, 3])
  assert.doesNotMatch(sql, /INSERT|UPDATE|DELETE/)
  for (const [appId, printerId, time, limit] of [
    [app, printer, now, 0],
    [app, printer, now, 102],
    [app, printer, now + 0.5, 2],
    ['bad', printer, now, 2],
  ] as const)
    await assert.rejects(
      store.listHeld(appId, printerId, time, limit),
      /Invalid held queue query/,
    )
})

test('OpenAPI declares bounded approval holds without changing its existing version', () => {
  const spec = parse(
    readFileSync(
      new URL('../../docs/api/openapi-v1.yaml', import.meta.url),
      'utf8',
    ),
  )
  const operation = spec.paths['/printers/{printerId}/queue'].get
  assert.equal(spec.info.version, '1.1.0')
  assert.deepEqual(operation.security, [{ clientCredentials: ['jobs:read'] }])
  assert.equal(
    operation.responses['200'].content['application/json'].schema.$ref,
    '#/components/schemas/HeldQueue',
  )
  const schema = spec.components.schemas.HeldQueueItem
  assert.equal(schema.additionalProperties, false)
  assert.deepEqual(
    Object.keys(schema.properties).sort(),
    [
      'id',
      'status',
      'position',
      'displayName',
      'sha256',
      'sizeBytes',
      'libraryVersionId',
      'plate',
      'createdAt',
      'expiresAt',
    ].sort(),
  )
})
