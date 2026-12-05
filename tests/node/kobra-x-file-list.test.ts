// SPDX-License-Identifier: AGPL-3.0-or-later
// Synthetic, reference-derived reports (nothing here was captured). Wire facts:
// bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
// src/kobracontrol/kobra.py. No LAN transport: the session is in-memory.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { provisionKobraXPrinter } from '../../packages/connector/src/control/printer-binding.ts'
import { createKobraXFacts } from '../../packages/connector/src/kobra-x/facts.ts'
import {
  listKobraXFiles,
  type KobraXFileConnect,
} from '../../packages/connector/src/kobra-x/file-list.ts'
import { createKobraXFiles } from '../../packages/connector/src/kobra-x/files.ts'
import {
  createKobraXRequests,
  parseKobraXReport,
} from '../../packages/connector/src/kobra-x/requests.ts'

type Published = {
  type: string
  action: string
  msgid: string
  data: Record<string, unknown>
}
type Reply = Record<string, unknown>
type Answer = (request: Published) => Reply[] | undefined

const DEVICE = { deviceId: 'synthetic-device', modelId: '20030' }

function kobraBinding(printerKey = 'synthetic') {
  return provisionKobraXPrinter(
    {
      assignment_id: randomUUID(),
      farm_id: randomUUID(),
      agent_id: randomUUID(),
      printer_key: printerKey,
    },
    {
      printerKey,
      host: '192.0.2.10',
      ...DEVICE,
      clientCertFile: '/synthetic/client.json',
      pinSha256: 'a'.repeat(64),
    },
  )
}

const certificate = {
  ok: true as const,
  cert: {
    version: 1 as const,
    format: 'pem' as const,
    subject: 'CN=AnycubicSlicer',
    commonName: 'AnycubicSlicer',
    notBefore: 0,
    notAfter: Number.MAX_SAFE_INTEGER,
    notBeforeIso: '1970-01-01T00:00:00.000Z',
    notAfterIso: '2100-01-01T00:00:00.000Z',
    fingerprintSha256: 'b'.repeat(64),
    certificatePem: 'synthetic-certificate',
    keyPem: 'synthetic-key',
  },
}

/** An in-memory printer behind the real request correlation and file parser. */
function printer(
  answer: Answer,
  options: { identity?: typeof DEVICE; resultTimeoutMs?: number } = {},
) {
  const published: Published[] = []
  const connects: Parameters<KobraXFileConnect>[0][] = []
  const certificateReads: string[] = []
  let closes = 0
  let disconnect: (() => void) | undefined
  const requests = createKobraXRequests({
    topic: (type) => `synthetic/${type}`,
    resultTimeoutMs: options.resultTimeoutMs ?? 5000,
    publish(_topic, payload) {
      const request = JSON.parse(payload) as Published
      published.push(request)
      const replies = answer(request)
      if (!replies) return
      setImmediate(() => {
        for (const reply of replies) {
          const report = parseKobraXReport(request.type, {
            type: request.type,
            action: request.action,
            msgid: request.msgid,
            state: 'done',
            code: 200,
            ...reply,
          })
          if (report) requests.handleReport(report)
        }
      })
    },
  })
  const files = createKobraXFiles({
    requests,
    facts: createKobraXFacts({
      upload: { address: '192.0.2.10', httpPort: 18910 },
    }),
    state: () => 'idle',
    address: '192.0.2.10',
    httpPort: 18910,
    token: 'synthetic',
    claim: () => () => {},
  })
  const connect: KobraXFileConnect = async (connectOptions) => {
    connects.push(connectOptions)
    disconnect = connectOptions.onDisconnect
    return {
      control: { files },
      identity: options.identity ?? DEVICE,
      async close() {
        closes++
      },
    }
  }
  return {
    connect,
    published,
    connects,
    certificateReads,
    closes: () => closes,
    disconnect: () => disconnect?.(),
    readCertificate: (path: string) => {
      certificateReads.push(path)
      return certificate
    },
    actions: () => published.map(({ action }) => action),
  }
}

const listing = (records: unknown[]): Answer =>
  function (request) {
    if (request.action === 'listLocal') return [{ data: { records } }]
    return undefined
  }

const details =
  (records: unknown[], byName: Record<string, Reply[] | undefined>): Answer =>
  (request) => {
    if (request.action === 'listLocal') return [{ data: { records } }]
    return byName[request.data.filename as string]
  }

function run(
  fixture: ReturnType<typeof printer>,
  input: {
    binding?: ReturnType<typeof kobraBinding>
    previews?: boolean
    signal?: AbortSignal
    authorized?: () => boolean
    detailsBudgetMs?: number
  } = {},
) {
  return listKobraXFiles({
    binding: input.binding ?? kobraBinding(),
    signal: input.signal ?? new AbortController().signal,
    authorized: input.authorized ?? (() => true),
    previews: input.previews ?? true,
    connect: fixture.connect,
    readCertificate: fixture.readCertificate,
    detailsBudgetMs: input.detailsBudgetMs ?? 1000,
  })
}

const READ_ACTIONS = new Set(['listLocal', 'fileDetails'])
function assertReadsOnly(fixture: ReturnType<typeof printer>) {
  for (const action of fixture.actions())
    assert.ok(READ_ACTIONS.has(action), `unexpected write ${action}`)
}

test('literal contract: list, correlated details, millisecond timestamps', async () => {
  const fixture = printer(
    details(
      [
        { filename: 'sample.3mf', size: 1234, timestamp: 1700000000 },
        { filename: 'sample.gcode', size: 500, timestamp: 1700000001 },
      ],
      {
        'sample.3mf': [
          {
            data: {
              filename: 'sample.3mf',
              file_details: { estimated_time_s: 3723, layer_count: 218 },
            },
          },
        ],
        // A reply naming another file cannot settle this read.
        'sample.gcode': [
          {
            data: {
              filename: 'sample.3mf',
              file_details: { estimated_time_s: 1, layer_count: 1 },
            },
          },
        ],
      },
    ),
  )
  const binding = kobraBinding()
  const signal = new AbortController().signal
  const files = await listKobraXFiles({
    binding,
    signal,
    authorized: () => true,
    previews: true,
    connect: fixture.connect,
    readCertificate: fixture.readCertificate,
    detailsBudgetMs: 200,
  })
  assert.deepEqual(files, [
    {
      name: 'sample.3mf',
      size: 1234,
      modified: 1700000,
      estimatedTime: 3723,
      layers: 218,
    },
    { name: 'sample.gcode', size: 500, modified: 1700000.001 },
  ])
  assert.deepEqual(
    fixture.published.map(({ type, action, data }) => ({ type, action, data })),
    [
      {
        type: 'file',
        action: 'listLocal',
        data: { page_num: 1, page_size: 200, path: '/' },
      },
      {
        type: 'file',
        action: 'fileDetails',
        data: { root: 'local', filename: 'sample.3mf' },
      },
      {
        type: 'file',
        action: 'fileDetails',
        data: { root: 'local', filename: 'sample.gcode' },
      },
    ],
  )
  assert.equal(fixture.connects.length, 1)
  const [options] = fixture.connects
  assert.equal(options?.address, '192.0.2.10')
  assert.equal(options?.printerKey, 'synthetic')
  assert.equal(options?.pinSha256, 'a'.repeat(64))
  assert.equal(options?.reconnectMs, 0)
  assert.ok(options?.signal instanceof AbortSignal)
  assert.notEqual(options.signal, signal)
  assert.equal(options.signal.aborted, true)
  assert.equal(signal.aborted, false)
  assert.deepEqual(options?.expectedIdentity, DEVICE)
  assert.deepEqual(options?.clientIdentity, {
    cert: 'synthetic-certificate',
    key: 'synthetic-key',
  })
  assert.equal(options?.reportIdentity, undefined)
  assert.deepEqual(fixture.certificateReads, ['/synthetic/client.json'])
  assert.equal(fixture.closes(), 1)
  assertReadsOnly(fixture)
})

for (const stage of ['setup', 'list'] as const) {
  test(`caller abort during ${stage} propagates through the wrapper and closes once`, async () => {
    const controller = new AbortController()
    const reason = new Error('caller cancelled file listing')
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const fixture = printer(() => {
      entered.resolve()
      return undefined
    })
    let suppliedSignal: AbortSignal | undefined
    let aborts = 0
    let transportCloses = 0
    const pending = listKobraXFiles({
      binding: kobraBinding(),
      signal: controller.signal,
      authorized: () => true,
      previews: true,
      readCertificate: fixture.readCertificate,
      connect: async (options) => {
        suppliedSignal = options.signal
        assert.ok(suppliedSignal)
        const onAbort = () => {
          aborts++
        }
        suppliedSignal.addEventListener('abort', onAbort)
        const session = await fixture.connect(options)
        if (stage === 'setup') {
          entered.resolve()
          await resume.promise
        }
        return {
          ...session,
          async close() {
            suppliedSignal?.removeEventListener('abort', onAbort)
            transportCloses++
            await session.close()
          },
        }
      },
    })
    const rejected = assert.rejects(pending)
    await entered.promise
    assert.ok(suppliedSignal)
    assert.notEqual(suppliedSignal, controller.signal)
    assert.equal(suppliedSignal.aborted, false)
    controller.abort(reason)
    assert.equal(suppliedSignal.aborted, true)
    assert.equal(suppliedSignal.reason, reason)
    assert.equal(aborts, 1)
    resume.resolve()
    await rejected
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.deepEqual(fixture.actions(), stage === 'setup' ? [] : ['listLocal'])
    assert.equal(fixture.connects.length, 1)
    assert.equal(fixture.closes(), 1)
    assert.equal(transportCloses, 1)
    assert.equal(aborts, 1)
    assertReadsOnly(fixture)
  })
}

test('previews false lists only, with no details read', async () => {
  const fixture = printer(
    listing([{ filename: 'only.gcode', size: 7, timestamp: 5000 }]),
  )
  const files = await run(fixture, { previews: false })
  assert.deepEqual(files, [{ name: 'only.gcode', size: 7, modified: 5 }])
  assert.deepEqual(fixture.actions(), ['listLocal'])
  assert.equal(fixture.closes(), 1)
})

test('overlong raw names are dropped, never truncated into another file', async () => {
  const exact = `${'a'.repeat(251)}.3mf`
  assert.equal(exact.length, 255)
  const overlong = `${exact}x`
  const alone = printer(listing([{ filename: overlong, size: 1 }]))
  assert.deepEqual(await run(alone, { previews: false }), [])
  // The real file is not made ambiguous by a raw name that would truncate to it.
  const both = printer(
    listing([
      { filename: overlong, size: 1 },
      { filename: exact, size: 2 },
    ]),
  )
  assert.deepEqual(await run(both, { previews: false }), [
    { name: exact, size: 2, modified: 0 },
  ])
})

test('invalid names are dropped and ambiguous duplicates omitted in order', async () => {
  const fixture = printer(
    listing([
      { filename: 'first.gcode', size: 1, timestamp: 1000 },
      { filename: '../escape.gcode', size: 1 },
      { filename: 'dir/nested.gcode', size: 1 },
      { filename: 'notes.txt', size: 1 },
      { filename: 'bad%20.gcode', size: 1 },
      { filename: 'dup.3mf', size: 1 },
      { filename: '', size: 1 },
      { filename: 42, size: 1 },
      { filename: 'second.3mf', size: 2, timestamp: 2000 },
      { filename: 'dup.3mf', size: 9 },
    ]),
  )
  assert.deepEqual(await run(fixture, { previews: false }), [
    { name: 'first.gcode', size: 1, modified: 1 },
    { name: 'second.3mf', size: 2, modified: 2 },
  ])
})

test('at most 200 unique names, preserving source order', async () => {
  const records = Array.from({ length: 260 }, (_, i) => ({
    filename: `part-${i}.gcode`,
    size: i,
  }))
  const files = await run(printer(listing(records)), { previews: false })
  assert.equal(files.length, 200)
  assert.deepEqual(
    files.map(({ name }) => name),
    records.slice(0, 200).map(({ filename }) => filename),
  )
})

test('unknown and zero metadata stay distinct; invalid values are omitted', async () => {
  const fixture = printer(
    details(
      [
        { filename: 'zero.gcode' },
        { filename: 'fraction.gcode', size: 3 },
        { filename: 'empty.gcode', size: 4 },
      ],
      {
        'zero.gcode': [
          {
            data: {
              filename: 'zero.gcode',
              file_details: { estimated_time_s: 0, layer_count: 0 },
            },
          },
        ],
        'fraction.gcode': [
          {
            data: {
              filename: 'fraction.gcode',
              file_details: {
                estimated_time_s: -5,
                layer_count: 1.5,
              },
            },
          },
        ],
        'empty.gcode': [
          { data: { filename: 'empty.gcode', file_details: {} } },
        ],
      },
    ),
  )
  assert.deepEqual(await run(fixture), [
    {
      name: 'zero.gcode',
      size: 0,
      modified: 0,
      estimatedTime: 0,
      layers: 0,
    },
    { name: 'fraction.gcode', size: 3, modified: 0 },
    { name: 'empty.gcode', size: 4, modified: 0 },
  ])
})

test('a non-confirmed details result stops enrichment and keeps the list', async () => {
  const fixture = printer(
    details(
      [
        { filename: 'one.gcode' },
        { filename: 'two.gcode' },
        { filename: 'three.gcode' },
      ],
      {
        'one.gcode': [
          {
            data: {
              filename: 'one.gcode',
              file_details: { layer_count: 10 },
            },
          },
        ],
        'two.gcode': [
          { state: 'failed', code: 10001, data: { filename: 'two.gcode' } },
        ],
        'three.gcode': [
          {
            data: {
              filename: 'three.gcode',
              file_details: { layer_count: 30 },
            },
          },
        ],
      },
    ),
  )
  assert.deepEqual(await run(fixture), [
    { name: 'one.gcode', size: 0, modified: 0, layers: 10 },
    { name: 'two.gcode', size: 0, modified: 0 },
    { name: 'three.gcode', size: 0, modified: 0 },
  ])
  assert.deepEqual(fixture.actions(), [
    'listLocal',
    'fileDetails',
    'fileDetails',
  ])
  assert.equal(fixture.closes(), 1)
})

test('one total enrichment budget, not one timeout per file', async () => {
  const records = Array.from({ length: 200 }, (_, i) => ({
    filename: `slow-${i}.gcode`,
  }))
  const fixture = printer(
    details(records, {
      'slow-0.gcode': [
        {
          data: {
            filename: 'slow-0.gcode',
            file_details: { estimated_time_s: 60 },
          },
        },
      ],
    }),
  )
  const started = performance.now()
  const files = await run(fixture, { detailsBudgetMs: 150 })
  const elapsed = performance.now() - started
  assert.ok(elapsed < 1500, `enrichment took ${elapsed} ms`)
  assert.equal(files.length, 200)
  assert.equal(files[0]?.estimatedTime, 60)
  assert.equal(files[1]?.estimatedTime, undefined)
  // The second read waited out the budget; nothing after it was sent.
  assert.deepEqual(fixture.actions(), [
    'listLocal',
    'fileDetails',
    'fileDetails',
  ])
  assert.equal(fixture.closes(), 1)
})

test('a disconnect stops enrichment but keeps a valid list', async () => {
  const fixture: ReturnType<typeof printer> = printer((request) => {
    if (request.action === 'listLocal')
      return [
        {
          data: { records: [{ filename: 'a.gcode' }, { filename: 'b.gcode' }] },
        },
      ]
    // The connection drops while the first details read is pending.
    setImmediate(() => fixture.disconnect())
    return undefined
  })
  const files = await run(fixture, { detailsBudgetMs: 2000 })
  assert.deepEqual(files, [
    { name: 'a.gcode', size: 0, modified: 0 },
    { name: 'b.gcode', size: 0, modified: 0 },
  ])
  assert.deepEqual(fixture.actions(), ['listLocal', 'fileDetails'])
  assert.equal(fixture.closes(), 1)
})

test('parent abort during enrichment fails the listing and closes', async () => {
  const controller = new AbortController()
  const fixture = printer((request) => {
    if (request.action === 'listLocal')
      return [{ data: { records: [{ filename: 'a.gcode' }] } }]
    setImmediate(() => controller.abort())
    return undefined
  })
  await assert.rejects(run(fixture, { signal: controller.signal }))
  assert.equal(fixture.closes(), 1)
})

test('revocation before a details send fails without sending it', async () => {
  let allowed = true
  const fixture = printer((request) => {
    if (request.action === 'listLocal') {
      // Revoked after the list was sent, before the reply arrives.
      allowed = false
      return [{ data: { records: [{ filename: 'a.gcode' }] } }]
    }
    return undefined
  })
  await assert.rejects(run(fixture, { authorized: () => allowed }))
  assert.deepEqual(fixture.actions(), ['listLocal'])
  assert.equal(fixture.closes(), 1)
})

test('unauthorized or aborted callers never read the certificate or connect', async () => {
  const unauthorized = printer(listing([]))
  await assert.rejects(run(unauthorized, { authorized: () => false }))
  const aborted = printer(listing([]))
  await assert.rejects(run(aborted, { signal: AbortSignal.abort() }))
  const throwing = printer(listing([]))
  await assert.rejects(
    run(throwing, {
      authorized: () => {
        throw new Error('revoked')
      },
    }),
  )
  for (const fixture of [unauthorized, aborted, throwing]) {
    assert.equal(fixture.connects.length, 0)
    assert.deepEqual(fixture.certificateReads, [])
    assert.deepEqual(fixture.published, [])
  }
})

test('a missing certificate refuses before connecting', async () => {
  const fixture = printer(listing([]))
  await assert.rejects(
    listKobraXFiles({
      binding: kobraBinding(),
      signal: new AbortController().signal,
      authorized: () => true,
      previews: false,
      connect: fixture.connect,
      readCertificate: () => ({ ok: false, reason: 'missing' }),
    }),
  )
  assert.equal(fixture.connects.length, 0)
})

test('an identity mismatch fails before any read and closes', async () => {
  const fixture = printer(listing([{ filename: 'a.gcode' }]), {
    identity: { deviceId: 'other-device', modelId: '20030' },
  })
  await assert.rejects(run(fixture))
  assert.deepEqual(fixture.published, [])
  assert.equal(fixture.closes(), 1)
})

test('an unanswered list fails, with no retry or reconnect, and closes', async () => {
  const fixture = printer(() => undefined, { resultTimeoutMs: 50 })
  await assert.rejects(run(fixture))
  assert.deepEqual(fixture.actions(), ['listLocal'])
  assert.equal(fixture.connects.length, 1)
  assert.equal(fixture.closes(), 1)
})

test('a printer-refused list fails and closes', async () => {
  const fixture = printer(() => [{ state: 'failed', code: 10002, data: {} }])
  await assert.rejects(run(fixture))
  assert.equal(fixture.closes(), 1)
})

test('a non-Kobra binding is refused before connecting', async () => {
  const fixture = printer(listing([]))
  await assert.rejects(
    listKobraXFiles({
      binding: {} as never,
      signal: new AbortController().signal,
      authorized: () => true,
      previews: false,
      connect: fixture.connect,
      readCertificate: fixture.readCertificate,
    }),
  )
  assert.equal(fixture.connects.length, 0)
})
