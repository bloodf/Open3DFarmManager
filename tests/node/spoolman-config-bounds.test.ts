import test from 'node:test'
import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { SpoolmanConfig } from '../../packages/connector/src/spoolman/config.ts'
import { createSpoolmanProvider } from '../../packages/connector/src/runtime/spoolman-provider.ts'

const ORIGIN = 'http://spoolman.invalid:7912'
const SECRET = 'synthetic-secret-5f1c'
const base = {
  origin: ORIGIN,
  farmId: '00000000-0000-4000-8000-000000000001',
  serviceId: '00000000-0000-4000-8000-000000000002',
}

function rejects(change: Record<string, unknown>, field: string) {
  const result = SpoolmanConfig.safeParse({ ...base, ...change })
  assert.equal(result.success, false, `${field}: ${inspect(change)}`)
  assert.deepEqual(
    result.error?.issues.map((issue) => issue.path.join('.')),
    [field],
  )
}

test('a minimal config gains only the default limit', () => {
  assert.deepEqual(SpoolmanConfig.parse(base), { ...base, limit: 200 })
})

test('canonical http and https origins are kept exactly as written', () => {
  for (const origin of [
    'http://spoolman.invalid',
    'https://spoolman.invalid',
    ORIGIN,
    'https://spoolman.invalid:8443',
    'http://[::1]:7912',
  ])
    assert.equal(SpoolmanConfig.parse({ ...base, origin }).origin, origin)
})

test('origins that carry credentials or more than an origin are refused', () => {
  for (const origin of [
    `http://user:${SECRET}@spoolman.invalid`,
    `http://${SECRET}@spoolman.invalid`,
    `http://:${SECRET}@spoolman.invalid`,
    'http://@spoolman.invalid',
    'http://spoolman.invalid/',
    'http://spoolman.invalid/api/v1',
    `http://spoolman.invalid?token=${SECRET}`,
    'http://spoolman.invalid?',
    `http://spoolman.invalid#${SECRET}`,
    'http://spoolman.invalid#',
  ])
    rejects({ origin }, 'origin')
})

test('non-canonical spellings are refused instead of being rewritten', () => {
  for (const origin of [
    'HTTP://spoolman.invalid',
    'http://Spoolman.invalid',
    'http://spoolman.invalid:80',
    'https://spoolman.invalid:443',
    'http://spoolman.invalid:07912',
    'http://127.1',
    'http://2130706433',
    'http://[0:0::1]',
    'http:spoolman.invalid',
    'http:\\\\spoolman.invalid',
    ' http://spoolman.invalid',
    'http://spoolman.invalid\n',
    'http://spool\tman.invalid',
  ])
    rejects({ origin }, 'origin')
})

test('other schemes and unparseable origins are refused', () => {
  for (const origin of [
    '',
    'null',
    'spoolman.invalid',
    '//spoolman.invalid',
    'http://',
    'http://spoolman.invalid:65536',
    'ws://spoolman.invalid',
    'wss://spoolman.invalid',
    'ftp://spoolman.invalid',
    'file:///run/spoolman.sock',
    'blob:http://spoolman.invalid',
    'javascript:alert(1)',
  ])
    rejects({ origin }, 'origin')
  for (const origin of [undefined, null, 7912, new URL(ORIGIN), [ORIGIN]])
    rejects({ origin }, 'origin')
})

test('the origin length limit is 2048 characters', () => {
  const longest = `http://${'a'.repeat(2048 - 'http://'.length)}`
  assert.equal(longest.length, 2048)
  assert.equal(
    SpoolmanConfig.parse({ ...base, origin: longest }).origin,
    longest,
  )
  rejects({ origin: `${longest}a` }, 'origin')
})

test('farm and service identities are required UUIDs', () => {
  for (const field of ['farmId', 'serviceId'])
    for (const value of [
      undefined,
      null,
      '',
      '*',
      SECRET,
      `${base.farmId} `,
      `${base.farmId}${SECRET}`,
      base.farmId.replaceAll('-', ''),
      [base.farmId],
    ])
      rejects({ [field]: value }, field)
})

test('the page limit stays an integer from 1 to 200', () => {
  for (const limit of [1, 200])
    assert.equal(SpoolmanConfig.parse({ ...base, limit }).limit, limit)
  assert.equal(SpoolmanConfig.parse({ ...base, limit: undefined }).limit, 200)
  for (const limit of [
    0,
    -1,
    201,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    null,
    '50',
    true,
  ])
    rejects({ limit }, 'limit')
})

test('private file paths are bounded non-empty strings when present', () => {
  for (const field of ['credentialFile', 'assignmentsFile'] as const) {
    for (const value of ['a', 'a'.repeat(4096)])
      assert.equal(
        SpoolmanConfig.parse({ ...base, [field]: value })[field],
        value,
      )
    for (const value of [
      '',
      'a'.repeat(4097),
      null,
      false,
      0,
      ['/synthetic/credential.json'],
      { token: SECRET },
    ])
      rejects({ [field]: value }, field)
  }
})

test('inline credentials and unknown settings are refused, not stripped', () => {
  for (const key of [
    'token',
    'username',
    'password',
    'authorization',
    'headers',
    'credential',
    'allowedOrigins',
  ]) {
    const result = SpoolmanConfig.safeParse({ ...base, [key]: SECRET })
    assert.equal(result.success, false, key)
    assert.equal(result.error?.issues[0]?.code, 'unrecognized_keys', key)
  }
  // JSON.parse creates an own "__proto__" key, as a config file could.
  const polluted: unknown = JSON.parse(
    `${JSON.stringify(base).slice(0, -1)},"__proto__":{"limit":1}}`,
  )
  assert.equal(SpoolmanConfig.safeParse(polluted).success, false)
})

test('validation errors never repeat the rejected values', () => {
  const result = SpoolmanConfig.safeParse({
    origin: `https://user:${SECRET}@spoolman.invalid/${SECRET}?k=${SECRET}`,
    farmId: SECRET,
    serviceId: SECRET,
    limit: SECRET,
    credentialFile: SECRET.repeat(400),
    assignmentsFile: { password: SECRET },
    token: SECRET,
    password: SECRET,
  })
  assert.equal(result.success, false)
  for (const text of [
    result.error!.message,
    String(result.error),
    JSON.stringify(result.error!.issues),
    inspect(result.error, { depth: 8 }),
  ])
    assert.equal(text.includes(SECRET), false)
})

test('origin-only callers get the same refusals without echoing input', () => {
  assert.equal(SpoolmanConfig.shape.origin.parse(ORIGIN), ORIGIN)
  for (const origin of [
    `http://user:${SECRET}@spoolman.invalid`,
    `http://spoolman.invalid/${SECRET}`,
    `ftp://${SECRET}.invalid`,
  ])
    assert.throws(
      () => SpoolmanConfig.shape.origin.parse(origin),
      (error: Error) =>
        !`${error.message}\n${inspect(error, { depth: 8 })}`.includes(SECRET),
    )
})

test('the provider refuses a bad config before any request or socket', (context) => {
  const contacted: string[] = []
  const controller = new AbortController()
  // An accidentally accepted config must not leave reconnect timers running.
  context.after(() => controller.abort())
  for (const change of [
    { origin: `http://user:${SECRET}@spoolman.invalid` },
    { origin: `${ORIGIN}/` },
    { limit: 201 },
    { farmId: '*' },
    { credentialFile: '' },
    { token: SECRET },
  ])
    assert.throws(
      () =>
        createSpoolmanProvider({
          config: { ...base, limit: 200, ...change },
          signal: controller.signal,
          transport: {
            fetch: (async (url: URL | string) => {
              contacted.push(String(url))
              throw new Error('unexpected request')
            }) as typeof fetch,
            socket: (url) => {
              contacted.push(url)
              throw new Error('unexpected socket')
            },
          },
        }),
      (error: Error) =>
        !`${error.message}\n${inspect(error, { depth: 8 })}`.includes(SECRET),
      inspect(change),
    )
  assert.deepEqual(contacted, [])
})
