// In-memory only: an unconnected socket, pushed bytes and a recording store.
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import {
  inspectTelemetryRequest,
  readTelemetryBytes,
} from '../../apps/farm/server/services/telemetry-http-boundary.ts'
import { createTelemetryHttpHandler } from '../../apps/farm/server/services/telemetry-http.ts'

const ingest = '/api/connector/telemetry'
const challengePath = '/api/connector/telemetry/challenge'
const id = '00000000-0000-4000-8000-000000000001'
const invalid = { status: 400, body: { error: 'Solicitação inválida.' } }

function request(
  rawHeaders: string[] = ['content-type', 'application/json'],
  url = ingest,
  chunks: Buffer[] = [],
  end = true,
) {
  const req = new IncomingMessage(new Socket())
  req.method = 'POST'
  req.url = url
  req.rawHeaders = rawHeaders
  for (const chunk of chunks) req.push(chunk)
  if (end) req.push(null)
  return req
}
const json = (...more: string[]) => [
  'content-type',
  'application/json',
  ...more,
]

describe('telemetry request inspection', () => {
  it.each([
    ['query string', `${ingest}?farm=x`],
    ['trailing slash', `${ingest}/`],
    ['absolute form', `http://farm.example${ingest}`],
  ])('refuses a %s target', (_name, url) => {
    expect(() => inspectTelemetryRequest(request(json(), url))).toThrow(
      'Invalid request',
    )
  })

  it('judges the original target, not a rewritten one', () => {
    const rewritten = Object.assign(request(json(), ingest), {
      originalUrl: '/api/other',
    })
    expect(() => inspectTelemetryRequest(rewritten)).toThrow('Invalid request')
    const get = request(json())
    get.method = 'GET'
    expect(() => inspectTelemetryRequest(get)).toThrow('Invalid request')
  })

  it.each([
    ['browser origin', json('Origin', 'https://farm.example')],
    ['compressed body', json('Content-Encoding', 'identity')],
    ['content type parameter', ['content-type', 'application/json; a=b']],
    ['missing content type', []],
    ['comma-joined identity', json('x-connector-farm', `${id},${id}`)],
    ['zero length', json('content-length', '0')],
    ['padded length', json('content-length', '02')],
    ['exponent length', json('content-length', '1e3')],
    ['two lengths', json('content-length', '2', 'Content-Length', '2')],
    [
      'length with chunked',
      json('content-length', '2', 'transfer-encoding', 'chunked'),
    ],
    ['stacked transfer coding', json('transfer-encoding', 'gzip')],
    ['unpaired header', json('x-extra')],
    ['too many headers', json(...Array(32).fill(['x-a', 'b']).flat())],
    ['oversized headers', json('x-a', 'é'.repeat(8192))],
  ])('refuses %s', (_name, headers) => {
    expect(() => inspectTelemetryRequest(request(headers))).toThrow(
      'Invalid request',
    )
  })

  it('returns only the singleton headers it validated', () => {
    const headers = inspectTelemetryRequest(
      request(json('Content-Length', '65536', 'X-Other', 'a')),
    )
    expect([...headers]).toEqual([
      ['content-type', 'application/json'],
      ['content-length', '65536'],
    ])
  })
})

describe('telemetry body read', () => {
  it('accepts exactly 65536 bytes across chunks', async () => {
    const req = request(json(), ingest, [
      Buffer.alloc(65535, 'a'),
      Buffer.from('b'),
    ])
    const body = await readTelemetryBytes(req, 1000)
    expect(body.byteLength).toBe(65536)
    expect(body[65535]).toBe('b'.charCodeAt(0))
  })

  it.each([
    ['one byte over the bound', [Buffer.alloc(65536), Buffer.alloc(1)]],
    ['an empty body', []],
  ])('rejects %s with no partial result', async (_name, chunks) => {
    const req = request(json(), ingest, chunks)
    await expect(readTelemetryBytes(req, 1000)).rejects.toThrow(
      'Invalid request',
    )
  })

  it('discards a partial body on stream error and hides the cause', async () => {
    const req = request(json(), ingest, [Buffer.from('{')], false)
    const result = readTelemetryBytes(req, 1000)
    req.emit('error', new Error('synthetic-secret'))
    await expect(result).rejects.toThrow(/^Invalid request$/)
    expect(req.destroyed).toBe(true)
  })

  it('refuses a stream another reader already claimed', async () => {
    const req = request(json(), ingest, [Buffer.from('{}')])
    req.pause()
    await expect(readTelemetryBytes(req, 1000)).rejects.toThrow(
      'Invalid request',
    )
    expect(req.destroyed).toBe(false)
  })
})

const challenge = {
  v: 2,
  purpose: 'telemetry-ingestion',
  method: 'POST',
  path: ingest,
  agent_id: id,
  farm_id: id,
  jti: id,
  connection_id: '00000000-0000-4000-8000-000000000002',
  public_key_spki: `MCowBQYDK2VwAyEA${'A'.repeat(43)}`,
  fingerprint: `SHA256:${'A'.repeat(43)}`,
  thumbprint: 'A'.repeat(43),
  token_hash: 'A'.repeat(43),
  origin: 'https://farm.example',
  audience: 'synthetic-audience',
  generation: 1,
  nonce: 'A'.repeat(43),
  issued_at: 1000,
  expires_at: 6000,
  body_sha256: 'A'.repeat(43),
  body_bytes: 2,
}
const encode = (value: string | Buffer) =>
  Buffer.from(value).toString('base64url')
const proof = encode(JSON.stringify(challenge))
// The same bytes as a valid proof, spelled with a non-zero unused bit.
function nonCanonical() {
  let text = JSON.stringify(challenge)
  while (text.length % 3 === 0) text += ' '
  const canonical = encode(text)
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  const last = alphabet.indexOf(canonical.at(-1)!)
  return canonical.slice(0, -1) + alphabet[last + 1]
}
const signature = 'A'.repeat(86)
const identity = {
  authorization: 'Bearer aaa.bbb.ccc',
  'x-connector-agent': id,
  'x-connector-farm': id,
}
const signed = {
  ...identity,
  'x-telemetry-challenge': proof,
  'x-telemetry-signature': signature,
}

function exchange(
  headers: Record<string, string>,
  url = ingest,
  body = Buffer.from('{}'),
) {
  const req = request(
    json(...Object.entries(headers).flat()),
    url,
    [body],
    true,
  )
  return { req, event: { '~app': { node: { req } } } }
}
function recordingStore() {
  return {
    issueTelemetryChallenge: vi.fn(),
    commitTelemetryWithProof: vi.fn(),
  }
}

describe('telemetry handler refusals before state writes', () => {
  it('passes a well-formed proof and the exact bytes to the store', async () => {
    const store = recordingStore()
    store.commitTelemetryWithProof.mockResolvedValue({
      ok: true,
      kind: 'telemetry-committed',
      acceptedEventIds: [id],
    })
    const handle = createTelemetryHttpHandler(store, 1000)
    await expect(handle(exchange(signed).event)).resolves.toEqual({
      status: 200,
      body: { ok: true, acceptedEventIds: [id] },
    })
    expect(store.commitTelemetryWithProof).toHaveBeenCalledExactlyOnceWith(
      {
        token: 'aaa.bbb.ccc',
        agentId: id,
        farmId: id,
        connectionId: challenge.connection_id,
        challenge,
        signature,
      },
      Buffer.from('{}'),
    )
  })

  const without = (name: keyof typeof signed) =>
    Object.fromEntries(Object.entries(signed).filter(([key]) => key !== name))
  const withProof = (value: string) => ({
    ...signed,
    'x-telemetry-challenge': value,
  })
  const withClaims = (claims: object) =>
    withProof(encode(JSON.stringify({ ...challenge, ...claims })))

  it.each([
    ['no authorization', without('authorization')],
    ['an opaque token', { ...signed, authorization: 'Bearer opaque' }],
    ['a non-UUID farm', { ...signed, 'x-connector-farm': 'farm-1' }],
    ['no challenge', without('x-telemetry-challenge')],
    ['no signature', without('x-telemetry-signature')],
    [
      'a non-canonical signature',
      { ...signed, 'x-telemetry-signature': 'A'.repeat(85) + 'B' },
    ],
    ['a padded challenge', withProof(`${proof}=`)],
    ['non-canonical base64url', withProof(nonCanonical())],
    [
      'an oversized challenge',
      withProof(encode(JSON.stringify(challenge) + ' '.repeat(3072))),
    ],
    [
      'invalid UTF-8',
      withProof(
        encode(
          Buffer.from(
            JSON.stringify({ ...challenge, audience: '\u00ff' }),
            'latin1',
          ),
        ),
      ),
    ],
    [
      'a duplicated claim',
      withProof(encode(`{"v":2,${JSON.stringify(challenge).slice(1)}`)),
    ],
    ['an unknown claim', withClaims({ extra: true })],
    ['another operation path', withClaims({ path: challengePath })],
    ['another purpose', withClaims({ purpose: 'signalling' })],
    ['an over-long lifetime', withClaims({ expires_at: 61001 })],
  ])('refuses %s without reading the body', async (_name, headers) => {
    const store = recordingStore()
    const { req, event } = exchange(headers)
    await expect(
      createTelemetryHttpHandler(store, 1000)(event),
    ).resolves.toEqual(invalid)
    expect(req.readableFlowing).toBeNull()
    expect(store.commitTelemetryWithProof).not.toHaveBeenCalled()
    expect(store.issueTelemetryChallenge).not.toHaveBeenCalled()
  })

  it.each(['x-telemetry-challenge', 'x-telemetry-signature'] as const)(
    'refuses %s on the challenge target',
    async (name) => {
      const store = recordingStore()
      const { req, event } = exchange(
        { ...identity, [name]: signed[name] },
        challengePath,
      )
      await expect(
        createTelemetryHttpHandler(store, 1000)(event),
      ).resolves.toEqual(invalid)
      expect(req.readableFlowing).toBeNull()
      expect(store.issueTelemetryChallenge).not.toHaveBeenCalled()
    },
  )

  it.each([
    [ingest, signed],
    [challengePath, identity],
  ])('never hands an oversized body from %s to the store', async (url, h) => {
    const store = recordingStore()
    const { event } = exchange(h, url, Buffer.alloc(65537, 'a'))
    await expect(
      createTelemetryHttpHandler(store, 1000)(event),
    ).resolves.toEqual(invalid)
    expect(store.commitTelemetryWithProof).not.toHaveBeenCalled()
    expect(store.issueTelemetryChallenge).not.toHaveBeenCalled()
  })

  it('keeps a thrown store error out of the response and does not retry', async () => {
    const store = recordingStore()
    store.commitTelemetryWithProof.mockRejectedValue(
      new Error('synthetic-secret aaa.bbb.ccc'),
    )
    await expect(
      createTelemetryHttpHandler(store, 1000)(exchange(signed).event),
    ).resolves.toEqual(invalid)
    expect(store.commitTelemetryWithProof).toHaveBeenCalledOnce()
  })

  it('does not report success for the other operation’s decision', async () => {
    const store = recordingStore()
    store.commitTelemetryWithProof.mockResolvedValue({
      ok: true,
      kind: 'challenge',
      challenge,
    })
    await expect(
      createTelemetryHttpHandler(store, 1000)(exchange(signed).event),
    ).resolves.toEqual({
      status: 503,
      body: { error: 'Telemetria indisponível.' },
    })
  })
})
