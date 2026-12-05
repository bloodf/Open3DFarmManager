import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import {
  uploadMoonrakerFile,
  MoonrakerUploadError,
} from '../../packages/connector/src/moonraker/upload.ts'

test('streams multipart and maps failures without exposing keys', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'moon-upload-'))
  const filePath = join(dir, 'file')
  await writeFile(filePath, 'G28\n')
  let status = 201
  let received = ''
  let origin = ''
  const server = createServer((req, res) => {
    assert.equal(req.url, '/server/files/upload')
    assert.equal(req.headers['x-api-key'], 'secret-key')
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      received += chunk
    })
    req.on('end', () => {
      if (status === 201) {
        res
          .writeHead(201, {
            'content-type': 'application/json',
            location: `${origin}/server/files/gcodes/test.gcode`,
          })
          .end(
            JSON.stringify({
              item: { path: 'test.gcode', root: 'gcodes', size: 4 },
              print_started: false,
              print_queued: false,
              action: 'create_file',
            }),
          )
      } else if (status) res.writeHead(status).end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  origin = `http://127.0.0.1:${address.port}`
  const input = {
    origin,
    filePath,
    name: 'test.gcode',
    apiKey: 'secret-key',
    signal: new AbortController().signal,
  }
  try {
    await uploadMoonrakerFile(input)
    assert.match(received, /name="root"\r\n\r\ngcodes/)
    assert.match(received, /filename="test.gcode"/)
    assert.match(received, /G28/)
    for (const [code, reason] of [
      [401, 'unauthorized'],
      [403, 'unauthorized'],
      [413, 'too-large'],
    ] as const) {
      status = code
      await assert.rejects(
        uploadMoonrakerFile(input),
        (error: unknown) =>
          error instanceof MoonrakerUploadError &&
          error.reason === reason &&
          !error.message.includes('secret-key'),
      )
    }
    status = 0
    const controller = new AbortController()
    const pending = uploadMoonrakerFile({ ...input, signal: controller.signal })
    setTimeout(() => controller.abort(), 50)
    await assert.rejects(
      pending,
      (error: unknown) =>
        error instanceof MoonrakerUploadError && error.reason === 'aborted',
    )
    await assert.rejects(
      uploadMoonrakerFile(input),
      (error: unknown) =>
        error instanceof MoonrakerUploadError && error.reason === 'timeout',
    )
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})

test('rejects a 2xx without a verified stored-file receipt', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'moon-upload-red-'))
  const filePath = join(dir, 'file')
  await writeFile(filePath, 'G28\n')
  let requests = 0
  let reply: [number, string] = [200, '']
  const server = createServer((req, res) => {
    requests++
    req.resume()
    req.on('end', () => res.writeHead(reply[0]).end(reply[1]))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const input = {
    origin: `http://127.0.0.1:${address.port}`,
    filePath,
    name: 'test.gcode',
    apiKey: 'secret-key',
    signal: new AbortController().signal,
  }
  try {
    for (const next of [
      [200, ''],
      [201, ''],
      [201, '{}'],
    ] as const) {
      reply = [...next]
      const before = requests
      await assert.rejects(
        uploadMoonrakerFile(input),
        (error: unknown) =>
          error instanceof MoonrakerUploadError &&
          error.reason === 'offline' &&
          !error.message.includes('secret-key'),
      )
      assert.equal(requests, before + 1)
    }
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})

type Handler = (req: IncomingMessage, res: ServerResponse, body: Buffer) => void

// Loopback-only fixture: reads the whole multipart body, then delegates.
async function fixture(t: import('node:test').TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'moon-upload-case-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const filePath = join(dir, 'file')
  const content = Buffer.from('G28\nG1 X1 ; ü\n')
  await writeFile(filePath, content)
  const state = {
    requests: 0,
    bodies: [] as Buffer[],
    handler: (() => {}) as Handler,
  }
  const server = createServer((req, res) => {
    state.requests++
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      state.bodies.push(body)
      state.handler(req, res, body)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  )
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`
  return {
    state,
    content,
    origin,
    input: (name: string, signal = new AbortController().signal) => ({
      origin,
      filePath,
      name,
      apiKey: 'secret-key',
      signal,
    }),
  }
}

async function parse(req: IncomingMessage, body: Buffer) {
  return new Response(new Uint8Array(body), {
    headers: { 'content-type': req.headers['content-type'] ?? '' },
  }).formData()
}

function receipt(path: string, size: number, extra: object = {}) {
  return JSON.stringify({
    item: {
      path,
      root: 'gcodes',
      size,
      modified: 1,
      uuid: 'u',
      permissions: 'rw',
    },
    print_started: false,
    print_queued: false,
    action: 'create_file',
    ...extra,
  })
}

function location(origin: string, path: string) {
  return `${origin}/server/files/gcodes/${path.split('/').map(encodeURIComponent).join('/')}`
}

const rejectsWith = (reason: string) => (error: unknown) =>
  error instanceof MoonrakerUploadError &&
  error.reason === reason &&
  !/secret-key|G28|moon-upload-case|item|gcodes\//.test(error.message)

test('canonical 201 receipt with checksum of streamed bytes resolves', async (t) => {
  const f = await fixture(t)
  const name = 'sub dir/50% ü.gcode'
  const stored = new Map<string, Buffer>()
  f.state.handler = async (req, res, body) => {
    const form = await parse(req, body)
    const file = form.get('file')
    assert.ok(file instanceof File)
    const bytes = Buffer.from(await file.arrayBuffer())
    assert.equal(form.get('root'), 'gcodes')
    assert.equal(form.has('print'), false)
    assert.deepEqual(
      [...form.keys()],
      form.has('path')
        ? ['root', 'path', 'file', 'checksum']
        : ['root', 'file', 'checksum'],
    )
    if (
      form.get('checksum') !== createHash('sha256').update(bytes).digest('hex')
    ) {
      res.writeHead(422).end()
      return
    }
    // Raw UTF-8 multipart filename, independent of the parser's name handling.
    const filename = /filename="([^"]*)"/.exec(body.toString('utf8'))?.[1] ?? ''
    assert.equal(filename.includes('/'), false)
    const path = form.has('path') ? `${form.get('path')}/${filename}` : filename
    stored.set(path, bytes)
    res
      .writeHead(201, { location: location(f.origin, path) })
      .end(receipt(path, bytes.byteLength))
  }
  await uploadMoonrakerFile(f.input(name))
  assert.deepEqual(stored.get(name), f.content)
  assert.equal(f.state.requests, 1)
  // Sanitized CR/LF/quote/backslash name is the effective receipt name.
  await uploadMoonrakerFile(f.input('a"b\\c\r\n.gcode'))
  assert.ok(stored.has('a_b_c__.gcode'))
  // Relative Location to the same file is accepted.
  f.state.handler = (_req, res) =>
    res
      .writeHead(201, { location: '/server/files/gcodes/plain.gcode' })
      .end(receipt('plain.gcode', f.content.byteLength))
  await uploadMoonrakerFile(f.input('plain.gcode'))
  assert.equal(f.state.requests, 3)
})

test('creates a missing upload directory through path and omits path for root files', async (t) => {
  const f = await fixture(t)
  const input = f.input('jobs/part.gcode')
  await writeFile(input.filePath, 'G28\n')
  const directories = new Set<string>()
  const stored = new Map<string, Buffer>()
  f.state.handler = async (req, res, body) => {
    const form = await parse(req, body)
    const file = form.get('file')
    assert.ok(file instanceof File)
    const bytes = Buffer.from(await file.arrayBuffer())
    const nested = f.state.requests === 1
    assert.equal(form.get('root'), 'gcodes')
    assert.equal(file.name, 'part.gcode')
    assert.equal(form.has('print'), false)
    assert.equal(form.has('path'), nested)
    assert.equal(form.get('path'), nested ? 'jobs' : null)
    assert.deepEqual(
      [...form.keys()],
      nested
        ? ['root', 'path', 'file', 'checksum']
        : ['root', 'file', 'checksum'],
    )
    assert.deepEqual(bytes, Buffer.from('G28\n'))
    assert.equal(
      form.get('checksum'),
      '8080cd1d636d28b227689516fdadfd2aaed94e57b113db13523a38b51d0d09e9',
    )
    const directory = form.get('path')
    if (typeof directory === 'string') directories.add(directory)
    const path = directory ? `${directory}/${file.name}` : file.name
    stored.set(path, bytes)
    res
      .writeHead(201, { location: location(f.origin, path) })
      .end(receipt(path, 4))
  }
  assert.equal(directories.size, 0)
  await uploadMoonrakerFile(input)
  assert.deepEqual([...directories], ['jobs'])
  assert.deepEqual(stored.get('jobs/part.gcode'), Buffer.from('G28\n'))
  await uploadMoonrakerFile({ ...input, name: 'part.gcode' })
  assert.deepEqual([...directories], ['jobs'])
  assert.deepEqual(stored.get('part.gcode'), Buffer.from('G28\n'))
  assert.equal(f.state.requests, 2)
})

test('server checksum mismatch, disk-full and oversize are errors, not success', async (t) => {
  const f = await fixture(t)
  for (const [code, reason] of [
    [422, 'offline'],
    [500, 'offline'],
    [507, 'offline'],
    [413, 'too-large'],
  ] as const) {
    f.state.handler = (_req, res) =>
      res.writeHead(code).end('{"error":"secret-key"}')
    await assert.rejects(
      uploadMoonrakerFile(f.input('x.gcode')),
      rejectsWith(reason),
    )
  }
  assert.equal(f.state.requests, 4)
})

test('invalid paths and pre-aborted signals never send a request', async (t) => {
  const f = await fixture(t)
  for (const name of [
    '',
    '/abs.gcode',
    '../x.gcode',
    'a/../x.gcode',
    'a/./x.gcode',
    'a//x.gcode',
    'dir/',
    'x\0.gcode',
    'x\x1b.gcode',
    '.',
    '..',
  ])
    await assert.rejects(
      uploadMoonrakerFile(f.input(name)),
      rejectsWith('offline'),
    )
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    uploadMoonrakerFile(f.input('x.gcode', controller.signal)),
    rejectsWith('aborted'),
  )
  assert.equal(f.state.requests, 0)
})

test('mismatched or malformed receipts reject once without retry', async (t) => {
  const f = await fixture(t)
  const size = f.content.byteLength
  const cases: [number, Record<string, string>, string | Buffer][] = [
    [
      200,
      { location: location(f.origin, 'x.gcode') },
      receipt('x.gcode', size),
    ],
    [204, {}, ''],
    [201, { location: location(f.origin, 'x.gcode') }, ''],
    [
      201,
      { location: location(f.origin, 'x.gcode') },
      JSON.stringify({ result: JSON.parse(receipt('x.gcode', size)) }),
    ],
    [
      201,
      { location: location(f.origin, 'x.gcode') },
      receipt('y.gcode', size),
    ],
    [
      201,
      { location: location(f.origin, 'x.gcode') },
      receipt('x.gcode', size + 1),
    ],
    [
      201,
      { location: location(f.origin, 'x.gcode') },
      receipt('x.gcode', String(size) as unknown as number),
    ],
    [
      201,
      { location: location(f.origin, 'x.gcode') },
      JSON.stringify({
        ...JSON.parse(receipt('x.gcode', size)),
        item: { path: 'x.gcode', root: 'config', size },
      }),
    ],
    [
      201,
      { location: location(f.origin, 'x.gcode') },
      receipt('x.gcode', size, { action: 'modify_file' }),
    ],
    [
      201,
      { location: location(f.origin, 'x.gcode') },
      receipt('x.gcode', size, { print_started: true }),
    ],
    [
      201,
      { location: location(f.origin, 'x.gcode') },
      receipt('x.gcode', size, { print_queued: true }),
    ],
    [201, {}, receipt('x.gcode', size)],
    [
      201,
      { location: location('http://127.0.0.2:1', 'x.gcode') },
      receipt('x.gcode', size),
    ],
    [
      201,
      { location: location(f.origin, 'y.gcode') },
      receipt('x.gcode', size),
    ],
    [
      201,
      { location: `${location(f.origin, 'x.gcode')}?a=1` },
      receipt('x.gcode', size),
    ],
    [
      201,
      { location: `${f.origin}/server/files/gcodes/d/../x.gcode` },
      receipt('x.gcode', size),
    ],
    [
      201,
      { location: `${f.origin}/server/files/config/x.gcode` },
      receipt('x.gcode', size),
    ],
    [
      201,
      { location: `${f.origin}/server/files/gcodes/%E0.gcode` },
      receipt('x.gcode', size),
    ],
    [
      201,
      { location: location(f.origin, 'x.gcode') },
      Buffer.from([0x7b, 0xff, 0x7d]),
    ],
    [201, { location: location(f.origin, 'x.gcode') }, '{"item":'],
    [
      201,
      { location: location(f.origin, 'x.gcode') },
      receipt('x.gcode', size).padEnd(64 * 1024 + 1, ' '),
    ],
  ]
  for (const [code, headers, body] of cases) {
    f.state.handler = (_req, res) => res.writeHead(code, headers).end(body)
    const before = f.state.requests
    await assert.rejects(
      uploadMoonrakerFile(f.input('x.gcode')),
      rejectsWith('offline'),
    )
    assert.equal(f.state.requests, before + 1)
  }
  // Percent-encoded path is decoded once: %2525 is a literal "%25", not "%".
  f.state.handler = (_req, res) =>
    res
      .writeHead(201, {
        location: `${f.origin}/server/files/gcodes/50%2525.gcode`,
      })
      .end(receipt('50%.gcode', size))
  await assert.rejects(
    uploadMoonrakerFile(f.input('50%.gcode')),
    rejectsWith('offline'),
  )
})

for (const flags of [{ print_started: 'true' }, { print_queued: 1 }])
  test(`malformed print flag ${JSON.stringify(flags)} rejects once`, async (t) => {
    const f = await fixture(t)
    f.state.handler = (_req, res) =>
      res
        .writeHead(201, { location: location(f.origin, 'x.gcode') })
        .end(receipt('x.gcode', f.content.byteLength, flags))
    await assert.rejects(
      uploadMoonrakerFile(f.input('x.gcode')),
      rejectsWith('offline'),
    )
    assert.equal(f.state.requests, 1)
  })

test('post-body drop and truncated 201 stay unknown after the server kept bytes', async (t) => {
  const f = await fixture(t)
  f.state.handler = (req) => req.socket.destroy()
  await assert.rejects(
    uploadMoonrakerFile(f.input('x.gcode')),
    rejectsWith('offline'),
  )
  f.state.handler = (_req, res) => {
    res.writeHead(201, {
      'content-length': '500',
      location: location(f.origin, 'x.gcode'),
    })
    res.write(receipt('x.gcode', f.content.byteLength).slice(0, 10))
    setTimeout(() => res.socket?.destroy(), 20)
  }
  await assert.rejects(
    uploadMoonrakerFile(f.input('x.gcode')),
    rejectsWith('offline'),
  )
  // The fixture already holds the complete file bytes for both attempts.
  assert.equal(f.state.requests, 2)
  for (const body of f.state.bodies) assert.ok(body.includes(f.content))
})

// Transport stub: proves helper control flow only, not network timing.
test('timeout before any body byte is consumed (stubbed transport)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'moon-upload-stub-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const filePath = join(dir, 'file')
  await writeFile(filePath, 'G28\n')
  const delays: number[] = []
  t.mock.method(AbortSignal, 'timeout', (delay: number) => {
    delays.push(delay)
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 20)
    return controller.signal
  })
  const bodies: Readable[] = []
  t.mock.method(
    globalThis,
    'fetch',
    (_url: string, init: { body: Readable; signal: AbortSignal }) => {
      bodies.push(init.body)
      return new Promise<Response>((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason))
      })
    },
  )
  await assert.rejects(
    uploadMoonrakerFile({
      origin: 'http://stub.invalid',
      filePath,
      name: 'x.gcode',
      apiKey: 'secret-key',
      signal: new AbortController().signal,
    }),
    rejectsWith('timeout'),
  )
  assert.deepEqual(delays, [30_000])
  assert.equal(bodies.length, 1)
  assert.equal(bodies[0]?.readableDidRead, false)
  assert.equal(bodies[0]?.destroyed, true)
})

test('caller abort while the receipt is pending reports aborted', async (t) => {
  const f = await fixture(t)
  const controller = new AbortController()
  f.state.handler = (_req, res) => {
    res.writeHead(201, { location: location(f.origin, 'x.gcode') })
    res.write('{')
    setTimeout(() => controller.abort(), 20)
  }
  await assert.rejects(
    uploadMoonrakerFile(f.input('x.gcode', controller.signal)),
    rejectsWith('aborted'),
  )
  assert.equal(f.state.requests, 1)
  assert.ok(f.state.bodies[0]?.includes(f.content))
})
