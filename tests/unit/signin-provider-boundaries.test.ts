import {
  beforeEach,
  describe,
  expect,
  test,
  vi,
  type MockInstance,
} from 'vitest'
import type { RequestEvent } from 'nuxt/server'
import {
  signInProvidersGet,
  signInProvidersGooglePut,
} from '../../apps/farm/server/services/sign-in-providers.ts'
import { MemorySignInProviderStore } from '../../apps/farm/server/storage/sign-in-provider.ts'

const boundary = vi.hoisted(() => ({
  runtime: vi.fn(),
  session: vi.fn(),
  reset: vi.fn(),
}))
vi.mock('nuxt/server', () => ({
  createError: (input: { status: number; message: string }) =>
    Object.assign(new Error(input.message), input),
}))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: boundary.runtime,
}))
// The real mutation and limit guards stay in place; only the sealed session is doubled.
vi.mock(
  '../../apps/farm/server/services/authenticated-session.ts',
  async (original) => ({
    ...(await original<object>()),
    authenticatedSession: boundary.session,
  }),
)
vi.mock('../../apps/farm/server/utils/oidc-client.ts', () => ({
  resetOidcConfiguration: boundary.reset,
}))

const MASTER = 'synthetic-master-key-32-characters-min'
const ORIGIN = 'https://farm.example.test'
const CLIENT_ID = 'synthetic.apps.googleusercontent.com'
const SECRET = 'synthetic-client-secret-value'
const NEW_SECRET = 'synthetic-rotated-secret-value'

let store: MemorySignInProviderStore
let adminGet: MockInstance<MemorySignInProviderStore['adminGet']>
let adminPut: MockInstance<MemorySignInProviderStore['adminPut']>
const consumeLimit = vi.fn<(kind: string, key: string) => Promise<boolean>>()

beforeEach(() => {
  store = new MemorySignInProviderStore(MASTER)
  store.setActor('owner-1', 'owner')
  store.setActor('operator-1', 'operator')
  adminGet = vi.spyOn(store, 'adminGet')
  adminPut = vi.spyOn(store, 'adminPut')
  boundary.reset.mockReset()
  boundary.session.mockReset().mockResolvedValue({ accountId: 'owner-1' })
  consumeLimit.mockReset().mockResolvedValue(true)
  boundary.runtime.mockReset().mockReturnValue({
    origin: ORIGIN,
    signInProviders: store,
    credentials: { consumeLimit },
  })
})

/** Seeds an enabled provider and forgets the calls made while seeding. */
async function configured() {
  await store.adminPut('owner-1', ORIGIN, {
    enabled: true,
    clientId: CLIENT_ID,
    clientSecret: SECRET,
  })
  adminPut.mockClear()
  return store.inspect()
}

function putEvent(
  body: string,
  headers: Record<string, string> = {},
): RequestEvent {
  return {
    req: new Request(ORIGIN + '/api/admin/sign-in-providers/google', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        ...headers,
      },
      body,
    }),
    res: { headers: new Headers() },
  } as RequestEvent
}

const put = (value: unknown) =>
  signInProvidersGooglePut(putEvent(JSON.stringify(value)))

function getEvent(headers: Record<string, string> = {}): RequestEvent {
  return {
    req: new Request(ORIGIN + '/api/admin/sign-in-providers', { headers }),
    res: { headers: new Headers() },
  } as RequestEvent
}

async function refusal(pending: Promise<unknown>) {
  const error = await pending.then(
    () => {
      throw new Error('expected a refusal')
    },
    (reason: Error & { status?: number }) => reason,
  )
  return { status: error.status, message: error.message }
}

const INVALID = { status: 400, message: 'Configuração do provedor inválida.' }

async function expectUntouched(
  before: ReturnType<MemorySignInProviderStore['inspect']>,
) {
  expect(adminPut).not.toHaveBeenCalled()
  expect(boundary.reset).not.toHaveBeenCalled()
  expect(store.inspect()).toEqual(before)
  expect((await store.runtimeCredentials())?.clientSecret).toBe(SECRET)
}

describe('malformed Google provider writes', () => {
  const base = { enabled: true, clientId: CLIENT_ID }

  test.each([
    ['snake_case secret', { ...base, client_secret: NEW_SECRET }],
    ['miscased secret', { ...base, clientsecret: NEW_SECRET }],
    ['custom issuer', { ...base, issuer: 'https://idp.example.test' }],
    ['custom redirect', { ...base, redirectUri: 'https://x.example.test/cb' }],
    ['PKCE downgrade', { ...base, pkce: false }],
    ['stored-secret flag', { ...base, hasClientSecret: false }],
  ])('refuses an unsupported field: %s', async (_name, body) => {
    const before = await configured()
    expect(await refusal(put(body))).toEqual(INVALID)
    expect(adminGet).not.toHaveBeenCalled()
    await expectUntouched(before)
  })

  test('refuses an own __proto__ field from raw JSON', async () => {
    const before = await configured()
    const text = `{"enabled":false,"clientId":"${CLIENT_ID}","__proto__":{}}`
    expect(await refusal(signInProvidersGooglePut(putEvent(text)))).toEqual(
      INVALID,
    )
    await expectUntouched(before)
  })

  test.each([
    ['empty body', ''],
    ['truncated JSON', `{"clientSecret":"${NEW_SECRET}"`],
    ['form encoding', `enabled=true&clientSecret=${NEW_SECRET}`],
    ['null', 'null'],
    ['array', `[true,"${CLIENT_ID}"]`],
    ['string', `"${NEW_SECRET}"`],
    ['missing enabled', `{"clientId":"x","clientSecret":"${NEW_SECRET}"}`],
    ['string enabled', '{"enabled":"false","clientId":"x"}'],
    ['numeric client id', '{"enabled":false,"clientId":7}'],
    ['null secret', '{"enabled":false,"clientId":"x","clientSecret":null}'],
    [
      'object secret',
      '{"enabled":false,"clientId":"x","clientSecret":{"keep":true}}',
    ],
    ['enabled without client id', '{"enabled":true,"clientId":""}'],
  ])('refuses %s without echoing input', async (_name, text) => {
    const before = await configured()
    expect(await refusal(signInProvidersGooglePut(putEvent(text)))).toEqual(
      INVALID,
    )
    await expectUntouched(before)
  })

  // The form's own placeholder texts, display masks, and pasted whitespace.
  test.each([
    'Segredo já salvo (deixe em branco para manter)',
    'Cole o segredo do projeto Google Cloud',
    '••••••••',
    ' ',
    NEW_SECRET + '\n',
    's'.repeat(513),
  ])('never stores the unusable secret %j', async (clientSecret) => {
    const before = await configured()
    expect(await refusal(put({ ...base, clientSecret }))).toEqual(INVALID)
    await expectUntouched(before)
  })

  test('refuses an oversized body even when its JSON is otherwise valid', async () => {
    const before = await configured()
    const text = JSON.stringify(base) + ' '.repeat(4001)
    expect(await refusal(signInProvidersGooglePut(putEvent(text)))).toEqual(
      INVALID,
    )
    await expectUntouched(before)
  })

  test.each<Record<string, string>>([
    { 'content-type': 'text/plain' },
    { 'content-type': 'application/x-www-form-urlencoded' },
    { 'content-encoding': 'gzip' },
  ])('refuses the representation %j', async (headers) => {
    const before = await configured()
    const event = putEvent(JSON.stringify(base), headers)
    expect(await refusal(signInProvidersGooglePut(event))).toMatchObject({
      status: 415,
    })
    expect(event.req.bodyUsed).toBe(false)
    expect(adminGet).not.toHaveBeenCalled()
    await expectUntouched(before)
  })
})

describe('secret retention and representation', () => {
  test.each([{}, { clientSecret: '' }])(
    'keeps the sealed secret for %j and never returns it',
    async (extra) => {
      const before = await configured()
      const event = putEvent(
        JSON.stringify({ enabled: true, clientId: CLIENT_ID, ...extra }),
        { 'content-type': 'application/json; charset=utf-8' },
      )
      const result = await signInProvidersGooglePut(event)
      expect(adminPut).toHaveBeenCalledExactlyOnceWith('owner-1', ORIGIN, {
        enabled: true,
        clientId: CLIENT_ID,
      })
      expect(store.inspect().sealedSecret).toEqual(before.sealedSecret)
      expect(result.provider.hasClientSecret).toBe(true)
      expect(result.provider).not.toHaveProperty('clientSecret')
      expect(JSON.stringify(result)).not.toContain(SECRET)
      expect(event.res.headers.get('cache-control')).toBe('no-store')
      expect(boundary.reset).toHaveBeenCalledTimes(1)
    },
  )

  test('rotates the secret without returning either value', async () => {
    await configured()
    const result = await put({
      enabled: true,
      clientId: CLIENT_ID,
      clientSecret: NEW_SECRET,
    })
    expect(JSON.stringify(result)).not.toContain(NEW_SECRET)
    expect(JSON.stringify(result)).not.toContain(SECRET)
    expect((await store.runtimeCredentials())?.clientSecret).toBe(NEW_SECRET)
  })

  test('reads expose only whether a secret exists', async () => {
    await configured()
    const event = getEvent()
    const result = await signInProvidersGet(event)
    expect(result.providers).toHaveLength(1)
    expect(Object.keys(result.providers[0]!).sort()).toEqual([
      'clientId',
      'emailVerifiedRequired',
      'enabled',
      'hasClientSecret',
      'id',
      'issuer',
      'pkce',
      'redirectUri',
      'scopes',
    ])
    expect(JSON.stringify(result)).not.toContain(SECRET)
    expect(JSON.stringify(result)).not.toContain(MASTER)
    expect(event.res.headers.get('cache-control')).toBe('no-store')
  })

  test.each([{}, { clientSecret: '' }])(
    'cannot enable an unconfigured provider with %j',
    async (extra) => {
      expect(
        await refusal(put({ enabled: true, clientId: CLIENT_ID, ...extra })),
      ).toEqual(INVALID)
      expect(adminPut).not.toHaveBeenCalled()
      expect(boundary.reset).not.toHaveBeenCalled()
      expect(await store.publicStatus()).toEqual({
        enabled: false,
        reason: 'disabled',
      })
      expect(await store.runtimeCredentials()).toBeNull()
    },
  )

  test('disabling stops credential use while retaining the secret', async () => {
    const before = await configured()
    await put({ enabled: false, clientId: '' })
    expect(await store.runtimeCredentials()).toBeNull()
    expect(store.inspect().sealedSecret).toEqual(before.sealedSecret)
    expect(boundary.reset).toHaveBeenCalledTimes(1)
  })
})

describe('refusals before provider settings are used', () => {
  const body = { enabled: false, clientId: '' }

  test('an account that is not an installation admin gets 404', async () => {
    const before = await configured()
    boundary.session.mockResolvedValue({ accountId: 'operator-1' })
    expect(await refusal(signInProvidersGet(getEvent()))).toMatchObject({
      status: 404,
    })
    expect(await refusal(put(body))).toMatchObject({ status: 404 })
    await expectUntouched(before)
  })

  test('a deployment without a provider store gets 404 for both routes', async () => {
    boundary.runtime.mockReturnValue({ origin: ORIGIN })
    expect(await refusal(signInProvidersGet(getEvent()))).toMatchObject({
      status: 404,
    })
    expect(await refusal(put(body))).toMatchObject({ status: 404 })
    expect(boundary.session).not.toHaveBeenCalled()
    expect(boundary.reset).not.toHaveBeenCalled()
  })

  test.each(['', 'null', 'https://evil.example.test'])(
    'a write from origin %j is refused before authentication',
    async (origin) => {
      const before = await configured()
      const event = putEvent(JSON.stringify(body), { origin })
      expect(await refusal(signInProvidersGooglePut(event))).toMatchObject({
        status: 403,
      })
      expect(boundary.session).not.toHaveBeenCalled()
      await expectUntouched(before)
    },
  )

  test('a cross-origin read is refused before authentication', async () => {
    const event = getEvent({ origin: 'https://evil.example.test' })
    expect(await refusal(signInProvidersGet(event))).toMatchObject({
      status: 403,
    })
    expect(boundary.session).not.toHaveBeenCalled()
    expect(adminGet).not.toHaveBeenCalled()
  })

  test('an unauthenticated request never reaches the store', async () => {
    const before = await configured()
    boundary.session.mockRejectedValue(
      Object.assign(new Error('unauthorized'), { status: 401 }),
    )
    expect(await refusal(signInProvidersGet(getEvent()))).toMatchObject({
      status: 401,
    })
    expect(await refusal(put(body))).toMatchObject({ status: 401 })
    expect(adminGet).not.toHaveBeenCalled()
    expect(consumeLimit).not.toHaveBeenCalled()
    await expectUntouched(before)
  })

  test.each([
    [429, () => consumeLimit.mockResolvedValue(false)],
    [503, () => consumeLimit.mockRejectedValue(new Error('storage detail'))],
  ])('the limiter fails closed with %i', async (status, arrange) => {
    const before = await configured()
    arrange()
    expect(await refusal(signInProvidersGet(getEvent()))).toMatchObject({
      status,
    })
    expect(await refusal(put(body))).toMatchObject({ status })
    expect(consumeLimit).toHaveBeenCalledWith('a', 'sign-in-providers:owner-1')
    expect(adminGet).not.toHaveBeenCalled()
    await expectUntouched(before)
  })

  test('a write refused or failed by storage is not retried or applied', async () => {
    const before = await configured()
    // Authority can be revoked between the admin read and the write.
    adminPut.mockResolvedValueOnce(null)
    expect(await refusal(put(body))).toEqual(INVALID)
    adminPut.mockRejectedValueOnce(new Error('storage unavailable'))
    await expect(put(body)).rejects.toThrow('storage unavailable')
    expect(adminPut).toHaveBeenCalledTimes(2)
    expect(boundary.reset).not.toHaveBeenCalled()
    expect(store.inspect()).toEqual(before)
  })
})
