import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import { hashClientSecret } from '../../apps/farm/server/services/integration-apps.ts'
import {
  IntegrationAuth,
  parseIntegrationTokenConfig,
} from '../../apps/farm/server/utils/integration-auth.ts'
import {
  authorizeIntegrationRequest,
  integrationTokenRequest,
} from '../../apps/farm/server/utils/integration-auth-http.ts'
import { IntegrationLimits } from '../../apps/farm/server/utils/integration-auth-limits.ts'

const tokenUrl = 'http://localhost/api/integrations/v1/oauth/token'
const formType = 'application/x-www-form-urlencoded'
const signingKey = Buffer.alloc(32, 9)

/** Records every step past input validation: runtime, limiter and issuing. */
function tokenProbe() {
  const calls: string[] = []
  const issued: { id: string; secret: string; scope?: string[] }[] = []
  const limits = new IntegrationLimits(() => 0)
  const take = limits.take.bind(limits)
  limits.take = (key, limit) => {
    calls.push('limit')
    return take(key, limit)
  }
  const runtime = () => {
    calls.push('runtime')
    return {
      store: {
        async findActiveCredential() {
          calls.push('lookup')
          return null
        },
      },
      async issue(id: string, secret: string, scope?: string[]) {
        calls.push('issue')
        issued.push({ id, secret, ...(scope ? { scope } : {}) })
        return 'invalid_client' as const
      },
    } as never
  }
  return {
    calls,
    issued,
    send(body: BodyInit, headers: Record<string, string> = {}) {
      return integrationTokenRequest(
        new Request(tokenUrl, {
          method: 'POST',
          headers: { 'content-type': formType, ...headers },
          body,
          duplex: 'half',
        } as RequestInit),
        runtime,
        limits,
      )
    },
  }
}

const form = (fields: Record<string, string> = {}) =>
  new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: 'client',
    client_secret: 'secret',
    ...fields,
  }).toString()
const grantOnly = 'grant_type=client_credentials'
const basic = (decoded: string | Buffer) =>
  'Basic ' + Buffer.from(decoded).toString('base64')
const everyStep = ['runtime', 'lookup', 'limit', 'issue']

async function refused(
  body: BodyInit,
  error: string,
  headers: Record<string, string> = {},
) {
  const probe = tokenProbe()
  const response = await probe.send(body, headers)
  assert.equal(response.status, error === 'invalid_client' ? 401 : 400)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { error })
  assert.deepEqual(probe.calls, [], 'refused before any further processing')
}

async function accepted(body: string, headers: Record<string, string> = {}) {
  const probe = tokenProbe()
  await probe.send(body, headers)
  assert.deepEqual(probe.calls, everyStep)
  return probe.issued[0]!
}

test('client_secret_post lengths are accepted at the bound and refused past it', async () => {
  const id = 'i'.repeat(128)
  const secret = 's'.repeat(256)
  assert.deepEqual(
    await accepted(form({ client_id: id, client_secret: secret })),
    { id, secret },
  )
  for (const fields of [
    { client_id: id + 'i' },
    { client_secret: secret + 's' },
    { client_id: '' },
    { client_secret: '' },
  ])
    await refused(form(fields), 'invalid_client')
  await refused(grantOnly + '&client_secret=secret', 'invalid_client')
  await refused(grantOnly + '&client_id=client', 'invalid_client')
})

test('client_secret_basic applies the same lengths after decoding', async () => {
  const id = 'i'.repeat(128)
  const secret = 's'.repeat(256)
  assert.deepEqual(
    await accepted(grantOnly, { authorization: basic(id + ':' + secret) }),
    { id, secret },
  )
  for (const pair of [id + 'i:secret', 'client:' + secret + 's'])
    await refused(grantOnly, 'invalid_client', { authorization: basic(pair) })
})

test('an oversized Basic header is refused even if its decoded values would fit', async () => {
  // 200 three-byte characters are within the 256-character secret bound.
  const header = basic('client:' + encodeURIComponent('€'.repeat(200)))
  assert.ok(header.length > 'Basic '.length + 2048)
  await refused(grantOnly, 'invalid_client', { authorization: header })
})

test('malformed Basic credentials are refused before the runtime is built', async () => {
  const canonical = Buffer.from('client:secrets').toString('base64')
  assert.ok(canonical.endsWith('='))
  for (const authorization of [
    '',
    'Basic',
    'Basic ',
    'Bearer ' + canonical,
    'Basic ' + canonical.replace(/=+$/, ''),
    'Basic ' + canonical + '=',
    'Basic not*base64',
    basic('client-without-separator'),
    basic(':secret'),
    basic('client:'),
    basic('client:%'),
    basic('%zz:secret'),
    basic('client:%C0%AF'),
    basic(Buffer.from([0x63, 0x3a, 0xff])),
  ])
    await refused(grantOnly, 'invalid_client', { authorization })
})

test('the token body is bounded by 4096 bytes', async () => {
  const prefix = form() + '&padding='
  const atBound = prefix + 'p'.repeat(4096 - prefix.length)
  assert.equal(Buffer.byteLength(atBound), 4096)
  await accepted(atBound)
  await refused(atBound + 'p', 'invalid_request')

  // Fewer than 4096 characters, but more than 4096 bytes.
  const multibyte = prefix + 'é'.repeat(2048)
  assert.ok(multibyte.length < 4096)
  await refused(multibyte, 'invalid_request')
})

test('an endless token body is cancelled soon after the bound', async () => {
  const chunk = new TextEncoder().encode('p'.repeat(1024))
  let pulls = 0
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls++
      // Ends eventually, so a missing bound fails the test instead of hanging.
      if (pulls > 1000) controller.close()
      else controller.enqueue(chunk)
    },
    cancel() {
      cancelled = true
    },
  })
  await refused(body, 'invalid_request')
  assert.equal(cancelled, true)
  assert.ok(pulls <= 8, 'read ' + pulls + ' chunks')
})

test('malformed encoding, media type and repeated fields are refused', async () => {
  for (const body of [
    form() + '&padding=%',
    form() + '&padding=%zz',
    form() + '&padding=%FF',
    new Uint8Array([...new TextEncoder().encode(form() + '&p='), 0xff]),
    form() + '&client_secret=other',
    form() + '&client_id=client',
    form() + '&%63lient_id=other',
  ])
    await refused(body, 'invalid_request')
  await refused(form(), 'invalid_request', {
    'content-type': 'application/json',
  })
  await refused(form(), 'invalid_request', { 'content-encoding': 'gzip' })
})

test('scope is bounded and well formed before credentials are examined', async () => {
  const scope = 'a'.repeat(512)
  assert.deepEqual((await accepted(form({ scope }))).scope, [scope])
  for (const invalid of [
    scope + 'a',
    '',
    ' printers:read',
    'printers:read ',
    'printers:read  jobs:read',
    'printers:read\tjobs:read',
    'printers:"read"',
    'printers\\read',
    'impressões:ler',
  ])
    await refused(form({ scope: invalid }), 'invalid_scope')
})

function authProbe() {
  const calls: string[] = []
  const store = {
    async findActiveCredential() {
      calls.push('lookup')
      return null
    },
    async effectiveGrants() {
      calls.push('grants')
      return []
    },
    async activePrinterFarm() {
      return null
    },
    async readPrinter() {
      calls.push('printer')
      return null
    },
  }
  const auth = new IntegrationAuth(
    store,
    parseIntegrationTokenConfig({
      signingKey: signingKey.toString('base64url'),
      tokenTtlSeconds: 60,
    }),
    () => 1_000,
  )
  return { auth, calls }
}

/** Correctly signed, so only the shape and length checks can refuse it. */
function signed(context: string, claims: unknown, payloadLength: number) {
  const json = JSON.stringify(claims)
  // Trailing JSON whitespace sets the base64url length without changing claims.
  const bytes = Math.floor((payloadLength * 3) / 4)
  const payload = Buffer.from(json.padEnd(bytes)).toString('base64url')
  assert.equal(payload.length, payloadLength)
  const signature = createHmac('sha256', signingKey)
    .update(context + payload)
    .digest('base64url')
  return payload + '.' + signature
}

test('a signed access token past its payload bound never reaches the store', async () => {
  const claims = { clientId: 'client', exp: 2_000 }
  const sign = (length: number) =>
    signed('openfarm-integrations-v1.', claims, length)

  const atBound = authProbe()
  assert.equal(await atBound.auth.verify(sign(1024)), null)
  assert.deepEqual(atBound.calls, ['lookup'])

  const past = authProbe()
  assert.equal(await past.auth.verify(sign(1026)), null)
  assert.deepEqual(past.calls, [])
})

test('malformed access tokens never reach the store', async () => {
  const token = signed(
    'openfarm-integrations-v1.',
    { clientId: 'client', exp: 2_000 },
    128,
  )
  const [payload, signature] = token.split('.') as [string, string]
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  // Same signature bytes written with a non-canonical final character.
  const alias =
    signature.slice(0, -1) + alphabet[alphabet.indexOf(signature.at(-1)!) + 1]
  assert.deepEqual(
    Buffer.from(alias, 'base64url'),
    Buffer.from(signature, 'base64url'),
  )
  const probe = authProbe()
  for (const invalid of [
    '',
    payload,
    '.' + signature,
    payload + '.',
    token + '.',
    token + 'A',
    token.slice(0, -1),
    token + '\n',
    ' ' + token,
    payload + '=.' + signature,
    payload + '.' + alias,
  ])
    assert.equal(await probe.auth.verify(invalid), null, invalid)
  assert.deepEqual(probe.calls, [])
})

test('a signed camera ticket past its payload bound reads no printer', async () => {
  const claims = ['app', 'printer', 'grant', 2_000]
  const sign = (length: number) =>
    signed('openfarm-camera-link-v1.', claims, length)

  const atBound = authProbe()
  assert.equal(await atBound.auth.redeemCameraTicket(sign(260)), null)
  assert.deepEqual(atBound.calls, ['printer'])

  const past = authProbe()
  assert.equal(await past.auth.redeemCameraTicket(sign(262)), null)
  assert.deepEqual(past.calls, [])
})

test('a Bearer header that is oversized or malformed builds no runtime', async () => {
  let runtimes = 0
  const authorize = async (authorization: string) => {
    const result = await authorizeIntegrationRequest(
      new Request('http://localhost/api/integrations/v1/printers', {
        headers: { authorization },
      }),
      '/printers',
      () => {
        runtimes++
        return { verify: async () => null } as never
      },
      new IntegrationLimits(() => 0),
    )
    assert.ok(result instanceof Response)
    assert.equal(result.status, 401)
  }
  for (const invalid of [
    'Bearer ' + 'a'.repeat(4097),
    'Bearer',
    'Bearer two words',
    'Bearer a+b',
    'Bearer a/b',
    'Bearer abc=',
    'Basic abc',
  ])
    await authorize(invalid)
  assert.equal(runtimes, 0)
  await authorize('Bearer ' + 'a'.repeat(4096))
  assert.equal(runtimes, 1)
})

test('an exhausted bucket stops secret verification and issuing', async () => {
  const secret = 'fixture-secret'
  let grantReads = 0
  let lookups = 0
  const auth = new IntegrationAuth(
    {
      async findActiveCredential() {
        lookups++
        return {
          id: 'credential',
          appId: 'app',
          clientId: 'client',
          secretHash: hashClientSecret(secret),
          createdAt: 0,
          revokedAt: null,
        }
      },
      async effectiveGrants() {
        grantReads++
        return []
      },
      async activePrinterFarm() {
        return null
      },
    },
    parseIntegrationTokenConfig({
      signingKey: signingKey.toString('base64url'),
      tokenTtlSeconds: 60,
    }),
  )
  const limits = new IntegrationLimits(() => 0)
  const exchange = () =>
    integrationTokenRequest(
      new Request(tokenUrl, {
        method: 'POST',
        headers: { 'content-type': formType },
        body: form({ client_secret: secret }),
      }),
      () => auth,
      limits,
    )
  for (let attempt = 0; attempt < 30; attempt++)
    assert.equal((await exchange()).status, 200)
  assert.deepEqual({ lookups, grantReads }, { lookups: 60, grantReads: 30 })
  assert.equal((await exchange()).status, 429)
  // Only the lookup that selects the bucket; issuing never starts.
  assert.deepEqual({ lookups, grantReads }, { lookups: 61, grantReads: 30 })
})

test('refused calls and a clock that moves backwards grant no extra tokens', () => {
  let now = 600_000
  const limits = new IntegrationLimits(() => now)
  assert.equal(limits.take('key', 2).allowed, true)
  assert.equal(limits.take('key', 2).allowed, true)
  for (let attempt = 0; attempt < 5; attempt++)
    assert.deepEqual(limits.take('key', 2), {
      allowed: false,
      limit: 2,
      remaining: 0,
      reset: 60,
      retry: 30,
    })
  now = 0
  assert.equal(limits.take('key', 2).allowed, false)
  now = 29_999
  assert.equal(limits.take('key', 2).allowed, false)
  // Catching up to time already counted earns nothing.
  now = 30_000
  assert.equal(limits.take('key', 2).allowed, false)
  now = 600_000
  assert.equal(limits.take('key', 2).allowed, false)
  now = 629_999
  assert.equal(limits.take('key', 2).allowed, false)
  now = 630_000
  assert.equal(limits.take('key', 2).allowed, true)
  assert.equal(limits.take('key', 2).allowed, false)

  // A long idle period refills to the limit and no further.
  now += 3_600_000
  assert.equal(limits.take('key', 2).remaining, 1)
  assert.equal(limits.take('key', 2).remaining, 0)
  assert.equal(limits.take('key', 2).allowed, false)
})

test('at capacity, idle buckets are dropped before an active exhausted one', () => {
  let now = 0
  const limits = new IntegrationLimits(() => now)
  // The oldest entry, so insertion-order eviction alone would drop it.
  limits.take('busy', 2)
  for (let index = 1; index < 10_000; index++) limits.take('idle-' + index, 2)
  now = 59_999
  assert.equal(limits.take('busy', 2).allowed, true)
  assert.equal(limits.take('busy', 2).allowed, true)
  now = 60_000
  assert.equal(limits.take('newcomer', 2).allowed, true)
  // A recreated bucket would be full again; this one is still exhausted.
  assert.equal(limits.take('busy', 2).allowed, false)
})
