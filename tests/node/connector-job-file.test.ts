import { test } from 'node:test'
import dns from 'node:dns/promises'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, mkdtemp, readdir, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer as createHttpsServer } from 'node:https'
import { createServer as createHttpServer } from 'node:http'
import { once } from 'node:events'
import {
  fetchJobFile,
  JobFileError,
} from '../../packages/connector/src/runtime/job-file-fetch.ts'

const cert = await readFile(
  new URL('../fixtures/bambu-ftps/cert.pem', import.meta.url),
)
const key = await readFile(
  new URL('../fixtures/bambu-ftps/key.pem', import.meta.url),
)

test('verifies before upload, starts after upload, and removes staged files', async (t) => {
  const data = Buffer.from('G28\n')
  let body = data
  let uploads = 0
  let rejectUpload = false
  const events: string[] = []
  let mode: 'normal' | 'redirect' | 'timeout' | 'chunked' = 'normal'
  const source = createHttpsServer({ cert, key }, (_req, res) => {
    if (mode === 'redirect') {
      res.writeHead(302, { location: 'http://127.0.0.1:1/' })
      res.end()
      return
    }
    if (mode === 'timeout') return
    if (mode === 'chunked') {
      res.write(body)
      res.end()
      return
    }
    res.end(body)
  })
  const printer = createHttpServer((req, res) => {
    uploads++
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const requestBody = Buffer.concat(chunks)
      const fileHeader = requestBody.indexOf(
        'Content-Type: application/octet-stream\r\n\r\n',
      )
      assert.notEqual(fileHeader, -1)
      const fileStart =
        fileHeader +
        Buffer.byteLength('Content-Type: application/octet-stream\r\n\r\n')
      const boundary = req.headers['content-type']?.split('boundary=')[1]
      assert.ok(boundary)
      const fileEnd = requestBody.indexOf(`\r\n--${boundary}`, fileStart)
      assert.notEqual(fileEnd, -1)
      const uploaded = requestBody.subarray(fileStart, fileEnd)
      assert.deepEqual(uploaded, data)
      const checksum = createHash('sha256').update(uploaded).digest('hex')
      assert.ok(
        requestBody.includes(
          `name="checksum"\r\n\r\n${checksum}\r\n--${boundary}--\r\n`,
        ),
      )
      events.push('upload')
      if (rejectUpload) {
        res.writeHead(500)
        res.end()
        return
      }
      res.writeHead(201, {
        'content-type': 'application/json',
        location: `/server/files/gcodes/${encodeURIComponent('test.gcode')}`,
      })
      res.end(
        JSON.stringify({
          item: {
            root: 'gcodes',
            path: 'test.gcode',
            size: uploaded.byteLength,
          },
          action: 'create_file',
          print_started: false,
          print_queued: false,
        }),
      )
    })
  })
  source.listen(0, '127.0.0.1')
  printer.listen(0, '127.0.0.1')
  await Promise.all([once(source, 'listening'), once(printer, 'listening')])
  const sourceAddress = source.address()
  const printerAddress = printer.address()
  assert(sourceAddress && typeof sourceAddress !== 'string')
  assert(printerAddress && typeof printerAddress !== 'string')
  const directory = await mkdtemp(join(tmpdir(), 'job-file-test-'))
  const input = {
    job: {
      file_url: `https://localhost:${sourceAddress.port}/file`,
      sha256: createHash('sha256').update(data).digest('hex'),
      size_bytes: data.length,
      display_name: 'test.gcode',
    },
    target: {
      backend: 'moonraker' as const,
      origin: `http://127.0.0.1:${printerAddress.port}`,
    },
    directory,
    trustedControlPlaneOrigin: `https://localhost:${sourceAddress.port}`,
    ca: cert,
    signal: new AbortController().signal,
    authorize: () => true,
    async start() {
      events.push('start')
    },
  }
  try {
    // The second DNS answer must never be consulted by HTTPS after validation.
    let resolutions = 0
    const resolver = t.mock.method(dns, 'lookup', async () => {
      if (++resolutions > 1) throw new Error('DNS rebound')
      return [{ address: '127.0.0.1', family: 4 }]
    })
    await fetchJobFile(input)
    assert.equal(resolver.mock.callCount(), 1)
    resolver.mock.mockImplementation(async () => [
      { address: '127.0.0.1', family: 4 },
    ])
    assert.deepEqual(events, ['upload', 'start'])
    assert.deepEqual(await readdir(directory), [])
    body = Buffer.from('bad!')
    await assert.rejects(
      fetchJobFile(input),
      (error: unknown) =>
        error instanceof JobFileError && error.reason === 'checksum-mismatch',
    )
    body = Buffer.from('oversized')
    await assert.rejects(
      fetchJobFile(input),
      (error: unknown) =>
        error instanceof JobFileError && error.reason === 'too-large',
    )
    await assert.rejects(
      fetchJobFile({ ...input, target: { backend: 'anycubic' } }),
      (error: unknown) =>
        error instanceof JobFileError && error.reason === 'unsupported',
    )
    mode = 'chunked'
    await assert.rejects(
      fetchJobFile(input),
      (error: unknown) =>
        error instanceof JobFileError && error.reason === 'too-large',
    )
    mode = 'redirect'
    await assert.rejects(
      fetchJobFile(input),
      (error: unknown) =>
        error instanceof JobFileError && error.reason === 'download-failed',
    )
    mode = 'timeout'
    await assert.rejects(fetchJobFile({ ...input, timeoutMs: 50 }))
    mode = 'normal'
    body = data
    rejectUpload = true
    await assert.rejects(fetchJobFile(input))
    assert.equal(uploads, 2)
    assert.deepEqual(events, ['upload', 'start', 'upload'])
    assert.deepEqual(await readdir(directory), [])
  } finally {
    t.mock.restoreAll()
    source.closeAllConnections()
    printer.closeAllConnections()
    await Promise.all([
      new Promise<void>((resolve) => source.close(() => resolve())),
      new Promise<void>((resolve) => printer.close(() => resolve())),
    ])
    await rmdir(directory)
  }
})
