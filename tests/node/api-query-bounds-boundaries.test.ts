import { IntegrationAuth } from '../../apps/farm/server/utils/integration-auth.ts'
import { hashClientSecret } from '../../apps/farm/server/services/integration-apps.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readIntegrationApiQuery } from '../../apps/farm/server/utils/integration-api-query.ts'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'
import {
  apiQueryScopes,
  type ApiQueryInput,
  type ApiQueryKind,
} from '../../packages/farm-protocol/src/api-query.ts'

const farmId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const otherFarmId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const agentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const printerId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const otherPrinterId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

const kinds = ['files', 'macros'] as const

function grant(
  scope: IntegrationPrincipal['scopes'][number],
  farm = farmId,
  printerAssignmentId: string | null = printerId,
): IntegrationPrincipal['grants'][number] {
  return {
    id: 'grant',
    appId: 'app',
    farmId: farm,
    printerAssignmentId,
    scopes: [scope],
    requiresApproval: false,
    createdAt: 0,
    disabledAt: null,
    disabledReason: null,
  }
}

function fixture(kind: ApiQueryKind = 'files') {
  const scope = apiQueryScopes[kind]
  const reads: string[] = []
  const queries: { farm: string; agent: string; input: ApiQueryInput }[] = []
  const state: {
    printerId: string
    kind: ApiQueryKind
    nextOffset: number | null
    principal: IntegrationPrincipal
  } = {
    printerId,
    kind,
    nextOffset: null,
    principal: {
      appId: 'app',
      scopes: [scope],
      grants: [grant(scope)],
    },
  }
  const store = {
    async readPrinter(id: string) {
      reads.push(id)
      return {
        id,
        farmId,
        agentId,
        printerKey: 'printer',
        sandbox: true,
        state: null,
        observedAt: null,
      }
    },
  }
  const authorityGrants = state.principal.grants.slice()
  const auth = new IntegrationAuth(
    {
      ...store,
      async findActiveCredential() {
        return {
          id: 'credential',
          appId: 'app',
          clientId: 'client',
          secretHash: hashClientSecret('secret'),
          createdAt: 0,
          revokedAt: null,
        }
      },
      async effectiveGrants() {
        return authorityGrants
      },
      async activePrinterFarm() {
        return farmId
      },
    },
    { key: Buffer.alloc(32, 1), ttl: 60 },
  )
  const request = async (query = '') => {
    const issued = await auth.issue('client', 'secret', undefined)
    assert.ok(typeof issued !== 'string')
    const response = await readIntegrationApiQuery({
      request: new Request(
        `https://example.test/printers/${state.printerId}/${state.kind}${query}`,
        { headers: { authorization: `Bearer ${issued.access_token}` } },
      ),
      principal: state.principal,
      printerId: state.printerId,
      kind: state.kind,
      store,
      auth,
      inbox: {
        async queryAgentInbox(farm, agent, input) {
          queries.push({ farm, agent, input })
          return {
            kind: state.kind === 'macros' ? 'macros' : 'files',
            nextOffset: state.nextOffset,
            data: [],
          }
        },
      },
    })
    const body = (await response.json()) as {
      code?: string
      nextCursor?: string | null
    }
    return { status: response.status, body }
  }
  return { state, reads, queries, request }
}

const encode = (value: string) => Buffer.from(value).toString('base64url')
const cursorFor = (offset: number | string, kind = 'files', id = printerId) =>
  encode(`${id}:${kind}:${offset}`)

async function assertRefused(
  f: ReturnType<typeof fixture>,
  query: string,
  status = 400,
  code = 'invalid-request',
) {
  const response = await f.request(query)
  assert.equal(response.status, status, query)
  assert.equal(response.body.code, code, query)
  assert.deepEqual(f.reads, [], query)
  assert.deepEqual(f.queries, [], query)
}

test('limit defaults to 50 and forwards the inclusive bounds 1 and 100', async () => {
  for (const kind of kinds) {
    const f = fixture(kind)
    for (const query of ['', '?limit=1', '?limit=100'])
      assert.equal((await f.request(query)).status, 200, query)
    assert.deepEqual(
      f.queries.map((query) => query.input),
      [50, 1, 100].map((limit) => ({
        assignment_id: printerId,
        kind,
        offset: 0,
        limit,
      })),
    )
  }
})

test('malformed or oversized limits are refused before any lookup', async () => {
  const f = fixture()
  for (const value of [
    '',
    '-1',
    '+1',
    '%2B1',
    '%201',
    '1%20',
    '1%0A',
    '1%00',
    '1.0',
    '1.5',
    '1e1',
    '0x10',
    '1_0',
    '1,2',
    'NaN',
    'Infinity',
    '%D9%A1',
    '%EF%BC%91',
    '000',
    '101',
    '9007199254740993',
    '9'.repeat(400),
  ])
    await assertRefused(f, '?limit=' + value)
})

test('repeated limit or cursor is ambiguous even when the values agree', async () => {
  const f = fixture()
  const cursor = cursorFor(1)
  for (const query of [
    '?limit=5&limit=5',
    '?limit=5&limit=',
    '?limit=&limit=5',
    '?limit=5&l%69mit=100',
    `?cursor=${cursor}&cursor=${cursor}`,
    `?cursor=${cursor}&cursor=`,
    `?cursor=&cursor=${cursor}`,
    `?cursor=${cursor}&curs%6Fr=${cursorFor(2)}`,
  ])
    await assertRefused(f, query)
})

test('canonical cursors resume at offsets 1 through 199', async () => {
  const f = fixture()
  for (const offset of [1, 199])
    assert.equal(
      (await f.request(`?limit=100&cursor=${cursorFor(offset)}`)).status,
      200,
    )
  assert.deepEqual(
    f.queries.map((query) => query.input),
    [1, 199].map((offset) => ({
      assignment_id: printerId,
      kind: 'files',
      offset,
      limit: 100,
    })),
  )
})

test('cursors with out-of-range or non-canonical offsets are refused', async () => {
  const f = fixture()
  for (const offset of [
    '0',
    '-1',
    '200',
    '9007199254740993',
    '',
    '01',
    '+1',
    ' 1',
    '1 ',
    '1\n',
    '1.0',
    '1.5',
    '1e1',
    '0x10',
    'NaN',
    '1:2',
  ])
    await assertRefused(f, '?cursor=' + cursorFor(offset))
})

test('cursors with another identity or a non-canonical encoding are refused', async () => {
  const f = fixture()
  const valid = cursorFor(1)
  // Flipping an unused trailing bit leaves the decoded bytes unchanged.
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  assert.notEqual(valid.length % 4, 0)
  const alias =
    valid.slice(0, -1) + alphabet[alphabet.indexOf(valid.at(-1)!) ^ 1]
  assert.deepEqual(
    Buffer.from(alias, 'base64url'),
    Buffer.from(valid, 'base64url'),
  )
  for (const cursor of [
    '',
    alias,
    valid + '=',
    valid + '%3D',
    valid + 'A',
    valid + '%20',
    valid.slice(0, -2),
    'A'.repeat(512),
    'A'.repeat(513),
    cursorFor(1, 'files', otherPrinterId),
    cursorFor(1, 'files', printerId.toUpperCase()),
    cursorFor(1, 'macros'),
    cursorFor(1, 'dispatch'),
    encode(`${printerId}|files|1`),
    encode('1'),
  ])
    await assertRefused(f, '?cursor=' + cursor)
})

test('an emitted cursor stays bound to its printer and kind', async () => {
  const f = fixture()
  f.state.printerId = printerId.toUpperCase()
  f.state.nextOffset = 7
  const { body } = await f.request()
  assert.equal(body.nextCursor, cursorFor(7))
  assert.equal((await f.request('?cursor=' + body.nextCursor)).status, 200)
  assert.deepEqual(f.reads, [printerId, printerId, printerId, printerId])
  assert.deepEqual(f.queries[1]!.input, {
    assignment_id: printerId,
    kind: 'files',
    offset: 7,
    limit: 50,
  })

  for (const change of ['printer', 'kind']) {
    const other = fixture(change === 'kind' ? 'macros' : 'files')
    if (change === 'printer') {
      other.state.printerId = otherPrinterId
      other.state.principal = {
        ...other.state.principal,
        grants: [grant('files:read', farmId, null)],
      }
    }
    await assertRefused(other, '?cursor=' + body.nextCursor)
  }
})

test('extra query parameters cannot redirect the farm, printer or page', async () => {
  const f = fixture()
  const query =
    `?farmId=${otherFarmId}&printerId=${otherPrinterId}` +
    `&assignment_id=${otherPrinterId}&agentId=${otherPrinterId}` +
    '&kind=macros&scope=control%3Aextended&offset=150' +
    '&Limit=100&limit%5B%5D=100&cursor%5B%5D=' +
    cursorFor(9)
  assert.equal((await f.request(query)).status, 200)
  assert.deepEqual(f.reads, [printerId, printerId])
  assert.deepEqual(f.queries, [
    {
      farm: farmId,
      agent: agentId,
      input: { assignment_id: printerId, kind: 'files', offset: 0, limit: 50 },
    },
  ])
})

test('query values cannot widen farm, printer or application scope', async () => {
  for (const kind of kinds) {
    const scope = apiQueryScopes[kind]
    const otherScope = apiQueryScopes[kind === 'files' ? 'macros' : 'files']
    const hostile = `?farmId=${farmId}&printerId=${printerId}&scope=${scope}`

    // A grant for another farm or printer, or for another scope, is not enough.
    for (const grants of [
      [],
      [grant(scope, otherFarmId, null)],
      [grant(scope, otherFarmId, printerId)],
      [grant(scope, farmId, otherPrinterId)],
      [grant(otherScope, farmId, null)],
    ]) {
      const f = fixture(kind)
      f.state.principal = { ...f.state.principal, grants }
      const response = await f.request(hostile)
      assert.equal(response.status, 404)
      assert.equal(response.body.code, 'not-found')
      assert.deepEqual(f.queries, [])
    }

    const f = fixture(kind)
    f.state.principal = { ...f.state.principal, scopes: [otherScope] }
    await assertRefused(f, hostile, 403, 'insufficient-scope')
  }
})

test('a printer path that is not exactly a UUID is refused before any lookup', async () => {
  for (const id of [
    '',
    'printer',
    printerId + '0',
    printerId + '\n',
    ' ' + printerId,
    `${printerId},${otherPrinterId}`,
  ]) {
    const f = fixture()
    f.state.printerId = id
    await assertRefused(f, '', 404, 'not-found')
  }
})
