import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readAgentRuntimeConfig } from '../../packages/connector/src/config/runtime.ts'
import {
  answerApiQuery,
  createApiQueryReader,
} from '../../packages/connector/src/runtime/api-query.ts'
import { moonrakerQueryClient } from '../../packages/connector/src/runtime/api-query-moonraker.ts'
import type { ApiQueryRequest } from '../../packages/farm-protocol/src/api-query.ts'

const origin = 'http://192.0.2.10:7125'
const assignment = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const limits = {
  maxMessageBytes: 4096,
  connectTimeoutMs: 1000,
  requestTimeoutMs: 1000,
  staleAfterMs: 1000,
  reconnectMinMs: 1000,
  reconnectMaxMs: 1000,
}

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'moonraker-metadata-'))
  t.after(() => rmSync(directory, { recursive: true }))
  const key = join(directory, 'key.json')
  writeFileSync(key, JSON.stringify({ origin, apiKey: 'synthetic-test-key' }), {
    mode: 0o600,
  })
  const path = join(directory, 'runtime.json')
  const credential = {
    agent_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    farm_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  }
  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      collection: {
        version: 1,
        allowedOrigins: [origin],
        printers: [{ printerKey: 'test-printer', origin, apiKeyFile: key }],
        limits,
      },
      assignments: [
        {
          assignment_id: assignment,
          ...credential,
          printer_key: 'test-printer',
          moonraker_origin: origin,
        },
      ],
      telemetry: {
        endpoint: 'https://telemetry.example/api/connector/telemetry',
        audience: 'connector-audience',
        timeoutMs: 1000,
        retryMinMs: 100,
        retryMaxMs: 100,
        idleMs: 100,
      },
    }),
    { mode: 0o600 },
  )
  const read = createApiQueryReader(
    readAgentRuntimeConfig(path, credential),
    directory,
  )
  return async (
    offset = 0,
    limit = 1,
    signal = new AbortController().signal,
  ) => {
    const query: ApiQueryRequest = {
      v: 1,
      t: 'connector.api-query',
      request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      assignment_id: assignment,
      kind: 'files',
      offset,
      limit,
    }
    return JSON.parse((await answerApiQuery(query, read, signal)).wire)
  }
}

function fetchFixture(
  t: TestContext,
  metadata: (name: string, signal: AbortSignal) => Response,
) {
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: URL, init: RequestInit) => {
    assert.equal(input.origin, origin)
    assert.equal(init.method ?? 'GET', 'GET')
    assert.equal(init.body, undefined)
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert.equal(
      new Headers(init.headers).get('X-Api-Key'),
      'synthetic-test-key',
    )
    assert.ok(init.signal)
    init.signal.throwIfAborted()
    requests.push(input.pathname + input.search)
    if (input.pathname === '/server/files/list') {
      assert.equal(input.search, '?root=gcodes')
      return Response.json({
        result: [
          { path: 'outside.gcode', size: 1, modified: 1 },
          { path: 'pasta/peça & x+#?.gcode', size: 2, modified: 2 },
          { path: 'latest.gcode', size: 3, modified: 3 },
        ],
      })
    }
    assert.equal(input.pathname, '/server/files/metadata')
    assert.deepEqual([...input.searchParams.keys()], ['filename'])
    const name = input.searchParams.get('filename')
    assert.ok(name)
    return metadata(name, init.signal)
  })
  return requests
}

test('production reader maps only selected page metadata through authenticated encoded GET', async (t) => {
  const ask = fixture(t)
  const requests = fetchFixture(t, (name) => {
    assert.equal(name, 'pasta/peça & x+#?.gcode')
    return Response.json({ result: { estimated_time: 42 } })
  })
  assert.deepEqual(await ask(1), {
    kind: 'files',
    data: [
      {
        name: 'pasta/peça & x+#?.gcode',
        sizeBytes: 2,
        modifiedAt: 2000,
        estimatedSeconds: 42,
      },
    ],
    nextOffset: 2,
  })
  assert.deepEqual(requests, [
    '/server/files/list?root=gcodes',
    '/server/files/metadata?filename=pasta%2Fpe%C3%A7a+%26+x%2B%23%3F.gcode',
  ])
})

test('zero, malformed, absent and refused production metadata retain listed row', async (t) => {
  const ask = fixture(t)
  const results = [
    Response.json({ result: { estimated_time: 0 } }),
    Response.json({ result: { estimated_time: '42' } }),
    Response.json({ result: { estimated_time: -1 } }),
    Response.json({ result: { estimated_time: null } }),
    new Response('{invalid json'),
    Response.json({ result: {} }),
    new Response('refused', { status: 403 }),
  ]
  let response = Response.json({ result: {} })
  const requests = fetchFixture(t, () => response)
  for (const [i, value] of results.entries()) {
    response = value
    assert.deepEqual(await ask(), {
      kind: 'files',
      data: [
        {
          name: 'latest.gcode',
          sizeBytes: 3,
          modifiedAt: 3000,
          ...(i === 0 ? { estimatedSeconds: 0 } : {}),
        },
      ],
      nextOffset: 1,
    })
  }
  assert.deepEqual(
    requests,
    Array.from({ length: results.length }, () => [
      '/server/files/list?root=gcodes',
      '/server/files/metadata?filename=latest.gcode',
    ]).flat(),
  )
})

test('production page abort propagates to metadata and stops further requests', async (t) => {
  const ask = fixture(t)
  const controller = new AbortController()
  const requests = fetchFixture(t, (_name, signal) => {
    controller.abort()
    assert.equal(signal.aborted, true)
    signal.throwIfAborted()
    throw Error('unreachable')
  })
  assert.deepEqual(await ask(1, 1, controller.signal), {
    kind: 'error',
    error: 'connector-unavailable',
  })
  assert.equal(requests.length, 2)
  assert.deepEqual(await ask(0, 1, controller.signal), {
    kind: 'error',
    error: 'connector-unavailable',
  })
  assert.equal(requests.length, 2)
})

test('adapter refuses invalid filenames and methods before fetch', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    throw Error('unexpected fetch')
  })
  const client = moonrakerQueryClient(origin, limits)
  for (const filename of [
    '',
    '../secret',
    '/absolute',
    'a//b',
    'a%2Fb',
    'https://other/file',
    'a\\b',
    'a\n',
  ]) {
    await assert.rejects(
      client.request('server.files.metadata', { filename }),
      /Unsupported Moonraker query/,
    )
  }
  await assert.rejects(
    client.request('server.files.metadata'),
    /Unsupported Moonraker query/,
  )
  for (const method of [
    'printer.gcode.script',
    'server.files.delete_file',
    'http://other/',
  ]) {
    await assert.rejects(
      client.request(method, { filename: 'valid.gcode' }),
      /Unsupported Moonraker query/,
    )
  }
  assert.equal(fetch.mock.callCount(), 0)
})
