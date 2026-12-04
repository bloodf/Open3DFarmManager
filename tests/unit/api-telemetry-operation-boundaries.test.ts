import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
  type KeyObject,
} from 'node:crypto'
import { describe, expect, test } from 'vitest'
import type { Sql } from 'postgres'
import { TELEMETRY_BATCH_JSON_LIMITS } from '@open3dfarmmanager/farm-protocol'
import {
  TelemetryProofChallenge,
  telemetryProofPayload,
} from '../../packages/farm-protocol/src/telemetry-proof.ts'
import { prepareTelemetryOperation } from '../../apps/farm/server/services/telemetry-operation.ts'
import { PostgresConnectorCredentialAcceptance } from '../../apps/farm/server/storage/postgres-connector-credential-acceptance.ts'
import {
  connectorKeyBinding,
  issueConnectorCredential,
} from '../../apps/farm/server/utils/connector-credentials.ts'

const printerState = (printerKey: string) => ({
  eventId: randomUUID(),
  queuedAt: 1000,
  kind: 'printer-state',
  state: { printerKey, state: 'idle', progress: 0, observedAt: 1000 },
})
const printerTransition = (printerKey: string) => ({
  eventId: randomUUID(),
  queuedAt: 1000,
  kind: 'printer-transition',
  transition: { printerKey, from: 'idle', to: 'printing', observedAt: 1000 },
})
const inventorySnapshot = () => ({
  eventId: randomUUID(),
  queuedAt: 1000,
  kind: 'inventory-snapshot',
  inventory: { observedAt: 1000, stale: false, total: 0, spools: [] },
})
const encode = (value: unknown) => Buffer.from(JSON.stringify(value))

describe('prepareTelemetryOperation boundaries', () => {
  test('only byte arrays are read; look-alike bodies are refused', () => {
    const text = JSON.stringify([printerState('printer-a')])
    const bytes = Buffer.from(text)
    for (const input of [
      undefined,
      null,
      text,
      JSON.parse(text),
      [...bytes],
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
      new DataView(new ArrayBuffer(bytes.length)),
      new Uint16Array(bytes.length),
      { byteLength: bytes.length },
    ])
      expect(() => prepareTelemetryOperation(input)).toThrow(
        'Invalid telemetry body',
      )
  })

  test('the byte limit is inclusive and counts the raw body', () => {
    const body = encode([printerState('printer-a')])
    const padded = (length: number) =>
      Buffer.concat([body, Buffer.alloc(length - body.length, ' ')])
    const limit = TELEMETRY_BATCH_JSON_LIMITS.maxBytes
    expect(prepareTelemetryOperation(padded(limit)).bodyBytes).toBe(limit)
    expect(() => prepareTelemetryOperation(padded(limit + 1))).toThrow(
      'Invalid telemetry body',
    )
  })

  test('the hash and length cover exactly the viewed bytes', () => {
    const body = encode([printerState('printer-a')])
    const surrounding = Buffer.concat([
      Buffer.from('before'),
      body,
      Buffer.from('after'),
    ])
    const view = new Uint8Array(
      surrounding.buffer,
      surrounding.byteOffset + 'before'.length,
      body.length,
    )
    const operation = prepareTelemetryOperation(view)
    expect(operation.bodyBytes).toBe(body.length)
    expect(operation.bodyHash).toBe(
      createHash('sha256').update(body).digest('base64url'),
    )
  })

  test('ambiguous, truncated or oversized batches are refused', () => {
    const record = printerState('printer-a')
    const text = JSON.stringify([record])
    const hundred = () =>
      Array.from({ length: 100 }, () => printerState('printer-a'))
    for (const [body, reason] of [
      // A second key must never silently replace the observed target.
      [
        text.replace(
          '"printerKey":"printer-a"',
          '"printerKey":"printer-a","printerKey":"printer-b"',
        ),
        'duplicate-key',
      ],
      [text + '[]', 'invalid-json'],
      [text.slice(0, -1), 'invalid-json'],
      ['[[[[[[[[0]]]]]]]]', 'depth-limit'],
      [JSON.stringify(record), 'expected array'],
      [JSON.stringify([...hundred(), record]), 'too_big'],
    ] as const)
      expect(() => prepareTelemetryOperation(Buffer.from(body))).toThrow(reason)
    expect(prepareTelemetryOperation(encode(hundred())).records).toHaveLength(
      100,
    )
  })

  test('a record cannot carry its own authorization scope', () => {
    const state = printerState('printer-a')
    const transition = printerTransition('printer-a')
    for (const record of [
      { ...state, farmId: randomUUID() },
      { ...state, agentId: randomUUID() },
      { ...state, state: { ...state.state, farmId: randomUUID() } },
      {
        ...transition,
        transition: { ...transition.transition, agentId: randomUUID() },
      },
      { ...inventorySnapshot(), farmId: randomUUID() },
    ])
      expect(() => prepareTelemetryOperation(encode([record]))).toThrow()
  })

  test('state and transition targets refuse NUL, lone surrogates and bad lengths', () => {
    for (const key of [
      '',
      'x'.repeat(129),
      '\0',
      'printer\0',
      '\ud800',
      '\udc00',
      '\udc00\ud800',
      '\ud800𐀀',
      '\u{1f600}\udc00',
    ])
      for (const record of [printerState(key), printerTransition(key)])
        expect(() => prepareTelemetryOperation(encode([record]))).toThrow()
    const paired = 'printer-\u{1f600}\u{1f600}'
    for (const record of [printerState(paired), printerTransition(paired)])
      expect(
        prepareTelemetryOperation(encode([record])).records[0],
      ).toMatchObject(record)
  })

  test('one bad target refuses the whole batch', () => {
    expect(() =>
      prepareTelemetryOperation(
        encode([printerState('printer-a'), printerTransition('bad\0')]),
      ),
    ).toThrow('Invalid telemetry printer key')
  })

  test('inventory snapshots are a filtered view of the parsed records', () => {
    const inventory = inventorySnapshot()
    const operation = prepareTelemetryOperation(
      encode([printerState('printer-a'), inventory]),
    )
    expect(operation.inventorySnapshots).toEqual([inventory])
    expect(operation.inventorySnapshots[0]).toBe(operation.records[1])
  })
})

// The transaction below is an in-memory double: no database and no SQL runs.
// It records each tagged statement and answers from the rows set up per test.
interface Statement {
  text: string
  values: unknown[]
}
class Fragment {
  readonly strings: readonly string[]
  readonly args: unknown[]
  readonly run: (statement: Statement) => unknown[]
  constructor(
    strings: readonly string[],
    args: unknown[],
    run: (statement: Statement) => unknown[],
  ) {
    this.strings = strings
    this.args = args
    this.run = run
  }
  render(): Statement {
    let text = this.strings[0]!
    const values: unknown[] = []
    this.args.forEach((arg, index) => {
      if (arg instanceof Fragment) {
        const inner = arg.render()
        text += inner.text
        values.push(...inner.values)
      } else {
        text += '?'
        values.push(arg)
      }
      text += this.strings[index + 1]!
    })
    return { text: text.replace(/\s+/g, ' ').trim(), values }
  }
  // Lazy like the real client: an interpolated fragment never runs on its own.
  then(
    resolve: (rows: unknown[]) => unknown,
    reject: (error: unknown) => unknown,
  ) {
    return new Promise<unknown[]>((done) => done(this.run(this.render()))).then(
      resolve,
      reject,
    )
  }
}

const NOW = 1_800_000_000_000
const ORIGIN = 'https://farm.example'
const AUDIENCE = 'open3dfarmmanager:connector'
const ISSUER = 'synthetic-issuer'

async function fixture(records: unknown[]) {
  const farmId = randomUUID()
  const agentId = randomUUID()
  const jti = randomUUID()
  const connectionId = randomUUID()
  const connector = generateKeyPairSync('ed25519')
  const spki = connector.publicKey
    .export({ type: 'spki', format: 'der' })
    .toString('base64url')
  const issuer = (await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])) as CryptoKeyPair
  const issuedAt = NOW / 1000 - 10
  const token = await issueConnectorCredential({
    issuer: ISSUER,
    audience: AUDIENCE,
    kid: 'synthetic',
    privateKey: issuer.privateKey,
    ttlSeconds: 600,
    nowSeconds: issuedAt,
    jti,
    agentId,
    farmId,
    publicKeySpki: spki,
  })
  const binding = await connectorKeyBinding(spki)
  const body = encode(records)
  const operation = prepareTelemetryOperation(body)
  const challenge = TelemetryProofChallenge.parse({
    v: 2,
    agent_id: agentId,
    farm_id: farmId,
    jti,
    connection_id: connectionId,
    public_key_spki: spki,
    ...binding,
    token_hash: createHash('sha256').update(token).digest('base64url'),
    origin: ORIGIN,
    audience: AUDIENCE,
    purpose: 'telemetry-ingestion',
    generation: 1,
    nonce: randomBytes(32).toString('base64url'),
    issued_at: NOW - 1000,
    expires_at: NOW + 20_000,
    method: operation.method,
    path: operation.path,
    body_sha256: operation.bodyHash,
    body_bytes: operation.bodyBytes,
  })
  const slot = {
    jti,
    proof_version: 2,
    operation_method: operation.method,
    operation_path: operation.path,
    body_sha256: operation.bodyHash,
    body_bytes: operation.bodyBytes,
    observed_at: NOW - 1000,
    credential_expired_at: null,
    generation: 1,
    status: 'pending',
    nonce: challenge.nonce,
    connection_id: connectionId,
    token_hash: challenge.token_hash,
    origin: ORIGIN,
    audience: AUDIENCE,
    purpose: 'telemetry-ingestion',
    issued_at: challenge.issued_at,
    expires_at: challenge.expires_at,
    next_attempt_at: 0,
    failures: 0,
    consumed_at: null,
  }
  const assignments: {
    farmId: string
    agentId: string
    printerKey: string
    revoked: boolean
  }[] = []
  const statements: Statement[] = []
  const state = { now: NOW, transactions: 0 }
  const run = (statement: Statement): unknown[] => {
    statements.push(statement)
    const { text, values } = statement
    if (text.startsWith('SET LOCAL')) return []
    if (text.includes('FROM farm.connector_enrollments'))
      return values[0] === agentId && values[1] === farmId
        ? [
            {
              agent_id: agentId,
              farm_id: farmId,
              status: 'approved',
              public_key_spki: spki,
              fingerprint: binding.fingerprint,
            },
          ]
        : []
    if (text.startsWith('SELECT') && text.includes('.connector_credentials '))
      return [
        {
          jti,
          agent_id: agentId,
          farm_id: farmId,
          ...binding,
          kid: 'synthetic',
          issuer: ISSUER,
          audience: AUDIENCE,
          issued_at: issuedAt,
          expires_at: issuedAt + 600,
        },
      ]
    if (text.includes('FROM farm.connector_revocations')) return []
    if (text.startsWith('INSERT INTO farm.connector_credential_proofs'))
      return []
    if (text.includes('FROM farm.connector_credential_proofs')) return [slot]
    if (text.startsWith('UPDATE farm.connector_credential_proofs')) return []
    if (text.includes('pg_try_advisory_xact_lock')) return [{ n: 0 }]
    if (text.includes('FROM farm.printer_assignments')) {
      expect(text).toContain(
        'WHERE farm_id=?::uuid AND agent_id=?::uuid AND printer_key=? AND revoked_at IS NULL',
      )
      return assignments
        .filter(
          (row) =>
            !row.revoked &&
            row.farmId === values[0] &&
            row.agentId === values[1] &&
            row.printerKey === values[2],
        )
        .map(() => ({ id: randomUUID() }))
    }
    if (text.startsWith('INSERT INTO farm.telemetry_events'))
      return operation.records.map(({ eventId }) => ({ event_id: eventId }))
    if (text.includes('JOIN farm.telemetry_events'))
      return operation.records.map(({ eventId }) => ({
        event_id: eventId,
        matches: true,
      }))
    if (text.includes("to_regclass('farm.printer_latest_state')")) return []
    throw new Error('Unexpected statement: ' + text)
  }
  const tx: unknown = Object.assign(
    (strings: TemplateStringsArray, ...args: unknown[]) =>
      new Fragment(strings, args, run),
    {
      json: (value: unknown) => value,
      savepoint: async (work: (save: unknown) => unknown) => work(tx),
    },
  )
  const sql = {
    begin: async (work: (transaction: unknown) => unknown) => {
      state.transactions++
      return work(tx)
    },
  } as unknown as Sql
  const config = {
    issuer: ISSUER,
    audience: AUDIENCE,
    origin: ORIGIN,
    purpose: 'telemetry-ingestion' as const,
    publicKeys: new Map([['synthetic', issuer.publicKey]]),
    ttlSeconds: 600,
    proofTtlMs: 30_000,
  }
  const request = { farmId, agentId, token, connectionId }
  const signed = (key: KeyObject = connector.privateKey) =>
    sign(null, telemetryProofPayload(challenge), key).toString('base64url')
  return {
    acceptance: new PostgresConnectorCredentialAcceptance(
      sql,
      config,
      () => state.now,
    ),
    sql,
    config,
    request,
    completion: { ...request, challenge, signature: signed() },
    signed,
    body,
    operation,
    challenge,
    slot,
    assignments,
    statements,
    state,
    assign(printerKey: string, patch: Partial<(typeof assignments)[number]>) {
      assignments.push({
        farmId,
        agentId,
        printerKey,
        revoked: false,
        ...patch,
      })
    },
    writes: () =>
      statements.filter(({ text }) => /^(INSERT|UPDATE|DELETE)\b/.test(text)),
  }
}

/** Anything written outside the requester's own proof slot. */
const foreignWrites = (writes: Statement[]) =>
  writes.filter(
    ({ text }) =>
      !/^(INSERT INTO|UPDATE) farm\.connector_credential_proofs\b/.test(text),
  )
const consumed = (writes: Statement[]) =>
  writes.filter(({ text }) => text.includes("status='consumed'"))

describe('telemetry operation refusal before and inside the transaction', () => {
  test('a malformed body never opens a transaction', async () => {
    const f = await fixture([printerState('printer-a')])
    for (const body of [
      undefined,
      Buffer.alloc(0),
      Buffer.from('[]'),
      Buffer.from([0xff]),
      encode([printerState('bad\0')]),
    ]) {
      const refused = { ok: false, reason: 'invalid-input' }
      expect(
        await f.acceptance.issueTelemetryChallenge(f.request, body),
      ).toEqual(refused)
      expect(
        await f.acceptance.commitTelemetryWithProof(f.completion, body),
      ).toEqual(refused)
    }
    expect(f.state.transactions).toBe(0)
  })

  test('a malformed proof never opens a transaction', async () => {
    const f = await fixture([printerState('printer-a')])
    const { method, path, body_sha256, body_bytes, ...generic } = f.challenge
    for (const input of [
      null,
      f.request,
      { ...f.completion, signature: 'A'.repeat(85) },
      { ...f.completion, challenge: { ...generic, v: 1 } },
      { ...f.completion, challenge: { ...f.challenge, path: '/api/other' } },
      {
        ...f.completion,
        challenge: {
          ...f.challenge,
          expires_at: f.challenge.issued_at + 60_001,
        },
      },
      { ...f.completion, printerKeys: ['printer-a'] },
    ])
      expect(
        await f.acceptance.commitTelemetryWithProof(input, f.body),
      ).toEqual({ ok: false, reason: 'invalid-input' })
    expect(f.state.transactions).toBe(0)
  })

  test('an acceptor for another purpose refuses telemetry without a transaction', async () => {
    const f = await fixture([printerState('printer-a')])
    const signalling = new PostgresConnectorCredentialAcceptance(
      f.sql,
      { ...f.config, purpose: 'signalling' },
      () => NOW,
    )
    const denied = { ok: false, reason: 'denied' }
    expect(await signalling.issueTelemetryChallenge(f.request, f.body)).toEqual(
      denied,
    )
    expect(
      await signalling.commitTelemetryWithProof(f.completion, f.body),
    ).toEqual(denied)
    expect(f.state.transactions).toBe(0)
  })

  test('assigned targets commit under the requesting farm and Connector', async () => {
    const f = await fixture([
      printerState('printer-a'),
      printerTransition('printer-b'),
    ])
    f.assign('printer-a', {})
    f.assign('printer-b', {})
    expect(
      await f.acceptance.commitTelemetryWithProof(f.completion, f.body),
    ).toMatchObject({
      ok: true,
      kind: 'telemetry-committed',
      acceptedEventIds: f.operation.records.map(({ eventId }) => eventId),
    })
    expect(consumed(f.writes())).toHaveLength(1)
    const events = foreignWrites(f.writes())
    expect(events).toHaveLength(1)
    expect(events[0]!.values.slice(0, 2)).toEqual([
      f.request.farmId,
      f.request.agentId,
    ])
  })

  test.each([
    ['no assignment', undefined],
    ['another farm', { farmId: randomUUID() }],
    ['another Connector', { agentId: randomUUID() }],
    ['a revoked assignment', { revoked: true }],
  ])(
    'a state or transition target with %s refuses the whole batch',
    async (_label, patch) => {
      for (const target of [printerState, printerTransition]) {
        const f = await fixture([
          printerState('printer-a'),
          target('printer-b'),
        ])
        f.assign('printer-a', {})
        if (patch) f.assign('printer-b', patch)
        expect(
          await f.acceptance.commitTelemetryWithProof(f.completion, f.body),
        ).toEqual({ ok: false, reason: 'forbidden-printer' })
        expect(consumed(f.writes())).toEqual([])
        expect(foreignWrites(f.writes())).toEqual([])
      }
    },
  )

  test('a request naming another farm or Connector writes nothing', async () => {
    const f = await fixture([printerState('printer-a')])
    f.assign('printer-a', {})
    for (const patch of [{ farmId: randomUUID() }, { agentId: randomUUID() }]) {
      expect(
        await f.acceptance.commitTelemetryWithProof(
          { ...f.completion, ...patch },
          f.body,
        ),
      ).toEqual({ ok: false, reason: 'denied' })
      expect(
        await f.acceptance.issueTelemetryChallenge(
          { ...f.request, ...patch },
          f.body,
        ),
      ).toEqual({ ok: false, reason: 'denied' })
    }
    expect(f.writes()).toEqual([])
  })

  test('a lapsed proof is expired on its own slot and stores nothing', async () => {
    const f = await fixture([printerState('printer-a')])
    f.assign('printer-a', {})
    f.state.now = f.challenge.expires_at
    expect(
      await f.acceptance.commitTelemetryWithProof(f.completion, f.body),
    ).toEqual({ ok: false, reason: 'denied' })
    expect(
      f.writes().some(({ text }) => text.includes("status='expired'")),
    ).toBe(true)
    expect(consumed(f.writes())).toEqual([])
    expect(foreignWrites(f.writes())).toEqual([])
    expect(
      f.statements.some(({ text }) => text.includes('printer_assignments')),
    ).toBe(false)
  })

  test.each([
    'a signature from another key',
    'a changed body',
    'a changed challenge',
    'another connection',
    'a superseded generation',
  ])('%s is denied before any target or event is touched', async (label) => {
    const f = await fixture([printerState('printer-a')])
    f.assign('printer-a', {})
    let input: Record<string, unknown> = f.completion
    let body = f.body
    if (label === 'a signature from another key')
      input = {
        ...input,
        signature: f.signed(generateKeyPairSync('ed25519').privateKey),
      }
    if (label === 'a changed body')
      body = Buffer.concat([body, Buffer.from(' ')])
    if (label === 'a changed challenge')
      input = {
        ...input,
        challenge: {
          ...f.challenge,
          nonce: randomBytes(32).toString('base64url'),
        },
      }
    if (label === 'another connection')
      input = { ...input, connectionId: randomUUID() }
    // The slot has moved past the generation this proof answers.
    if (label === 'a superseded generation') f.slot.generation = 2
    expect(await f.acceptance.commitTelemetryWithProof(input, body)).toEqual({
      ok: false,
      reason: 'denied',
    })
    expect(consumed(f.writes())).toEqual([])
    expect(foreignWrites(f.writes())).toEqual([])
    expect(
      f.statements.some(({ text }) => text.includes('printer_assignments')),
    ).toBe(false)
  })
})
