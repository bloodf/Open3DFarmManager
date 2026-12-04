/**
 * Renewal HTTP boundary, alone and composed with the real renewal store over
 * an in-memory SQL double. Synthetic identities and keys only. The double
 * proves nothing about SQL, constraints, rollback, locking or concurrency in
 * a real database.
 */
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { createCredentialRenewalHttpHandler } from '../../apps/farm/server/services/credential-renewal-http.ts'
import { PostgresConnectorCredentialRenewal } from '../../apps/farm/server/storage/postgres-connector-credential-renewal.ts'
import {
  connectorKeyBinding,
  issueConnectorCredential,
  verifyConnectorCredential,
} from '../../apps/farm/server/utils/connector-credentials.ts'
import {
  renewalIntentPayload,
  renewalProofPayload,
  type RenewalChallenge,
} from '../../packages/farm-protocol/src/credential-renewal.ts'

const CHALLENGE = '/api/connector/credentials/renewal/challenge'
const COMPLETE = '/api/connector/credentials/renewal/complete'
const INVALID = { status: 400, body: { error: 'Solicitação inválida.' } }
const REFUSED = {
  status: 403,
  body: { error: 'Não foi possível renovar a credencial.' },
}

interface RequestShape {
  path?: string
  method?: string
  originalUrl?: string
  body?: string | Buffer
  /** Replaces the default framing headers entirely. */
  rawHeaders?: string[]
  extraHeaders?: string[]
  contentType?: string
  contentLength?: string | null
  /** Leaves the body stream open. */
  stall?: boolean
}

function request(shape: RequestShape = {}) {
  const body = Buffer.from(shape.body ?? '{}')
  const req = new IncomingMessage(new Socket())
  req.method = shape.method ?? 'POST'
  req.url = shape.path ?? CHALLENGE
  if (shape.originalUrl !== undefined)
    Object.assign(req, { originalUrl: shape.originalUrl })
  const length =
    shape.contentLength === undefined
      ? String(body.length)
      : shape.contentLength
  req.rawHeaders = shape.rawHeaders ?? [
    'Content-Type',
    shape.contentType ?? 'application/json',
    ...(length === null ? [] : ['Content-Length', length]),
    ...(shape.extraHeaders ?? []),
  ]
  if (!shape.stall) {
    if (body.length) req.push(body)
    req.push(null)
  }
  return { '~app': { node: { req } } }
}

type Store = Parameters<typeof createCredentialRenewalHttpHandler>[0]
type Decision = Awaited<ReturnType<Store['allocate']>>

function stubStore(decision: Decision = { kind: 'denied' }) {
  return {
    allocate: vi.fn<Store['allocate']>(async () => decision),
    complete: vi.fn<Store['complete']>(async () => decision),
  }
}

function untouched(store: ReturnType<typeof stubStore>) {
  expect(store.allocate).not.toHaveBeenCalled()
  expect(store.complete).not.toHaveBeenCalled()
}

describe('renewal HTTP framing', () => {
  const big = 'x'.repeat(8200)
  const refused: [string, RequestShape][] = [
    ['GET', { method: 'GET' }],
    ['PUT', { method: 'PUT' }],
    ['another path', { path: '/api/connector/telemetry/challenge' }],
    ['a query string', { path: CHALLENGE + '?scope=admin' }],
    ['a trailing slash', { path: COMPLETE + '/' }],
    [
      'a rewritten original target',
      { path: CHALLENGE, originalUrl: '/api/other' },
    ],
    [
      'an authorization header',
      { extraHeaders: ['Authorization', 'Bearer x'] },
    ],
    ['a session cookie', { extraHeaders: ['COOKIE', 'session=x'] }],
    ['a browser origin', { extraHeaders: ['Origin', 'https://farm.example'] }],
    ['content encoding', { extraHeaders: ['Content-Encoding', 'gzip'] }],
    ['transfer encoding', { extraHeaders: ['Transfer-Encoding', 'chunked'] }],
    ['a duplicated header', { extraHeaders: ['content-length', '2'] }],
    ['a dangling header name', { extraHeaders: ['X-Dangling'] }],
    [
      'more than 64 raw header entries',
      {
        extraHeaders: Array.from({ length: 31 }, (_, i) => [
          'x-' + i,
          '1',
        ]).flat(),
      },
    ],
    [
      'oversized headers',
      { extraHeaders: ['x-a', big, 'x-b', big, 'x-c', 'y'] },
    ],
    ['a content type parameter', { contentType: 'application/json; a=b' }],
    ['another content type', { contentType: 'text/plain' }],
    ['no content length', { contentLength: null }],
    ['a padded content length', { contentLength: '02' }],
    ['a signed content length', { contentLength: '+2' }],
    ['a declared length over the cap', { contentLength: '65537' }],
    ['a body shorter than declared', { contentLength: '3' }],
    ['a body longer than declared', { contentLength: '1' }],
    ['an empty body', { body: '', contentLength: '1' }],
    [
      'invalid UTF-8',
      { body: Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]) },
    ],
    ['duplicate JSON keys', { body: '{"mode":"issue","mode":"readback"}' }],
    ['excessive JSON depth', { body: '['.repeat(9) + ']'.repeat(9) }],
    ['too many JSON values', { body: JSON.stringify(Array(256).fill(0)) }],
    ['an oversized JSON string', { body: JSON.stringify('a'.repeat(8193)) }],
    ['trailing JSON data', { body: '{}{}' }],
  ]
  test.each(refused)('refuses %s without store access', async (_, shape) => {
    const store = stubStore()
    const handler = createCredentialRenewalHttpHandler(store, 1000)
    await expect(handler(request(shape))).resolves.toEqual(INVALID)
    untouched(store)
  })

  test('refuses a runtime that does not expose the Node request', async () => {
    const store = stubStore()
    const handler = createCredentialRenewalHttpHandler(store, 1000)
    for (const event of [
      null,
      {},
      { '~app': {} },
      { '~app': { node: { req: { method: 'POST', url: CHALLENGE } } } },
    ])
      await expect(handler(event)).resolves.toEqual(INVALID)
    untouched(store)
  })

  test('gives up on a stalled body without store access', async () => {
    const store = stubStore()
    const handler = createCredentialRenewalHttpHandler(store, 5)
    const event = request({ stall: true, contentLength: '2' })
    await expect(handler(event)).resolves.toEqual(INVALID)
    expect(event['~app'].node.req.destroyed).toBe(true)
    untouched(store)
  })

  test('requires a bounded integer body deadline', () => {
    for (const timeout of [0, -1, 1.5, 60001, Number.NaN, Infinity])
      expect(() =>
        createCredentialRenewalHttpHandler(stubStore(), timeout),
      ).toThrow('Invalid renewal deadline')
  })
})

describe('renewal HTTP dispatch and refusal mapping', () => {
  test('each exact path reaches only its operation with the input unchanged', async () => {
    const input = { mode: 'issue', scopes: ['printer:control'] }
    for (const [path, used, unused] of [
      [CHALLENGE, 'allocate', 'complete'],
      [COMPLETE, 'complete', 'allocate'],
    ] as const) {
      const store = stubStore()
      const handler = createCredentialRenewalHttpHandler(store, 1000)
      await handler(request({ path, body: JSON.stringify(input) }))
      expect(store[used].mock.calls).toEqual([[input]])
      expect(store[unused]).not.toHaveBeenCalled()
    }
  })

  test.each([
    ['denied', 403, 'Não foi possível renovar a credencial.'],
    ['expired', 403, 'Não foi possível renovar a credencial.'],
    ['busy', 429, 'Não foi possível renovar a credencial.'],
    ['unavailable', 503, 'Não foi possível renovar a credencial.'],
  ] as const)(
    'maps %s to %i and echoes nothing from the decision',
    async (kind, status, error) => {
      const store = stubStore({
        kind,
        token: 'must-not-leak',
        reason: 'must-not-leak',
      } as unknown as Decision)
      const handler = createCredentialRenewalHttpHandler(store, 1000)
      await expect(handler(request())).resolves.toEqual({
        status,
        body: { error },
      })
    },
  )

  test('keeps the controlled recovery reason and nothing else', async () => {
    const handler = createCredentialRenewalHttpHandler(
      stubStore({
        kind: 'recovery-required',
        reason: 'readback-required',
        token: 'must-not-leak',
      } as unknown as Decision),
      1000,
    )
    await expect(handler(request())).resolves.toEqual({
      status: 503,
      body: {
        reason: 'readback-required',
        error: 'Recuperação controlada necessária.',
      },
    })
  })

  test('a failing store is one generic refusal with no detail or retry', async () => {
    const store = stubStore()
    store.complete.mockRejectedValue(new Error('private storage detail'))
    const handler = createCredentialRenewalHttpHandler(store, 1000)
    await expect(handler(request({ path: COMPLETE }))).resolves.toEqual(INVALID)
    expect(store.complete).toHaveBeenCalledTimes(1)
  })

  test('sheds the 33rd concurrent request and frees capacity afterwards', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const store = stubStore()
    store.allocate.mockImplementation(async () => {
      await gate
      return { kind: 'denied' }
    })
    const handler = createCredentialRenewalHttpHandler(store, 1000)
    const held = Array.from({ length: 32 }, () => handler(request()))
    await vi.waitFor(() => expect(store.allocate).toHaveBeenCalledTimes(32))
    await expect(handler(request())).resolves.toEqual({
      status: 429,
      body: { error: 'Tente novamente.' },
    })
    expect(store.allocate).toHaveBeenCalledTimes(32)
    release()
    await Promise.all(held)
    await expect(handler(request())).resolves.toEqual(REFUSED)
    expect(store.allocate).toHaveBeenCalledTimes(33)
  })

  test('refused requests do not consume capacity', async () => {
    const handler = createCredentialRenewalHttpHandler(stubStore(), 1000)
    for (let i = 0; i < 40; i++)
      await expect(handler(request({ method: 'GET' }))).resolves.toEqual(
        INVALID,
      )
    await expect(handler(request())).resolves.toEqual(REFUSED)
  })
})

const ISSUER = 'https://issuer.example'
const AUDIENCE = 'synthetic-connector'
const ORIGIN = 'https://farm.example'
const PROOF_AUDIENCE = 'synthetic-renewal'
const KID = 'synthetic-kid'
const TTL = 600
const ISSUED = 1_800_000_000

let issuerKeys: CryptoKeyPair
beforeAll(async () => {
  issuerKeys = (await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])) as CryptoKeyPair
})

function connectorKeys() {
  const pair = generateKeyPairSync('ed25519')
  return {
    privateKey: pair.privateKey,
    spki: pair.publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64url'),
  }
}

const signed = (payload: Uint8Array, key: KeyObject) =>
  sign(null, payload, key).toString('base64url')

const claimsOf = (token: string) =>
  JSON.parse(
    Buffer.from(token.split('.')[1]!, 'base64url').toString(),
  ) as Record<string, unknown>

async function farm(options: { withoutSigningKey?: boolean } = {}) {
  const connector = connectorKeys()
  const jti = randomUUID(),
    agentId = randomUUID(),
    farmId = randomUUID()
  const identity = { kind: 'root', rootJti: jti, jti, agentId } as const
  const binding = await connectorKeyBinding(connector.spki)
  const issue = (
    patch: Partial<Parameters<typeof issueConnectorCredential>[0]> = {},
  ) =>
    issueConnectorCredential({
      issuer: ISSUER,
      audience: AUDIENCE,
      ttlSeconds: TTL,
      kid: KID,
      privateKey: issuerKeys.privateKey,
      jti,
      nowSeconds: ISSUED,
      agentId,
      farmId,
      publicKeySpki: connector.spki,
      ...patch,
    })
  const token = await issue()
  const state = {
    now: (ISSUED + 100) * 1000,
    revoked: false,
    enrollment: 'approved',
    outage: false,
    failInsert: false,
    queries: 0,
    operation: undefined as Record<string, unknown> | undefined,
    successors: [] as unknown[][],
  }
  const run = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    state.queries++
    const query = strings.join('?')
    const row = state.operation
    if (query.startsWith('SET LOCAL')) return []
    if (query.includes('FROM farm.connector_enrollments'))
      return values[0] === agentId
        ? [
            {
              status: state.enrollment,
              farm_id: farmId,
              fingerprint: binding.fingerprint,
              public_key_spki: connector.spki,
            },
          ]
        : []
    if (query.startsWith('SELECT jti,agent_id'))
      return values[0] === agentId
        ? [
            {
              jti,
              agent_id: agentId,
              farm_id: farmId,
              ...binding,
              kid: KID,
              issuer: ISSUER,
              audience: AUDIENCE,
              issued_at: ISSUED,
              expires_at: ISSUED + TTL,
            },
          ]
        : []
    if (query.includes('FROM farm.connector_revocations'))
      return state.revoked ? [{ agent_id: agentId }] : []
    if (query.startsWith('SELECT state,')) return row ? [{ ...row }] : []
    if (query.startsWith('INSERT INTO farm.connector_credential_renewals')) {
      state.operation = {
        state: 'OBSERVED',
        parent_observed_at: values.at(-1),
        parent_expired_at: null,
        child_observed_at: null,
        child_expired_at: null,
        reservation: null,
        challenge: null,
        consumed: false,
        attempt: 0,
        committed_child_jti: null,
        result_token_sha256: null,
        authorized_at: null,
      }
      return []
    }
    if (query.startsWith('INSERT INTO farm.connector_credential_successors')) {
      if (state.failInsert) throw new Error('synthetic write failure')
      state.successors.push(values)
      return []
    }
    if (
      query.startsWith('SELECT jti FROM farm.connector_credential_successors')
    )
      return state.successors.some((s) => s[0] === values[0])
        ? [{ jti: values[0] }]
        : []
    if (query.startsWith('SELECT predecessor_jti')) return []
    if (row && query.startsWith('UPDATE farm.connector_credential_renewals')) {
      if (query.includes('SET parent_observed_at'))
        row.parent_observed_at = values[0]
      else if (query.includes('SET child_observed_at'))
        row.child_observed_at = values[0]
      else if (query.includes('SET state=CASE'))
        Object.assign(row, {
          state: row.state === 'OBSERVED' ? 'RESERVED' : row.state,
          reservation: values[0],
          challenge: values[1],
          consumed: false,
          attempt: values[2],
        })
      else if (query.includes("SET state='COMMITTED'"))
        Object.assign(row, {
          state: 'COMMITTED',
          committed_child_jti: values[0],
          result_token_sha256: values[1],
          authorized_at: values[2],
          child_observed_at: values[3],
          consumed: true,
        })
      else if (query.includes('SET consumed=true')) row.consumed = true
      else throw new Error('Unexpected update: ' + query)
      return []
    }
    throw new Error('Unexpected query: ' + query)
  }
  const tx: unknown = Object.assign(run, {
    json: (value: unknown) => structuredClone(value),
    savepoint: (body: (save: unknown) => Promise<unknown>) => body(tx),
  })
  const sql = {
    begin: async (body: (inner: unknown) => Promise<unknown>) => {
      if (state.outage) throw new Error('synthetic outage')
      return body(tx)
    },
  }
  const store = new PostgresConnectorCredentialRenewal(
    sql as unknown as ConstructorParameters<
      typeof PostgresConnectorCredentialRenewal
    >[0],
    {
      issuer: ISSUER,
      audience: AUDIENCE,
      origin: ORIGIN,
      proofAudience: PROOF_AUDIENCE,
      ttlSeconds: TTL,
      kid: KID,
      publicKeys: new Map([[KID, issuerKeys.publicKey]]),
      privateKeys: new Map(
        options.withoutSigningKey ? [] : [[KID, issuerKeys.privateKey]],
      ),
      proofTtlMs: 30_000,
    },
    () => state.now,
  )
  const handler = createCredentialRenewalHttpHandler(store, 1000)
  const post = (path: string, body: unknown) =>
    handler(request({ path, body: JSON.stringify(body) }))
  const issueRequest = { mode: 'issue', identity, farmId, token } as const
  async function challenge(body: unknown = issueRequest) {
    const response = await post(CHALLENGE, body)
    expect(response.status).toBe(200)
    return (response.body as { challenge: RenewalChallenge }).challenge
  }
  const completion = (
    value: RenewalChallenge,
    body: unknown = issueRequest,
  ) => ({
    request: body,
    challenge: value,
    signature: signed(renewalProofPayload(value), connector.privateKey),
  })
  const intent = {
    v: 1,
    identity,
    farmId,
    origin: ORIGIN,
    audience: PROOF_AUDIENCE,
  } as const
  const readback = (key: KeyObject = connector.privateKey) => ({
    mode: 'readback' as const,
    intent,
    identitySignature: signed(renewalIntentPayload(intent), key),
  })
  return {
    state,
    post,
    issue,
    challenge,
    completion,
    readback,
    issueRequest,
    connector,
    token,
    identity,
    agentId,
    farmId,
  }
}

type Farm = Awaited<ReturnType<typeof farm>>

/** No credential left the server and none was recorded. */
function nothingIssued(
  f: Farm,
  response: { status: number; body: object },
): void {
  expect(response.status).not.toBe(200)
  expect(response.body).not.toHaveProperty('token')
  expect(f.state.successors).toHaveLength(0)
  expect(f.state.operation?.committed_child_jti ?? null).toBeNull()
}

describe('renewal proof through the HTTP boundary', () => {
  test('valid proof issues one successor with the predecessor authority only', async () => {
    const f = await farm()
    const challenge = await f.challenge()
    expect(f.state.successors).toHaveLength(0)
    const response = await f.post(COMPLETE, f.completion(challenge))
    expect(response).toMatchObject({
      status: 200,
      body: {
        kind: 'credential',
        identity: f.identity,
        childJti: challenge.reservation.childJti,
        expiresAt: challenge.reservation.expiresAt * 1000,
      },
    })
    const { token } = response.body as { token: string }
    await expect(
      verifyConnectorCredential({
        token,
        issuer: ISSUER,
        audience: AUDIENCE,
        ttlSeconds: TTL,
        publicKeys: new Map([[KID, issuerKeys.publicKey]]),
        nowSeconds: f.state.now / 1000,
        agentId: f.agentId,
        farmId: f.farmId,
        publicKeySpki: f.connector.spki,
      }),
    ).resolves.toMatchObject({ jti: challenge.reservation.childJti })
    const {
      jti: _parentJti,
      iat: _parentIat,
      exp: _parentExp,
      ...parent
    } = claimsOf(f.token)
    const {
      jti: _childJti,
      iat: _childIat,
      exp: _childExp,
      ...child
    } = claimsOf(token)
    expect(child).toEqual(parent)
    expect(f.state.successors).toHaveLength(1)
  })

  test('caller-supplied scope fields are refused before any storage access', async () => {
    const f = await farm()
    const challenge = await f.challenge()
    const before = f.state.queries
    const valid = f.completion(challenge)
    const scopes = ['printer:control']
    for (const [path, body] of [
      [CHALLENGE, { ...f.issueRequest, scopes }],
      [CHALLENGE, { ...f.issueRequest, identity: { ...f.identity, scopes } }],
      [COMPLETE, { ...valid, scopes }],
      [COMPLETE, { ...valid, request: { ...f.issueRequest, scopes } }],
      [COMPLETE, { ...valid, challenge: { ...challenge, scopes } }],
    ] as const) {
      const response = await f.post(path, body)
      expect(response).toEqual(REFUSED)
      nothingIssued(f, response)
    }
    expect(f.state.queries).toBe(before)
  })

  test('malformed proofs are refused before any storage access', async () => {
    const f = await farm()
    const challenge = await f.challenge()
    const before = f.state.queries
    const valid = f.completion(challenge)
    for (const body of [
      null,
      [],
      {},
      { request: f.issueRequest, challenge },
      { ...valid, signature: '' },
      { ...valid, signature: valid.signature.slice(1) },
      { ...valid, signature: valid.signature + '=' },
      { request: f.issueRequest, signature: valid.signature },
    ]) {
      const response = await f.post(COMPLETE, body)
      expect(response).toEqual(REFUSED)
      nothingIssued(f, response)
    }
    expect(f.state.queries).toBe(before)
  })

  test('another Connector key or proof domain cannot complete, and the owner still can', async () => {
    const f = await farm()
    const challenge = await f.challenge()
    const valid = f.completion(challenge)
    const stranger = connectorKeys()
    const readback = f.readback()
    for (const signature of [
      signed(renewalProofPayload(challenge), stranger.privateKey),
      readback.identitySignature,
      'A'.repeat(86),
    ]) {
      const response = await f.post(COMPLETE, { ...valid, signature })
      expect(response).toEqual(REFUSED)
      nothingIssued(f, response)
    }
    await expect(f.post(COMPLETE, valid)).resolves.toMatchObject({
      status: 200,
    })
  })

  test('an altered challenge is refused even when the owner signs it', async () => {
    const f = await farm()
    const challenge = await f.challenge()
    const { reservation } = challenge
    for (const altered of [
      { ...challenge, farmId: randomUUID() },
      { ...challenge, audience: 'another-audience' },
      { ...challenge, expiresAt: challenge.expiresAt + 1 },
      {
        ...challenge,
        reservation: { ...reservation, childJti: randomUUID() },
      },
      {
        ...challenge,
        reservation: { ...reservation, expiresAt: reservation.expiresAt + 60 },
      },
      {
        ...challenge,
        reservation: { ...reservation, audience: 'broader-audience' },
      },
    ]) {
      const response = await f.post(COMPLETE, f.completion(altered))
      expect(response).toEqual(REFUSED)
      nothingIssued(f, response)
    }
  })

  test('a token for another agent, farm, key, audience or lifetime gets no challenge', async () => {
    const f = await farm()
    const stranger = connectorKeys()
    for (const token of [
      await f.issue({ agentId: randomUUID() }),
      await f.issue({ farmId: randomUUID() }),
      await f.issue({ publicKeySpki: stranger.spki }),
      await f.issue({ audience: 'another-audience' }),
      await f.issue({ jti: randomUUID() }),
      await f.issue({ ttlSeconds: TTL + 1 }),
    ]) {
      const response = await f.post(CHALLENGE, { ...f.issueRequest, token })
      expect(response).toEqual(REFUSED)
      nothingIssued(f, response)
    }
    expect(f.state.operation).toBeUndefined()
  })

  test('an identity naming another farm or agent gets no challenge', async () => {
    const f = await farm()
    for (const body of [
      { ...f.issueRequest, farmId: randomUUID() },
      {
        ...f.issueRequest,
        identity: { ...f.identity, agentId: randomUUID() },
      },
    ]) {
      const response = await f.post(CHALLENGE, body)
      expect(response).toEqual(REFUSED)
      nothingIssued(f, response)
    }
    expect(f.state.operation).toBeUndefined()
  })

  test.each([
    ['revoked', (f: Farm) => (f.state.revoked = true)],
    ['no longer approved', (f: Farm) => (f.state.enrollment = 'rejected')],
  ])(
    'a Connector %s after its challenge cannot complete',
    async (_, change) => {
      const f = await farm()
      const challenge = await f.challenge()
      change(f)
      const response = await f.post(COMPLETE, f.completion(challenge))
      expect(response).toEqual(REFUSED)
      nothingIssued(f, response)
    },
  )

  test('a stale proof is refused and stays refused after a fresh challenge', async () => {
    const f = await farm()
    const first = await f.challenge()
    f.state.now = first.expiresAt
    const stale = await f.post(COMPLETE, f.completion(first))
    expect(stale).toEqual(REFUSED)
    nothingIssued(f, stale)
    const second = await f.challenge()
    expect(second.attempt).toBe(first.attempt + 1)
    expect(second.nonce).not.toBe(first.nonce)
    expect(second.reservation).toEqual(first.reservation)
    const replay = await f.post(COMPLETE, f.completion(first))
    expect(replay).toEqual(REFUSED)
    nothingIssued(f, replay)
  })

  test('an expired predecessor cannot complete, even if the clock steps back', async () => {
    const f = await farm()
    f.state.now = (ISSUED + TTL - 1) * 1000
    const challenge = await f.challenge()
    f.state.now = (ISSUED + TTL) * 1000
    const expired = await f.post(COMPLETE, f.completion(challenge))
    expect(expired).toEqual(REFUSED)
    nothingIssued(f, expired)
    f.state.now = (ISSUED + 100) * 1000
    const rewound = await f.post(COMPLETE, f.completion(challenge))
    expect(rewound).toEqual(REFUSED)
    nothingIssued(f, rewound)
  })

  test('a replay after commit requires readback, which returns the same successor', async () => {
    const f = await farm()
    const proof = f.completion(await f.challenge())
    const committed = await f.post(COMPLETE, proof)
    expect(committed.status).toBe(200)
    await expect(f.post(COMPLETE, proof)).resolves.toEqual({
      status: 503,
      body: {
        reason: 'readback-required',
        error: 'Recuperação controlada necessária.',
      },
    })
    await expect(
      f.post(CHALLENGE, f.readback(connectorKeys().privateKey)),
    ).resolves.toEqual(REFUSED)
    const readback = f.readback()
    const challenge = await f.challenge(readback)
    const recovered = await f.post(COMPLETE, f.completion(challenge, readback))
    expect(recovered).toEqual(committed)
    expect(f.state.successors).toHaveLength(1)
    await expect(
      f.post(COMPLETE, f.completion(challenge, readback)),
    ).resolves.toEqual(REFUSED)
  })

  test('readback cannot create a successor that was never committed', async () => {
    const f = await farm()
    await f.challenge()
    const response = await f.post(CHALLENGE, f.readback())
    expect(response).toEqual(REFUSED)
    nothingIssued(f, response)
  })

  test('a storage outage issues nothing and the same proof works once it ends', async () => {
    const f = await farm()
    const proof = f.completion(await f.challenge())
    f.state.outage = true
    const response = await f.post(COMPLETE, proof)
    expect(response).toEqual({
      status: 503,
      body: { error: 'Não foi possível renovar a credencial.' },
    })
    nothingIssued(f, response)
    f.state.outage = false
    await expect(f.post(COMPLETE, proof)).resolves.toMatchObject({
      status: 200,
    })
  })

  test('a failed successor write withholds the signed token', async () => {
    const f = await farm()
    const proof = f.completion(await f.challenge())
    f.state.failInsert = true
    const response = await f.post(COMPLETE, proof)
    expect(response).toEqual({
      status: 503,
      body: {
        reason: 'completion-failed',
        error: 'Recuperação controlada necessária.',
      },
    })
    nothingIssued(f, response)
  })

  test('a missing signing key asks for controlled recovery without issuing', async () => {
    const f = await farm({ withoutSigningKey: true })
    const response = await f.post(COMPLETE, f.completion(await f.challenge()))
    expect(response).toEqual({
      status: 503,
      body: {
        reason: 'signing-context-unavailable',
        error: 'Recuperação controlada necessária.',
      },
    })
    nothingIssued(f, response)
  })
})
