import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { integrationPolicy } from '../../apps/farm/server/utils/integration-auth-http.ts'
import { validateIntegrationPrinterFileRequest } from '../../apps/farm/server/utils/integration-printer-file-validation-http.ts'
import type {
  IntegrationPrincipal,
  IntegrationPrinterRow,
} from '../../apps/farm/server/utils/integration-auth.ts'

const id = '11111111-1111-4111-8111-111111111111'
const farmId = '22222222-2222-4222-8222-222222222222'
const printer: IntegrationPrinterRow = {
  id,
  farmId,
  printerKey: 'printer',
  sandbox: false,
  state: null,
  observedAt: null,
}
const principal: IntegrationPrincipal = {
  appId: id,
  scopes: ['files:read'],
  grants: [
    {
      id,
      appId: id,
      farmId,
      createdAt: 0,
      disabledAt: null,
      disabledReason: null,
      printerAssignmentId: id,
      scopes: ['files:read'],
      requiresApproval: false,
    },
  ],
}
const reader = { readPrinter: async () => printer }
const valid = {
  path: 'parts/part.gcode',
  sizeBytes: 123,
  sha256: 'A'.repeat(64),
}
const call = (body: unknown, actor = principal, target = reader) =>
  validateIntegrationPrinterFileRequest(
    new Request('http://localhost', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    actor,
    id,
    target,
  )

test('validates metadata without claiming a transfer', async () => {
  const response = await call(valid)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    valid: true,
    file: {
      ...valid,
      sha256: 'a'.repeat(64),
      extension: '.gcode',
      autoStart: false,
      storeOnly: true,
    },
  })
})
test('requires a grant for the target printer and scope', async () => {
  assert.equal((await call(valid, { ...principal, grants: [] })).status, 404)
  assert.equal(
    (
      await call(valid, principal, {
        readPrinter: async () => ({ ...printer, farmId: id }),
      })
    ).status,
    404,
  )
})
test('rejects unsafe metadata and client overrides', async () => {
  for (const body of [
    null,
    [],
    { ...valid, path: '../bad.gcode' },
    { ...valid, sizeBytes: 268435457 },
    { ...valid, maxBytes: 999999999 },
    { ...valid, autoStart: true },
    { ...valid, storeOnly: false },
    { ...valid, sha256: 'bad' },
    { ...valid, autoStart: 'false' },
  ]) {
    assert.equal((await call(body)).status, 400)
  }
})
test('rejects malformed and oversized JSON', async () => {
  for (const [body, status] of [
    ['{', 400],
    [' '.repeat(16385), 413],
  ] as const) {
    const response = await validateIntegrationPrinterFileRequest(
      new Request('http://localhost', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      }),
      principal,
      id,
      reader,
    )
    assert.equal(response.status, status)
  }
})

test('maps the validation route to files:read', () => {
  assert.deepEqual(
    integrationPolicy(`/printers/${id}/files/validate`, 'POST')?.scopes,
    ['files:read'],
  )
  assert.equal(
    integrationPolicy(`/printers/${id}/files/validate`, 'GET'),
    undefined,
  )
})

test('denies grants with the wrong scope or printer', async () => {
  const grant = principal.grants[0]!
  assert.equal(
    (
      await call(valid, {
        ...principal,
        grants: [{ ...grant, scopes: ['printers:read'] }],
      })
    ).status,
    404,
  )
  assert.equal(
    (
      await call(valid, {
        ...principal,
        grants: [{ ...grant, printerAssignmentId: farmId }],
      })
    ).status,
    404,
  )
})

test('checks media type, encoding and exact body and file limits', async () => {
  const request = (body: string, headers: HeadersInit) =>
    validateIntegrationPrinterFileRequest(
      new Request('http://localhost', { method: 'POST', headers, body }),
      principal,
      id,
      reader,
    )
  assert.equal(
    (await request(JSON.stringify(valid), { 'content-type': 'text/plain' }))
      .status,
    415,
  )
  assert.equal(
    (
      await request(JSON.stringify(valid), {
        'content-type': 'application/json',
        'content-encoding': 'gzip',
      })
    ).status,
    415,
  )
  assert.equal(
    (
      await request(JSON.stringify(valid), {
        'content-type': 'Application/JSON; charset=utf-8',
      })
    ).status,
    200,
  )
  const body = JSON.stringify(valid)
  assert.equal(
    (await request(body.padEnd(16384), { 'content-type': 'application/json' }))
      .status,
    200,
  )
  assert.equal(
    (await request(body.padEnd(16385), { 'content-type': 'application/json' }))
      .status,
    413,
  )
  assert.equal((await call({ ...valid, sizeBytes: 268435456 })).status, 200)
  assert.equal((await call({ ...valid, sizeBytes: 268435457 })).status, 400)
})

test('handles invalid printer IDs and reader failures', async () => {
  const request = () =>
    new Request('http://localhost', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(valid),
    })
  assert.equal(
    (
      await validateIntegrationPrinterFileRequest(
        request(),
        principal,
        'invalid',
        reader,
      )
    ).status,
    404,
  )
  assert.equal(
    (
      await validateIntegrationPrinterFileRequest(request(), principal, id, {
        readPrinter: async () => {
          throw new Error('unavailable')
        },
      })
    ).status,
    503,
  )
})
