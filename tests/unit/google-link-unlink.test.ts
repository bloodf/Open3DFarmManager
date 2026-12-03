import { expect, test, vi } from 'vitest'
import {
  createApp,
  defineEventHandler,
  toWebHandler,
  toWebRequest,
  useSession,
  type H3Event,
} from 'h3'
import {
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_ATTRIBUTES,
} from '../../apps/farm/server/utils/auth/boundary.ts'

const boundary = vi.hoisted(() => ({
  events: new WeakMap<object, H3Event>(),
  runtime: vi.fn(),
  finish: vi.fn(),
  configuration: vi.fn(),
}))
vi.mock('nuxt/server', async () => {
  const h3 = await import('h3')
  const nativeEvent = (event: object) => {
    const native = boundary.events.get(event)
    if (!native) throw new Error('Missing HTTP event')
    return native
  }
  return {
    createError: h3.createError,
    deleteCookie: (
      event: object,
      name: string,
      options: Parameters<typeof h3.deleteCookie>[2],
    ) => h3.deleteCookie(nativeEvent(event), name, options),
    getCookie: (event: object, name: string) =>
      h3.getCookie(nativeEvent(event), name),
    getRequestIP: (event: object) => h3.getRequestIP(nativeEvent(event)),
    useSession: (event: object, options: Parameters<typeof h3.useSession>[1]) =>
      h3.useSession(nativeEvent(event), options),
  }
})
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: boundary.runtime,
}))
vi.mock('../../apps/farm/server/utils/oidc-client.ts', () => ({
  oidcConfiguration: boundary.configuration,
}))
vi.mock('../../apps/farm/server/utils/oidc-google.ts', async (original) => {
  const actual =
    await original<
      typeof import('../../apps/farm/server/utils/oidc-google.ts')
    >()
  boundary.finish.mockImplementation(actual.finishGoogleAuthorization)
  return { ...actual, finishGoogleAuthorization: boundary.finish }
})

import { googleCallback } from '../../apps/farm/server/utils/google-http.ts'
import {
  accountIdentitiesView,
  canUnlinkGoogle,
  decideGoogleAccountLink,
} from '../../apps/farm/server/utils/identity-google.ts'
import { GOOGLE_PROVIDER_PRESET } from '../../apps/farm/server/utils/google-provider-preset.ts'
import {
  beginGoogleAuthorization,
  finishGoogleAuthorization,
} from '../../apps/farm/server/utils/oidc-google.ts'
import * as client from 'openid-client'
import {
  startOidcMock,
  withNetworkGuard,
} from '../../packages/sim-tools/src/mocks/index.ts'

const redirectUri = 'http://127.0.0.1/api/auth/google/callback'

test('canUnlinkGoogle requires another sign-in method', () => {
  expect(
    canUnlinkGoogle({
      hasPassword: true,
      googleLinked: true,
      oidcLinked: false,
    }),
  ).toBe(true)
  expect(
    canUnlinkGoogle({
      hasPassword: false,
      googleLinked: true,
      oidcLinked: true,
    }),
  ).toBe(true)
  expect(
    canUnlinkGoogle({
      hasPassword: false,
      googleLinked: true,
      oidcLinked: false,
    }),
  ).toBe(false)
  expect(
    canUnlinkGoogle({
      hasPassword: true,
      googleLinked: false,
      oidcLinked: false,
    }),
  ).toBe(false)
})

test('accountIdentitiesView never exposes secrets', () => {
  const view = accountIdentitiesView({
    googleAvailable: true,
    googleLinked: true,
    canUnlinkGoogle: true,
  })
  expect(view).toEqual({
    google: { available: true, linked: true, canUnlink: true },
  })
  expect(JSON.stringify(view)).not.toMatch(/secret|subject/i)
})

test('decideGoogleAccountLink rejects foreign subjects and links cleanly', async () => {
  const links = new Map<string, string>()
  const directory = {
    async findLink(issuer: string, subject: string) {
      const accountId = links.get(`${issuer}\0${subject}`)
      return accountId ? { accountId } : null
    },
    async link(accountId: string, issuer: string, subject: string) {
      const key = `${issuer}\0${subject}`
      if (links.has(key)) return 'subject-taken' as const
      for (const [existingKey, owner] of links) {
        if (existingKey.startsWith(`${issuer}\0`) && owner === accountId)
          return 'issuer-linked' as const
      }
      links.set(key, accountId)
      return 'linked' as const
    },
  }
  const identity = Object.freeze({
    issuer: GOOGLE_PROVIDER_PRESET.issuer,
    subject: 'google-subject-1',
    email: 'member@example.test',
  })
  expect(
    await decideGoogleAccountLink(identity, 'account-a', directory),
  ).toEqual({ ok: true, code: 'linked' })
  expect(
    await decideGoogleAccountLink(identity, 'account-b', directory),
  ).toEqual({ ok: false, code: 'taken' })
  expect(
    await decideGoogleAccountLink(identity, 'account-a', directory),
  ).toEqual({ ok: true, code: 'already' })
  expect(
    await decideGoogleAccountLink(
      { ...identity, issuer: 'https://other.example.test' },
      'account-c',
      directory,
    ),
  ).toEqual({ ok: false, code: 'wrong-provider' })
})

test('Google link flow verifies email through the mock provider', async () => {
  await withNetworkGuard(async () => {
    const mock = await startOidcMock({ redirectUris: [redirectUri] })
    try {
      const secret = mock.clientSecret
      const config = await client.discovery(
        new URL(mock.issuer),
        mock.clientId,
        secret ?? undefined,
        secret ? client.ClientSecretPost(secret) : client.None(),
        { execute: [client.allowInsecureRequests] },
      )
      const begun = await beginGoogleAuthorization(config, redirectUri)
      const response = await fetch(begun.url, { redirect: 'manual' })
      const callback = new URL(response.headers.get('location') ?? '')
      const identity = await finishGoogleAuthorization(config, callback, begun)
      expect(identity.email).toBe('person@example.test')
      expect(identity.issuer).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    } finally {
      await mock.close()
    }
  })
})

test.each([undefined, '', 'too-short'])(
  'HTTP Google callback fails closed with an invalid transaction password: %s',
  async (password) => {
    const link = vi.fn()
    boundary.runtime.mockReturnValue({
      origin: 'https://farm.example.test',
      cookie: { password },
      signInProviders: {
        runtimeCredentials: async () => ({
          issuer: GOOGLE_PROVIDER_PRESET.issuer,
          clientId: 'google-client',
          clientSecret: 'test-secret',
        }),
      },
      identities: { link },
    })
    boundary.configuration.mockClear()
    boundary.finish.mockClear()
    const app = createApp()
    app.use(
      defineEventHandler(async (event) => {
        const portable = {
          req: toWebRequest(event),
          res: { headers: new Headers(), status: 200 },
        }
        boundary.events.set(portable, event)
        await googleCallback(portable)
      }),
    )
    const response = await toWebHandler(app)(
      new Request(
        'https://farm.example.test/api/auth/google/callback?state=state&code=code',
      ),
    )
    expect(response.status).toBe(503)
    expect(response.headers.getSetCookie()).toEqual([])
    expect(boundary.configuration).not.toHaveBeenCalled()
    expect(boundary.finish).not.toHaveBeenCalled()
    expect(link).not.toHaveBeenCalled()
  },
)

test.each(['missing', 'revoked', 'different', 'current', 'already'] as const)(
  'HTTP Google callback binds linking to the current session: %s',
  async (session) => {
    const cookie = {
      name: SESSION_COOKIE_NAME,
      password: 'callback-session-test-secret-at-least-32-characters',
      cookie: { ...SESSION_COOKIE_ATTRIBUTES },
    }
    const link = vi.fn(async () => 'linked' as const)
    const authorizeAndTouch = vi.fn(async () =>
      session === 'revoked'
        ? { ok: false as const, reason: 'revoked' as const }
        : {
            ok: true as const,
            accountId: session === 'different' ? 'account-b' : 'account-a',
          },
    )
    boundary.runtime.mockReturnValue({
      origin: 'https://farm.example.test',
      cookie,
      idleTimeoutMs: 60000,
      sessions: { authorizeAndTouch },
      credentials: { consumeLimit: async () => true },
      signInProviders: {
        runtimeCredentials: async () => ({
          issuer: GOOGLE_PROVIDER_PRESET.issuer,
          clientId: 'google-client',
          clientSecret: 'test-secret',
        }),
      },
      oidc: {
        findLink: async () =>
          session === 'already' ? { accountId: 'account-a' } : null,
      },
      identities: { link },
    })
    boundary.configuration.mockResolvedValue({})
    boundary.finish.mockReset()
    boundary.finish.mockResolvedValueOnce({
      issuer: GOOGLE_PROVIDER_PRESET.issuer,
      subject: 'google-subject',
      email: 'member@example.test',
    })
    const app = createApp()
    app.use(
      defineEventHandler(async (event) => {
        if (event.path === '/prepare') {
          const transaction = await useSession(event, {
            ...cookie,
            name: '__Host-open3dfarmmanager-google',
          })
          await transaction.update({
            state: 'state',
            nonce: 'nonce',
            verifier: 'verifier',
            expiresAt: Date.now() + 60000,
            linkAccountId: 'account-a',
          })
          if (session !== 'missing') {
            const current = await useSession(event, cookie)
            await current.update({ sessionRecordId: 'session-record' })
          }
          return ''
        }
        const portable = {
          req: toWebRequest(event),
          res: { headers: new Headers(), status: 200 },
        }
        boundary.events.set(portable, event)
        await googleCallback(portable)
        return new Response(null, {
          status: portable.res.status,
          headers: portable.res.headers,
        })
      }),
    )
    const http = toWebHandler(app)
    const prepared = await http(
      new Request('https://farm.example.test/prepare'),
    )
    const cookies = prepared.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
    const response = await http(
      new Request(
        'https://farm.example.test/api/auth/google/callback?state=state&code=code',
        { headers: { cookie: cookies } },
      ),
    )
    const valid = session === 'current' || session === 'already'
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(
      valid
        ? 'https://farm.example.test/conta#google=vinculado'
        : session === 'different'
          ? 'https://farm.example.test/conta#erro=google-vinculo'
          : 'https://farm.example.test/entrar#erro=google',
    )
    const cleared = response.headers
      .getSetCookie()
      .find((value) => value.startsWith('__Host-open3dfarmmanager-google='))
    expect(cleared).toContain('__Host-open3dfarmmanager-google=;')
    expect(cleared).toContain('Max-Age=0')
    expect(cleared).toContain('Path=/')
    expect(cleared).toContain('HttpOnly')
    expect(cleared).toContain('Secure')
    expect(cleared).toContain('SameSite=Lax')
    expect(cleared).not.toMatch(/Domain=/i)
    expect(boundary.finish).toHaveBeenCalledTimes(valid ? 1 : 0)
    expect(link).toHaveBeenCalledTimes(session === 'current' ? 1 : 0)
    if (session !== 'missing')
      expect(authorizeAndTouch).toHaveBeenCalledWith(
        'session-record',
        expect.any(Number),
        { idleTimeoutMs: 60000 },
      )
    if (session === 'current')
      expect(link).toHaveBeenCalledWith(
        'account-a',
        GOOGLE_PROVIDER_PRESET.issuer,
        'google-subject',
      )
    boundary.finish.mockReset()
    const actual = await vi.importActual<
      typeof import('../../apps/farm/server/utils/oidc-google.ts')
    >('../../apps/farm/server/utils/oidc-google.ts')
    boundary.finish.mockImplementation(actual.finishGoogleAuthorization)
  },
)
