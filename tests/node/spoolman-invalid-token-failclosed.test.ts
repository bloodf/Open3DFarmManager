import test from 'node:test'
import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readSpoolmanAuthorization } from '../../packages/connector/src/spoolman/credential.ts'
import { createFilamentRunAccounting } from '../../packages/connector/src/spoolman/filament-run.ts'
import { openFilamentRunJournal } from '../../packages/connector/src/control/filament-run-journal.ts'
import { createSpoolmanProvider } from '../../packages/connector/src/runtime/spoolman-provider.ts'
import { testSpoolmanConnection } from '../../packages/connector/src/provisioning/spoolman.ts'

// In-process only: every request goes to an injected counter, never a socket.
const ORIGIN = 'http://spoolman.invalid:7912'
const SECRET = 'synthetic-secret-9d4a'
const FARM = '00000000-0000-4000-8000-000000000001'
const SERVICE = '00000000-0000-4000-8000-000000000002'

const unsendable = [
  `${SECRET}\r\nx-injected: 1`,
  `${SECRET}\nsecond-line`,
  `${SECRET}\rsecond-line`,
  `${SECRET}\u0000tail`,
  `${SECRET}€`,
]

const directory = realpathSync(
  mkdtempSync(join(tmpdir(), 'spoolman-invalid-token-')),
)
test.after(() => rmSync(directory, { recursive: true, force: true }))

let files = 0
function credentialFile(record: object) {
  const path = join(directory, `credential-${++files}.json`)
  writeFileSync(path, JSON.stringify(record))
  chmodSync(path, 0o600)
  return path
}

type Fetch = typeof fetch
type Seen = { method: string; authorization: string | null }
function counter(status = 200, body = '[]') {
  const seen: Seen[] = []
  const fetch: Fetch = (async (_url: URL | string, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    seen.push({
      method: init?.method ?? 'GET',
      authorization: headers.get('authorization'),
    })
    return new Response(body, {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }) as Fetch
  return { fetch, seen }
}

function assertRefused(error: unknown) {
  assert.ok(error instanceof Error)
  assert.equal(error.message, 'Invalid Spoolman token')
  assert.equal(error.cause, undefined)
  const text = `${String(error)} ${String(error.stack)} ${JSON.stringify(error)}`
  assert.equal(text.includes(SECRET), false)
  return true
}

/** Wires debit accounting in the order the Connector runtime does. */
function wireAccounting(file: string, fetch: Fetch, name: string) {
  const journal = openFilamentRunJournal({ path: join(directory, name) })
  const authorization = readSpoolmanAuthorization(file, ORIGIN)
  return createFilamentRunAccounting({
    journal,
    origin: ORIGIN,
    ...(authorization ? { authorization } : {}),
    fetch,
  })
}

const run = (runId: string) => ({
  printerKey: 'printer-a',
  runId,
  endedAt: 1,
  outcome: 'completed' as const,
  usage: [{ tool: 'T0', grams: 12.5 }],
  spoolsAtStart: [{ tool: 'T0', spoolId: 7, source: 'assignment' as const }],
  spoolsAtEnd: [{ tool: 'T0', spoolId: 7, source: 'assignment' as const }],
})

test('the inventory reader refuses before any request or socket', () => {
  for (const [index, token] of unsendable.entries()) {
    const { fetch, seen } = counter()
    let sockets = 0
    const controller = new AbortController()
    assert.throws(
      () =>
        // A provider that starts would keep reconnecting; stop it at once.
        createSpoolmanProvider({
          config: {
            origin: ORIGIN,
            farmId: FARM,
            serviceId: SERVICE,
            limit: 200,
            credentialFile: credentialFile({ origin: ORIGIN, token }),
            assignmentsFile: join(directory, `assignments-${index}.json`),
          },
          signal: controller.signal,
          transport: {
            fetch,
            socket: () => {
              sockets++
              controller.abort()
              throw new Error('unexpected socket')
            },
          },
        }).close(),
      assertRefused,
    )
    controller.abort()
    assert.equal(seen.length, 0)
    assert.equal(sockets, 0)
  }
})

test('the connection test refuses before any request', async () => {
  for (const token of unsendable)
    for (const credential of [
      { token },
      // A Basic pair in the same record is not a fallback.
      { token, username: 'ana', password: 'outra' },
    ]) {
      const { fetch, seen } = counter()
      await assert.rejects(
        testSpoolmanConnection({ origin: ORIGIN, credential, fetch }),
        assertRefused,
      )
      assert.equal(seen.length, 0)
    }
})

test('filament debits refuse before any write and keep no claim', async () => {
  for (const [index, token] of unsendable.entries()) {
    const { fetch, seen } = counter()
    const name = `runs-invalid-${index}.json`
    for (const record of [
      { origin: ORIGIN, token },
      { origin: ORIGIN, token, username: 'ana', password: 'outra' },
    ])
      assert.throws(
        () => wireAccounting(credentialFile(record), fetch, name),
        assertRefused,
      )
    assert.equal(seen.length, 0)
    assert.equal(existsSync(join(directory, name)), false)
  }
})

test('valid and absent credentials keep their existing requests', async () => {
  const bearer = counter()
  const valid = wireAccounting(
    credentialFile({ origin: ORIGIN, token: SECRET }),
    bearer.fetch,
    'runs-valid.json',
  )
  const [applied] = await valid.completeRun(run('valid'))
  assert.equal(applied?.status, 'applied')
  assert.deepEqual(bearer.seen, [
    { method: 'PUT', authorization: `Bearer ${SECRET}` },
  ])

  // A token fetch trims to a sendable value stays a Bearer token.
  const trimmed = counter()
  assert.equal(
    await testSpoolmanConnection({
      origin: ORIGIN,
      credential: { token: `${SECRET}\n` },
      fetch: trimmed.fetch,
    }),
    'reachable',
  )
  assert.deepEqual(trimmed.seen, [
    { method: 'GET', authorization: `Bearer ${SECRET}` },
  ])

  // No configured credential remains an intentional anonymous request.
  const anonymous = counter()
  const none = wireAccounting(
    credentialFile({ origin: ORIGIN }),
    anonymous.fetch,
    'runs-none.json',
  )
  await none.completeRun(run('none'))
  assert.deepEqual(anonymous.seen, [{ method: 'PUT', authorization: null }])
})
