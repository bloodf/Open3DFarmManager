import { test, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readRuntimeCredential } from '../../packages/connector/src/config/credential.ts'
import { readAgentRuntimeConfig } from '../../packages/connector/src/config/runtime.ts'
import { loadOrCreateIdentity } from '../../packages/connector/src/identity/store.ts'
import { collectLocalTelemetry } from '../../packages/connector/src/runtime/collect.ts'
import {
  assertUnscopedCollection,
  openScopedTelemetryQueue,
} from '../../packages/connector/src/runtime/queue-scope.ts'

/** The single signal every untrusted scope receipt produces. */
const REVIEW = 'Queue scope requires operator review'
const RECEIPT = 'scope.json'
const PENDING = 'scope.pending'

const printerState = (observedAt: number) => ({
  printerKey: 'p1',
  state: 'idle' as const,
  progress: 0,
  observedAt,
})

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'open3d-queue-scope-')))
  const data = join(dir, 'data')
  const identity = loadOrCreateIdentity(data)
  const farm = randomUUID()
  const agent = randomUUID()
  const first = randomUUID()
  const second = randomUUID()
  const credentialPath = join(dir, 'credential.json')
  writeFileSync(
    credentialPath,
    JSON.stringify({
      version: 1,
      expected_fingerprint: identity.fingerprint,
      approval: {
        status: 'approved',
        agent_id: agent,
        farm_id: farm,
        device_token: 'aaa.bbb.ccc',
        expires_at: Date.now() + 60_000,
      },
    }),
    { mode: 0o600 },
  )
  const credential = readRuntimeCredential(
    credentialPath,
    identity.fingerprint,
    Date.now(),
  )
  const assignment = (id: string, key: string, port: number) => ({
    assignment_id: id,
    farm_id: farm,
    agent_id: agent,
    printer_key: key,
    moonraker_origin: `http://127.0.0.1:${port}`,
  })
  const configPath = join(dir, 'snapshot.json')
  const write = (assignments: readonly unknown[]) =>
    writeFileSync(
      configPath,
      JSON.stringify({
        version: 1,
        collection: {
          version: 1,
          allowedOrigins: ['http://127.0.0.1:7125', 'http://127.0.0.1:7126'],
          printers: [
            { printerKey: 'p1', origin: 'http://127.0.0.1:7125' },
            { printerKey: 'p2', origin: 'http://127.0.0.1:7126' },
          ],
          limits: { staleAfterMs: 5000 },
        },
        assignments,
        telemetry: {
          endpoint: 'https://127.0.0.1:8443/api/connector/telemetry',
          audience: 'agent-fixture',
        },
      }),
      { mode: 0o600 },
    )
  const paired = [assignment(first, 'p1', 7125), assignment(second, 'p2', 7126)]
  write(paired)
  return {
    dir,
    data,
    credential,
    configPath,
    paired,
    write,
    config: () => readAgentRuntimeConfig(configPath, credential),
    open: (directory: string) =>
      openScopedTelemetryQueue({
        dataDirectory: data,
        telemetryDirectory: directory,
        config: readAgentRuntimeConfig(configPath, credential),
        credential,
        now: Date.now(),
      }),
    receipt: (directory: string) =>
      JSON.parse(readFileSync(join(directory, RECEIPT), 'utf8')) as Record<
        string,
        unknown
      >,
    replaceReceipt: (
      directory: string,
      receipt: Record<string, unknown>,
    ): void => {
      writeFileSync(join(directory, RECEIPT), JSON.stringify(receipt), {
        mode: 0o600,
      })
    },
  }
}

test('the standalone collection refuses a scoped queue receipt', () => {
  const f = fixture()
  try {
    const standalone = join(f.dir, 'standalone')
    mkdirSync(standalone, { mode: 0o700 })
    writeFileSync(join(standalone, RECEIPT), '{}', { mode: 0o600 })
    expect(() => assertUnscopedCollection(standalone)).toThrow(
      'Standalone collection cannot use a scoped queue',
    )
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})

test('the standalone collection refuses an interrupted scope marker', () => {
  const f = fixture()
  try {
    const standalone = join(f.dir, 'standalone')
    mkdirSync(standalone, { mode: 0o700 })
    writeFileSync(join(standalone, PENDING), 'partial', { mode: 0o600 })
    expect(() => assertUnscopedCollection(standalone)).toThrow(
      'Standalone collection cannot use a scoped queue',
    )
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})

test('the standalone collection accepts a directory that carries no scope file', () => {
  const f = fixture()
  try {
    const standalone = join(f.dir, 'standalone')
    mkdirSync(standalone, { mode: 0o700 })
    writeFileSync(join(standalone, 'telemetry.jsonl'), '', { mode: 0o600 })
    expect(() => assertUnscopedCollection(standalone)).not.toThrow()
    // An absent directory is not a scoped queue either.
    expect(() => assertUnscopedCollection(join(f.dir, 'absent'))).not.toThrow()
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})

test('the standalone collector refuses a scoped queue before opening its own queue', async () => {
  const f = fixture()
  try {
    // The scoped runtime owns <data>/telemetry; the standalone collector must
    // not open a queue in a directory that carries a scope receipt.
    const scoped = join(f.data, 'telemetry')
    const queue = f.open(scoped)
    queue.close()
    const configPath = join(f.dir, 'collector.json')
    writeFileSync(
      configPath,
      JSON.stringify({
        version: 1,
        allowedOrigins: ['http://127.0.0.1:7125'],
        printers: [{ printerKey: 'p1', origin: 'http://127.0.0.1:7125' }],
        limits: { staleAfterMs: 5000 },
      }),
      { mode: 0o600 },
    )
    await expect(
      collectLocalTelemetry({
        configPath,
        dataDirectory: f.data,
        signal: new AbortController().signal,
        onDiagnostic: () => {},
      }),
    ).rejects.toThrow('Standalone collection cannot use a scoped queue')
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})

test('a scope directory whose receipt is missing is never adopted', () => {
  const f = fixture()
  try {
    const scope = join(f.dir, 'scope')
    const queue = f.open(scope)
    const eventId = queue.enqueue(printerState(Date.now()), Date.now()).eventId
    queue.close()
    const receipt = join(scope, RECEIPT)
    const receiptBody = readFileSync(receipt, 'utf8')
    rmSync(receipt)

    // An interrupted initialization never authorizes adopting the queue.
    expect(() => f.open(scope)).toThrow(REVIEW)

    // The refusal neither adopts the queue nor destroys what it found.
    expect(existsSync(receipt)).toBe(false)
    expect(readFileSync(join(scope, 'telemetry.jsonl'), 'utf8')).toContain(
      eventId,
    )

    // The same queue is usable again once its own receipt is back.
    writeFileSync(receipt, receiptBody, { mode: 0o600 })
    const reopened = f.open(scope)
    expect(reopened.depth).toBe(1)
    expect(reopened.batch(Date.now()).records.map((r) => r.eventId)).toEqual([
      eventId,
    ])
    reopened.close()
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})

test('a receipt that is not a private file is never adopted', () => {
  const f = fixture()
  try {
    const scope = join(f.dir, 'scope')
    f.open(scope).close()
    const receipt = join(scope, RECEIPT)
    chmodSync(receipt, 0o644)
    expect(() => f.open(scope)).toThrow(REVIEW)
    // The private receipt is still the one this scope accepts.
    chmodSync(receipt, 0o600)
    expect(() => f.open(scope).close()).not.toThrow()
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})

test('a receipt naming another farm, agent or Connector is never adopted', () => {
  const f = fixture()
  try {
    const scope = join(f.dir, 'scope')
    f.open(scope).close()
    const original = f.receipt(scope)
    for (const [field, value] of [
      ['farm_id', randomUUID()],
      ['agent_id', randomUUID()],
      ['fingerprint', `SHA256:${'f'.repeat(64)}`],
    ] as const) {
      f.replaceReceipt(scope, { ...original, [field]: value })
      expect(() => f.open(scope)).toThrow(REVIEW)
    }
    f.replaceReceipt(scope, original)
    expect(() => f.open(scope).close()).not.toThrow()
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})

test('a receipt naming another printer set is never adopted', () => {
  const f = fixture()
  try {
    const scope = join(f.dir, 'scope')
    f.open(scope).close()
    const original = f.receipt(scope)
    const assignments = original.assignments as Record<string, unknown>[]
    // A receipt for a single, different printer is a foreign scope.
    f.replaceReceipt(scope, {
      ...original,
      assignments: [{ ...assignments[0], printer_key: 'p9' }],
    })
    expect(() => f.open(scope)).toThrow(REVIEW)
    f.replaceReceipt(scope, original)
    expect(() => f.open(scope).close()).not.toThrow()
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})

test('a surviving scope marker is refused even beside a valid receipt', () => {
  const f = fixture()
  try {
    const scope = join(f.dir, 'scope')
    f.open(scope).close()
    writeFileSync(join(scope, PENDING), 'partial', { mode: 0o600 })
    expect(() => f.open(scope)).toThrow(REVIEW)
    rmSync(join(scope, PENDING))
    expect(() => f.open(scope).close()).not.toThrow()
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})

test('a scope directory that is not private is refused', () => {
  const f = fixture()
  try {
    const scope = join(f.dir, 'scope')
    f.open(scope).close()
    chmodSync(scope, 0o755)
    expect(() => f.open(scope)).toThrow('Invalid scoped queue directory')
    chmodSync(scope, 0o700)
    expect(() => f.open(scope).close()).not.toThrow()
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})

test('the scope identity survives a reordered assignment list', () => {
  const f = fixture()
  try {
    const scope = join(f.dir, 'scope')
    const queue = f.open(scope)
    const eventId = queue.enqueue(printerState(Date.now()), Date.now()).eventId
    queue.close()
    // The same assignment set in another order is the same scope.
    f.write([...f.paired].reverse())
    const reopened = f.open(scope)
    expect(reopened.depth).toBe(1)
    expect(reopened.batch(Date.now()).records.map((r) => r.eventId)).toEqual([
      eventId,
    ])
    reopened.close()
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
})
