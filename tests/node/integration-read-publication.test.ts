import assert from 'node:assert/strict'
import test from 'node:test'
import { readIntegrationApiQuery } from '../../apps/farm/server/utils/integration-api-query.ts'
import {
  IntegrationAuth,
  type IntegrationPrinterRow,
} from '../../apps/farm/server/utils/integration-auth.ts'
import {
  hashClientSecret,
  type IntegrationGrant,
} from '../../apps/farm/server/services/integration-apps.ts'
import { apiQueryScopes } from '../../packages/farm-protocol/src/api-query.ts'

const printerId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const farmId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const agentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

async function fixture(kind: 'files' | 'macros') {
  let now = 1000
  let active = true
  let failure = false
  let readFailure = false
  let expireOnRead = false
  let abortOnRead = false
  let row: IntegrationPrinterRow | null = {
    id: printerId,
    farmId,
    agentId,
    printerKey: 'printer',
    assignedAt: 1,
    sandbox: true,
    state: { private: 'hidden' },
    observedAt: null,
    displayName: 'private',
  }
  const scope = apiQueryScopes[kind]
  let grants: IntegrationGrant[] = [
    {
      id: 'grant',
      appId: 'app',
      farmId,
      printerAssignmentId: printerId,
      scopes: [scope],
      requiresApproval: false,
      createdAt: 0,
      disabledAt: null,
      disabledReason: null,
    },
  ]
  const credential = {
    id: 'credential',
    appId: 'app',
    clientId: 'client',
    secretHash: hashClientSecret('secret'),
    createdAt: 0,
    revokedAt: null,
  }
  const store = {
    async findActiveCredential() {
      if (failure) throw new Error('storage failure')
      return active ? credential : null
    },
    async effectiveGrants() {
      return grants
    },
    async activePrinterFarm() {
      return row?.farmId ?? null
    },
    async readPrinter() {
      if (readFailure) throw new Error('assignment storage failure')
      if (expireOnRead) now = 2000
      if (abortOnRead) controller.abort()
      return row
    },
  }
  const auth = new IntegrationAuth(
    store,
    { key: Buffer.alloc(32, 1), ttl: 1 },
    () => now,
  )
  const issued = await auth.issue('client', 'secret', [scope])
  assert.ok(typeof issued !== 'string')
  const principal = await auth.verify(issued.access_token)
  assert.ok(principal)
  const controller = new AbortController()
  const request = new Request(
    `https://example.test/printers/${printerId}/${kind}`,
    {
      headers: { authorization: `Bearer ${issued.access_token}` },
      signal: controller.signal,
    },
  )
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let entered = () => {}
  const waiting = new Promise<void>((resolve) => {
    entered = resolve
  })
  let calls = 0
  let remoteError = false
  const result = readIntegrationApiQuery({
    request,
    principal,
    auth,
    store,
    printerId,
    kind,
    inbox: {
      async queryAgentInbox() {
        calls++
        entered()
        await held
        if (remoteError) return { kind: 'error', error: 'unsupported' }
        return kind === 'files'
          ? {
              kind: 'files',
              data: [{ name: 'part.gcode', sizeBytes: 12, modifiedAt: 34 }],
              nextOffset: 1,
            }
          : { kind: 'macros', data: [{ name: 'PARK' }], nextOffset: 1 }
      },
    },
  })
  await waiting
  return {
    result,
    release,
    calls: () => calls,
    revokeGrant() {
      grants = []
    },
    revokeCredential() {
      active = false
    },
    expire() {
      now = 2000
    },
    fail() {
      failure = true
    },
    failAssignment() {
      readFailure = true
    },
    expireDuringRead() {
      expireOnRead = true
    },
    abortDuringRead() {
      abortOnRead = true
    },
    changeCredentialApp() {
      credential.appId = 'other-app'
    },
    abort() {
      controller.abort()
    },
    remove() {
      row = null
    },
    change(change: Partial<IntegrationPrinterRow>) {
      assert.ok(row)
      Object.assign(row, change)
    },
    replace() {
      assert.ok(row)
      row = { ...row, assignedAt: 2 }
    },
    mutatePrincipal() {
      principal.grants = []
    },
    mutateHeader() {
      request.headers.set('authorization', 'Bearer invalid')
    },
    remoteError() {
      remoteError = true
    },
  }
}

for (const kind of ['files', 'macros'] as const) {
  test(`${kind}: unchanged original authority publishes exact page and cursor`, async () => {
    const f = await fixture(kind)
    f.mutatePrincipal()
    f.mutateHeader()
    f.release()
    const response = await f.result
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await response.json(), {
      data:
        kind === 'files'
          ? [{ name: 'part.gcode', sizeBytes: 12, modifiedAt: 34 }]
          : [{ name: 'PARK' }],
      nextCursor: Buffer.from(`${printerId}:${kind}:1`).toString('base64url'),
    })
    assert.equal(f.calls(), 1)
  })
  for (const action of [
    'revokeGrant',
    'revokeCredential',
    'expire',
    'fail',
    'failAssignment',
    'expireDuringRead',
    'abortDuringRead',
    'changeCredentialApp',
    'abort',
    'remove',
    'replace',
  ] as const) {
    for (const error of [false, true]) {
      test(`${kind}: ${action} discards held ${error ? 'remote error' : 'data'}`, async () => {
        const f = await fixture(kind)
        if (error) f.remoteError()
        f[action]()
        f.release()
        const response = await f.result
        assert.ok(response.status >= 400)
        const body = await response.json()
        assert.equal('data' in body, false)
        assert.notEqual(body.code, 'unsupported')
        assert.equal(f.calls(), 1)
      })
    }
  }
  for (const change of [
    { farmId: agentId },
    { agentId: farmId },
    { printerKey: 'replacement' },
    { id: farmId },
    { sandbox: false },
  ]) {
    test(`${kind}: assignment identity change ${JSON.stringify(change)} discards data`, async () => {
      const f = await fixture(kind)
      f.change(change)
      f.release()
      const response = await f.result
      assert.equal(response.status, 404)
      assert.equal('data' in (await response.json()), false)
      assert.equal(f.calls(), 1)
    })
  }
}

// Exercise the JavaScript boundary: callers without the required auth runtime
// must not be able to use the inbox even when their supplied principal admits it.
test('missing production authority fails closed before inbox delivery', async () => {
  let calls = 0
  const response = await Reflect.apply(readIntegrationApiQuery, undefined, [
    {
      request: new Request(
        'https://example.test/printers/' + printerId + '/files',
        {
          headers: { authorization: 'Bearer captured' },
        },
      ),
      printerId,
      kind: 'files',
      principal: {
        appId: 'app',
        scopes: ['files:read'],
        grants: [
          {
            id: 'grant',
            appId: 'app',
            farmId,
            printerAssignmentId: printerId,
            scopes: ['files:read'],
            requiresApproval: false,
            createdAt: 0,
            disabledAt: null,
            disabledReason: null,
          },
        ],
      },
      store: {
        async readPrinter() {
          return {
            id: printerId,
            farmId,
            agentId,
            printerKey: 'printer',
            sandbox: true,
            state: null,
            observedAt: null,
          }
        },
      },
      inbox: {
        async queryAgentInbox() {
          calls++
          throw new Error('must not query')
        },
      },
    },
  ])
  assert.equal(response.status, 401)
  assert.equal((await response.json()).code, 'invalid-token')
  assert.equal(calls, 0)
})
