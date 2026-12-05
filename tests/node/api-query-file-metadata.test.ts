import { test } from 'node:test'
import assert from 'node:assert/strict'
import { answerApiQuery } from '../../packages/connector/src/runtime/api-query.ts'
import type { FileListTarget } from '../../packages/connector/src/runtime/file-list.ts'
import { randomUUID } from 'node:crypto'
import { provisionKobraXPrinter } from '../../packages/connector/src/control/printer-binding.ts'
import type { KobraXFileConnect } from '../../packages/connector/src/kobra-x/file-list.ts'
import {
  MAX_API_QUERY_RESULT_BYTES,
  type ApiQueryRequest,
} from '../../packages/farm-protocol/src/api-query.ts'

const query = (offset: number, limit: number): ApiQueryRequest => ({
  v: 1,
  t: 'connector.api-query',
  request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  assignment_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  kind: 'files',
  offset,
  limit,
})

type Page = {
  kind: string
  data: Array<{
    name: string
    sizeBytes: number
    modifiedAt: number
    estimatedSeconds?: number
  }>
  nextOffset: number | null
  error?: string
}

function moonraker(
  options: {
    count?: number
    name?: (i: number) => string
    estimate?: (path: string) => unknown
  } = {},
) {
  const { count = 200, name = (i: number) => `${i}.gcode` } = options
  const lists: string[] = []
  const metadata: string[] = []
  const signals: Array<AbortSignal | undefined> = []
  const target: FileListTarget = {
    backend: 'moonraker',
    client: {
      async request(method, params, signal) {
        signals.push(signal)
        signal?.throwIfAborted()
        if (method === 'server.files.list') {
          lists.push(method)
          return Array.from({ length: count }, (_, i) => ({
            path: name(i),
            size: i,
            modified: i,
          }))
        }
        assert.equal(method, 'server.files.metadata')
        const path = (params as { filename: string }).filename
        metadata.push(path)
        return options.estimate
          ? options.estimate(path)
          : { estimated_time: 60 }
      },
    },
  }
  return { target, lists, metadata, signals }
}

async function ask(
  target: FileListTarget,
  offset: number,
  limit: number,
  signal = new AbortController().signal,
) {
  const reply = await answerApiQuery(
    query(offset, limit),
    async () => ({ files: target }),
    signal,
  )
  assert.ok(Buffer.byteLength(reply.wire) <= MAX_API_QUERY_RESULT_BYTES)
  return JSON.parse(reply.wire) as Page
}

test('200 listed files fetch metadata only for the returned page', async () => {
  const mock = moonraker()
  const page = await ask(mock.target, 0, 10)
  assert.equal(mock.lists.length, 1)
  assert.equal(page.data.length, 10)
  assert.equal(page.nextOffset, 10)
  assert.equal(mock.metadata.length, 10)
  assert.deepEqual(
    mock.metadata.toSorted(),
    page.data.map(({ name }) => name).toSorted(),
  )
  assert.equal(page.data[0]?.name, '199.gcode')
  assert.deepEqual(page.data[0], {
    name: '199.gcode',
    sizeBytes: 199,
    modifiedAt: 199000,
    estimatedSeconds: 60,
  })
  assert.ok(page.data.every((file) => file.estimatedSeconds === 60))
})

test('later pages request metadata only for their own entries', async () => {
  const mock = moonraker()
  const first = await ask(mock.target, 0, 10)
  const firstCalls = mock.metadata.splice(0)
  const second = await ask(mock.target, first.nextOffset!, 10)
  assert.deepEqual(
    mock.metadata.toSorted(),
    second.data.map(({ name }) => name).toSorted(),
  )
  assert.equal(mock.metadata.length, 10)
  assert.equal(second.data[0]?.name, '189.gcode')
  assert.equal(second.nextOffset, 20)
  assert.equal(
    firstCalls.filter((name) => mock.metadata.includes(name)).length,
    0,
  )
  mock.metadata.length = 0
  const last = await ask(mock.target, 195, 10)
  assert.deepEqual(
    last.data.map(({ name }) => name),
    ['4.gcode', '3.gcode', '2.gcode', '1.gcode', '0.gcode'],
  )
  assert.equal(last.nextOffset, null)
  assert.equal(mock.metadata.length, 5)
})

test('only finite non-negative estimates are returned; failures keep the file', async () => {
  const mock = moonraker({
    estimate(path) {
      if (path === '199.gcode') return { estimated_time: 0 }
      if (path === '198.gcode') return { estimated_time: '90' }
      if (path === '197.gcode') return { estimated_time: -5 }
      if (path === '196.gcode') return { estimated_time: null }
      if (path === '195.gcode') return {}
      if (path === '194.gcode') throw Error('metadata refused')
      if (path === '193.gcode') return 'not an object'
      return { estimated_time: 12.5, thumbnails: 'ignored', slicer: 'x' }
    },
  })
  const page = await ask(mock.target, 0, 8)
  assert.equal(mock.metadata.length, 8)
  assert.deepEqual(page.data, [
    {
      name: '199.gcode',
      sizeBytes: 199,
      modifiedAt: 199000,
      estimatedSeconds: 0,
    },
    { name: '198.gcode', sizeBytes: 198, modifiedAt: 198000 },
    { name: '197.gcode', sizeBytes: 197, modifiedAt: 197000 },
    { name: '196.gcode', sizeBytes: 196, modifiedAt: 196000 },
    { name: '195.gcode', sizeBytes: 195, modifiedAt: 195000 },
    { name: '194.gcode', sizeBytes: 194, modifiedAt: 194000 },
    { name: '193.gcode', sizeBytes: 193, modifiedAt: 193000 },
    {
      name: '192.gcode',
      sizeBytes: 192,
      modifiedAt: 192000,
      estimatedSeconds: 12.5,
    },
  ])
  assert.equal(page.nextOffset, 8)
})

test('byte-shrunk pages bound metadata to the chosen window and paginate contiguously', async () => {
  const widest = 0.0000030914967548986594
  assert.equal(JSON.stringify(widest).length, 24)
  const mock = moonraker({
    name: (i) => `${String(i).padStart(3, '0')}-${'n'.repeat(180)}.gcode`,
    estimate: () => ({ estimated_time: widest }),
  })
  const seen: string[] = []
  let offset: number | null = 0
  let pages = 0
  while (offset !== null) {
    mock.metadata.length = 0
    const page = await ask(mock.target, offset, 100)
    pages++
    assert.ok(page.data.length > 0 && page.data.length < 100)
    assert.equal(mock.metadata.length, page.data.length)
    assert.deepEqual(
      mock.metadata.toSorted(),
      page.data.map(({ name }) => name).toSorted(),
    )
    assert.ok(page.data.every((file) => file.estimatedSeconds === widest))
    seen.push(...page.data.map(({ name }) => name))
    if (page.nextOffset !== null)
      assert.equal(page.nextOffset, offset + page.data.length)
    offset = page.nextOffset
  }
  assert.ok(pages > 2)
  assert.equal(seen.length, 200)
  assert.equal(new Set(seen).size, 200)
  assert.ok(seen[0]?.startsWith('199-'))
  assert.ok(seen[199]?.startsWith('000-'))
})

test('absent estimates do not widen the window chosen before metadata', async () => {
  const name = (i: number) =>
    `${String(i).padStart(3, '0')}-${'n'.repeat(180)}.gcode`
  const withEstimates = moonraker({ name })
  const without = moonraker({ name, estimate: () => ({}) })
  const a = await ask(withEstimates.target, 0, 100)
  const b = await ask(without.target, 0, 100)
  assert.equal(b.data.length, a.data.length)
  assert.equal(b.nextOffset, a.nextOffset)
  assert.equal(without.metadata.length, b.data.length)
})

test('cancellation stops the query without metadata outside the page', async () => {
  const aborted = new AbortController()
  aborted.abort()
  const idle = moonraker()
  const refused = await ask(idle.target, 0, 10, aborted.signal)
  assert.deepEqual(refused, { kind: 'error', error: 'connector-unavailable' })
  assert.equal(idle.lists.length + idle.metadata.length, 0)

  const controller = new AbortController()
  const mock = moonraker({
    estimate() {
      controller.abort()
      return { estimated_time: 1 }
    },
  })
  const page = await ask(mock.target, 20, 10, controller.signal)
  assert.deepEqual(page, { kind: 'error', error: 'connector-unavailable' })
  assert.ok(mock.metadata.length >= 1 && mock.metadata.length <= 10)
  assert.ok(
    mock.metadata.every((path) => {
      const i = Number.parseInt(path, 10)
      return i <= 179 && i >= 170
    }),
  )
  assert.ok(mock.signals.every((signal) => signal === controller.signal))
})

test('kobralink listing pages unchanged without estimates', async () => {
  let listCalls = 0
  const target = {
    backend: 'kobralink',
    binding: {},
    async client() {
      return {
        async listLibraryFiles() {
          listCalls++
          return Array.from({ length: 30 }, (_, i) => ({
            id: `f${i}`,
            filename: `${i}.gcode`,
            sizeBytes: i,
          }))
        },
        clearSession() {},
      }
    },
  } as unknown as FileListTarget
  const page = await ask(target, 5, 3)
  assert.equal(listCalls, 1)
  assert.deepEqual(page, {
    kind: 'files',
    data: [
      { name: '5.gcode', sizeBytes: 5, modifiedAt: 0 },
      { name: '6.gcode', sizeBytes: 6, modifiedAt: 0 },
      { name: '7.gcode', sizeBytes: 7, modifiedAt: 0 },
    ],
    nextOffset: 8,
  })
})

test('creality and anycubic stay unsupported', async () => {
  for (const backend of ['creality', 'anycubic'] as const) {
    const page = await ask({ backend } as FileListTarget, 0, 10)
    assert.deepEqual(page, { kind: 'error', error: 'unsupported' })
  }
})

test('kobra-x API listing reads the list only and keeps the page shape', async () => {
  const calls: string[] = []
  let closes = 0
  const connect: KobraXFileConnect = async (options) => {
    assert.equal(options.reconnectMs, 0)
    return {
      identity: { deviceId: 'synthetic-device', modelId: '20030' },
      async close() {
        closes++
      },
      control: {
        files: {
          async list(call) {
            calls.push('list')
            assert.equal(call?.beforeSend(), true)
            return {
              kind: 'confirmed',
              correlated: true,
              report: {
                type: 'file',
                action: 'listLocal',
                msgid: 'm',
                state: 'done',
                code: 200,
                data: {},
              },
              data: [
                {
                  filename: 'sample.3mf',
                  sizeBytes: 1234,
                  modifiedAtMs: 1700000000,
                },
                { filename: 'sample.gcode', sizeBytes: 500 },
              ],
            }
          },
          async details(filename) {
            calls.push(`details:${filename}`)
            return { kind: 'unanswered' }
          },
        },
      },
    }
  }
  const target: FileListTarget = {
    backend: 'kobra-x',
    binding: provisionKobraXPrinter(
      {
        assignment_id: randomUUID(),
        farm_id: randomUUID(),
        agent_id: randomUUID(),
        printer_key: 'synthetic',
      },
      {
        printerKey: 'synthetic',
        host: '192.0.2.10',
        modelId: '20030',
        deviceId: 'synthetic-device',
        clientCertFile: '/synthetic/client.json',
        pinSha256: 'a'.repeat(64),
      },
    ),
    connect,
    readCertificate: () => ({
      ok: true,
      cert: {
        version: 1,
        format: 'pem',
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
    }),
  }
  const page = await ask(target, 0, 10)
  // Previews stay off: no details fan-out, and no layer field on the API row.
  assert.deepEqual(calls, ['list'])
  assert.equal(closes, 1)
  assert.deepEqual(page, {
    kind: 'files',
    data: [
      { name: 'sample.3mf', sizeBytes: 1234, modifiedAt: 1700000000 },
      { name: 'sample.gcode', sizeBytes: 500, modifiedAt: 0 },
    ],
    nextOffset: null,
  })
})
