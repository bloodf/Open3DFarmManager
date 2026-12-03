import { expect, test, vi } from 'vitest'
import { Configuration, discovery } from 'openid-client'
import {
  oidcConfiguration,
  resetOidcConfiguration,
} from '../../apps/farm/server/utils/oidc-client.ts'
import { signInProvidersGooglePut } from '../../apps/farm/server/services/sign-in-providers.ts'
import type { RequestEvent } from 'nuxt/server'

const settingsBoundary = vi.hoisted(() => ({ runtime: vi.fn() }))
vi.mock('nuxt/server', () => ({
  createError: (input: { status: number; message: string }) =>
    Object.assign(new Error(input.message), input),
}))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: settingsBoundary.runtime,
}))
vi.mock('../../apps/farm/server/services/authenticated-session.ts', () => ({
  authenticatedSession: async () => ({ accountId: 'owner-1' }),
  mutation: () => {},
  limit: async () => {},
}))
vi.mock('openid-client', async (original) => {
  const actual = await original<typeof import('openid-client')>()
  return { ...actual, discovery: vi.fn<typeof actual.discovery>() }
})
import { redact } from '../../packages/shared/src/log.ts'
import {
  GOOGLE_PROVIDER_PRESET,
  googlePublicView,
  googleSignInStatus,
  isInstallationAdmin,
  parseGoogleProviderWrite,
} from '../../apps/farm/server/utils/google-provider-preset.ts'
import {
  openClientSecret,
  sealClientSecret,
} from '../../apps/farm/server/utils/sign-in-provider-secret.ts'
import { MemorySignInProviderStore } from '../../apps/farm/server/storage/sign-in-provider.ts'

const MASTER = 'test-session-secret-32chars-minimum!!'
const ORIGIN = 'https://farm.example.test'

test('Google preset is accounts.google.com with PKCE and verified email', () => {
  expect(GOOGLE_PROVIDER_PRESET.issuer).toBe('https://accounts.google.com')
  expect(GOOGLE_PROVIDER_PRESET.scopes).toEqual(['openid', 'email', 'profile'])
  expect(GOOGLE_PROVIDER_PRESET.scope).toBe('openid email profile')
  expect(GOOGLE_PROVIDER_PRESET.pkce).toBe(true)
  expect(GOOGLE_PROVIDER_PRESET.emailVerifiedRequired).toBe(true)
  expect(GOOGLE_PROVIDER_PRESET.redirectPath).toBe('/api/auth/google/callback')
})

test('client secret seals at rest and never appears in public views or logs', () => {
  const sealed = sealClientSecret('google-client-secret-value', MASTER)
  expect(sealed.nonce).toHaveLength(12)
  expect(
    sealed.ciphertext.includes(Buffer.from('google-client-secret-value')),
  ).toBe(false)
  expect(openClientSecret(sealed, MASTER)).toBe('google-client-secret-value')
  const view = googlePublicView({
    origin: ORIGIN,
    enabled: true,
    clientId: 'client.apps.googleusercontent.com',
    hasClientSecret: true,
  })
  expect(view.redirectUri).toBe(
    'https://farm.example.test/api/auth/google/callback',
  )
  expect(view).not.toHaveProperty('clientSecret')
  expect(JSON.stringify(view)).not.toContain('google-client-secret-value')
  const logged = redact({
    clientSecret: 'google-client-secret-value',
    client_secret: 'google-client-secret-value',
    provider: view,
  }) as Record<string, unknown>
  expect(logged.clientSecret).toBe('[REDACTED]')
  expect(logged.client_secret).toBe('[REDACTED]')
})

test('admin write parsing keeps an omitted secret and rejects enabling without a client id', () => {
  expect(
    parseGoogleProviderWrite({
      enabled: true,
      clientId: 'id.apps.googleusercontent.com',
      clientSecret: 's3cret-value-here',
    }),
  ).toEqual({
    ok: true,
    enabled: true,
    clientId: 'id.apps.googleusercontent.com',
    clientSecret: 's3cret-value-here',
  })
  expect(
    parseGoogleProviderWrite({
      enabled: false,
      clientId: 'id.apps.googleusercontent.com',
    }),
  ).toEqual({
    ok: true,
    enabled: false,
    clientId: 'id.apps.googleusercontent.com',
  })
  expect(parseGoogleProviderWrite({ enabled: true, clientId: '' })).toEqual({
    ok: false,
  })
  expect(parseGoogleProviderWrite({ enabled: true })).toEqual({ ok: false })
})

test('only installation owners and admins may manage providers', () => {
  expect(isInstallationAdmin('owner')).toBe(true)
  expect(isInstallationAdmin('admin')).toBe(true)
  expect(isInstallationAdmin('operator')).toBe(false)
  expect(isInstallationAdmin('viewer')).toBe(false)
})

test('store encrypts secrets, hides the button when off, and keeps the sealed secret', async () => {
  const store = new MemorySignInProviderStore(MASTER)
  store.setActor('owner-1', 'owner')
  store.setActor('operator-1', 'operator')
  store.setActor('viewer-1', 'viewer')

  expect(await store.adminGet('operator-1', ORIGIN)).toBeNull()
  expect(await store.adminGet('viewer-1', ORIGIN)).toBeNull()
  expect(await store.publicStatus()).toEqual({
    enabled: false,
    reason: 'disabled',
  })
  expect(await store.runtimeCredentials()).toBeNull()

  const saved = await store.adminPut('owner-1', ORIGIN, {
    enabled: true,
    clientId: 'client.apps.googleusercontent.com',
    clientSecret: 'plain-secret-never-returned',
  })
  expect(saved).toMatchObject({
    enabled: true,
    clientId: 'client.apps.googleusercontent.com',
    hasClientSecret: true,
    redirectUri: ORIGIN + '/api/auth/google/callback',
    issuer: 'https://accounts.google.com',
    scopes: ['openid', 'email', 'profile'],
  })
  expect(JSON.stringify(saved)).not.toContain('plain-secret-never-returned')
  expect(await store.publicStatus()).toEqual({ enabled: true })
  const ready = await store.runtimeCredentials()
  expect(ready?.clientSecret).toBe('plain-secret-never-returned')
  expect(ready?.issuer).toBe('https://accounts.google.com')

  const sealedBefore = store.inspect().sealedSecret
  expect(sealedBefore).not.toBeNull()

  const off = await store.adminPut('owner-1', ORIGIN, {
    enabled: false,
    clientId: 'client.apps.googleusercontent.com',
  })
  expect(off?.enabled).toBe(false)
  expect(off?.hasClientSecret).toBe(true)
  expect(await store.publicStatus()).toEqual({
    enabled: false,
    reason: 'disabled',
  })
  expect(await store.runtimeCredentials()).toBeNull()
  expect(store.inspect().sealedSecret).toEqual(sealedBefore)

  expect(await store.publicStatus(true)).toEqual({
    enabled: false,
    reason: 'offline',
  })
  expect(
    googleSignInStatus({
      enabled: true,
      clientId: 'x',
      hasClientSecret: true,
      offline: true,
    }),
  ).toEqual({
    enabled: false,
    reason: 'offline',
  })
})

test('admin cannot enable Google without a stored secret', async () => {
  const store = new MemorySignInProviderStore(MASTER)
  store.setActor('admin-1', 'admin')
  expect(
    await store.adminPut('admin-1', ORIGIN, {
      enabled: true,
      clientId: 'client.apps.googleusercontent.com',
    }),
  ).toBeNull()
  expect(await store.publicStatus()).toEqual({
    enabled: false,
    reason: 'disabled',
  })
})

test('OIDC configuration changes when the actual secret rotates', async () => {
  resetOidcConfiguration()
  const config = new Configuration(
    { issuer: GOOGLE_PROVIDER_PRESET.issuer },
    'client',
  )
  const discover = vi.mocked(discovery)
  discover.mockReset().mockResolvedValue(config)
  const settings = {
    issuer: GOOGLE_PROVIDER_PRESET.issuer,
    clientId: 'client',
    clientSecret: 'first-secret',
    redirectUri: ORIGIN + GOOGLE_PROVIDER_PRESET.redirectPath,
    origin: ORIGIN,
  }
  const first = oidcConfiguration(settings)
  expect(oidcConfiguration({ ...settings })).toBe(first)
  await first
  const rotated = oidcConfiguration({
    ...settings,
    clientSecret: 'rotated-secret',
  })
  expect(rotated).not.toBe(first)
  await rotated
  expect(discover).toHaveBeenCalledTimes(2)
  expect(discover.mock.calls[0]?.[2]).toBe('first-secret')
  expect(discover.mock.calls[1]?.[2]).toBe('rotated-secret')
  resetOidcConfiguration()
})

test('only a successful admin settings write resets discovered configuration', async () => {
  resetOidcConfiguration()
  const discover = vi.mocked(discovery)
  discover
    .mockReset()
    .mockResolvedValue(
      new Configuration({ issuer: GOOGLE_PROVIDER_PRESET.issuer }, 'client'),
    )
  const settings = {
    issuer: GOOGLE_PROVIDER_PRESET.issuer,
    clientId: 'client',
    clientSecret: 'stored-secret',
    redirectUri: ORIGIN + GOOGLE_PROVIDER_PRESET.redirectPath,
    origin: ORIGIN,
  }
  const cached = oidcConfiguration(settings)
  await cached
  const provider = googlePublicView({
    origin: ORIGIN,
    enabled: true,
    clientId: 'client',
    hasClientSecret: true,
  })
  const adminPut = vi.fn(async (): Promise<typeof provider | null> => provider)
  settingsBoundary.runtime.mockReturnValue({
    origin: ORIGIN,
    signInProviders: { adminGet: async () => provider, adminPut },
  })
  const event = () =>
    ({
      req: new Request(ORIGIN + '/api/settings/sign-in-providers/google', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({
          enabled: true,
          clientId: 'client.apps.googleusercontent.com',
        }),
      }),
      res: { headers: new Headers() },
    }) as RequestEvent
  adminPut.mockRejectedValueOnce(new Error('storage unavailable'))
  await expect(signInProvidersGooglePut(event())).rejects.toThrow(
    'storage unavailable',
  )
  expect(oidcConfiguration(settings)).toBe(cached)
  adminPut.mockResolvedValueOnce(null)
  await expect(signInProvidersGooglePut(event())).rejects.toMatchObject({
    status: 400,
  })
  expect(oidcConfiguration(settings)).toBe(cached)
  await expect(signInProvidersGooglePut(event())).resolves.toEqual({
    provider,
  })
  const refreshed = oidcConfiguration(settings)
  expect(refreshed).not.toBe(cached)
  await refreshed
  expect(discover).toHaveBeenCalledTimes(2)
  resetOidcConfiguration()
})
