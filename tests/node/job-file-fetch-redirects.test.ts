import { test } from 'node:test'
import dns from 'node:dns/promises'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

test('refuses redirects to loopback with the generic refusal code', async (t) => {
  t.mock.method(dns, 'lookup', async () => [
    { address: '127.0.0.1', family: 4 },
  ])
  const directory = await mkdtemp(join(tmpdir(), 'job-file-redirect-'))
  const server = createServer({ cert, key }, (_req, res) => {
    res.writeHead(302, { location: 'https://127.0.0.1:1/private' })
    res.end()
  })

  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    await assert.rejects(
      fetchJobFile({
        job: {
          file_url: `https://localhost:${address.port}/file`,
          sha256: '0'.repeat(64),
          size_bytes: 0,
          display_name: 'test.gcode',
        },
        target: { backend: 'moonraker', origin: 'http://127.0.0.1:1' },
        directory,
        signal: new AbortController().signal,
        trustedControlPlaneOrigin: `https://localhost:${address.port}`,
        ca: cert,
        authorize: () => true,
        async start() {},
      }),
      (error: unknown) =>
        error instanceof JobFileError && error.reason === 'download-refused',
    )
  } finally {
    t.mock.restoreAll()
    server.closeAllConnections()
    try {
      if (server.listening)
        await new Promise<void>((resolve) => server.close(() => resolve()))
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
})

// No server or CA is needed: these must be refused before opening a socket.
test('refuses initial nonpublic literals and mixed DNS answers', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'job-file-policy-'))
  const input = {
    job: {
      file_url: 'https://files.example/file',
      sha256: '0'.repeat(64),
      size_bytes: 0,
      display_name: 'test.gcode',
    },
    target: { backend: 'moonraker' as const, origin: 'http://127.0.0.1:1' },
    directory,
    signal: new AbortController().signal,
    authorize: () => true,
    async start() {
      assert.fail('refused downloads must not start')
    },
  }
  const refused = (error: unknown) =>
    error instanceof JobFileError && error.reason === 'download-refused'
  try {
    for (const host of [
      '127.0.0.1',
      '10.0.0.1',
      '169.254.169.254',
      '100.64.0.1',
      '172.16.0.1',
      '192.168.0.1',
      '198.18.0.1',
      '0.0.0.0',
      '[::]',
      '[::1]',
      '[0:0:0:0:0:0:0:1]',
      '[fc00::1]',
      '[fe80::1]',
      '[::ffff:7f00:1]',
      '[::ffff:a00:1]',
      '[::ffff:192.168.1.1]',
      '[64:ff9b::a9fe:a9fe]',
      '[64:ff9b:1::1]',
      '[2002:7f00:1::]',
    ]) {
      await assert.rejects(
        fetchJobFile({
          ...input,
          job: { ...input.job, file_url: `https://${host}/file` },
        }),
        refused,
        host,
      )
    }
    const resolver = t.mock.method(dns, 'lookup', async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '::ffff:a9fe:a9fe', family: 6 },
    ])
    await assert.rejects(fetchJobFile(input), refused)
    assert.equal(resolver.mock.callCount(), 1)
  } finally {
    t.mock.restoreAll()
    await rm(directory, { recursive: true, force: true })
  }
})
