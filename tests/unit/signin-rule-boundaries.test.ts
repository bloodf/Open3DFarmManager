import type { RequestEvent } from 'nuxt/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ runtime: undefined as unknown }))

type FakeEvent = {
  req: Request
  res: { headers: Headers }
  farmId?: string | undefined
  cookie?: string | undefined
  sessionRecordId?: unknown
}

vi.mock('nuxt/server', () => ({
  createError: (input: { status: number; message: string }) =>
    Object.assign(new Error(input.message), input),
  getRouterParam: (event: FakeEvent) => event.farmId,
  getCookie: (event: FakeEvent) => event.cookie,
  getRequestIP: () => undefined,
  useSession: async (event: FakeEvent) => ({
    data: { sessionRecordId: event.sessionRecordId },
  }),
}))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: () => state.runtime,
}))

import { signInRulesRoute } from '../../apps/farm/server/services/sign-in-rules.ts'
import { PostgresSignInRules } from '../../apps/farm/server/storage/sign-in-rules.ts'

const origin = 'https://farm.example.test'
const farmId = '00000000-0000-4000-8000-000000000001'
const accountId = 'synthetic-owner'
const inviteOnly = { mode: 'invite-only', allowedDomains: [] }

const access = vi.fn()
const consumeLimit = vi.fn()
const authorizeAndTouch = vi.fn()

beforeEach(() => {
  access
    .mockReset()
    .mockImplementation(async (_actor, _farm, update) => update ?? inviteOnly)
  consumeLimit.mockReset().mockResolvedValue(true)
  authorizeAndTouch.mockReset().mockResolvedValue({ ok: true, accountId })
  state.runtime = {
    origin,
    idleTimeoutMs: 60_000,
    cookie: {},
    credentials: { consumeLimit },
    sessions: { authorizeAndTouch },
    signInRules: { access },
  }
})

type Options = {
  body?: string
  headers?: Record<string, string | null>
  farmId?: string | undefined
  cookie?: string | undefined
  sessionRecordId?: unknown
}

function event(write: boolean, options: Options = {}): FakeEvent {
  const headers = new Headers()
  const entries = {
    ...(write ? { origin, 'content-type': 'application/json' } : {}),
    ...options.headers,
  }
  for (const [name, value] of Object.entries(entries))
    if (value !== null) headers.set(name, value)
  return {
    req: new Request(`${origin}/api/farms/${farmId}/sign-in-rules`, {
      method: write ? 'PUT' : 'GET',
      headers,
      ...(write ? { body: options.body ?? JSON.stringify(inviteOnly) } : {}),
    }),
    res: { headers: new Headers() },
    farmId: 'farmId' in options ? options.farmId : farmId,
    cookie: 'cookie' in options ? options.cookie : 'sealed',
    sessionRecordId:
      'sessionRecordId' in options ? options.sessionRecordId : 'record-1',
  }
}

const route = (input: FakeEvent, write: boolean) =>
  signInRulesRoute(input as unknown as RequestEvent, write)

/** A refused write must neither reach rule storage nor report success. */
async function refused(input: FakeEvent, write: boolean, status: number) {
  await expect(route(input, write)).rejects.toMatchObject({ status })
  expect(access).not.toHaveBeenCalled()
}

describe('requests refused before the rules body is read', () => {
  it.each([
    undefined,
    '',
    'not-a-farm',
    '00000000-0000-4000-8000-00000000000A',
    `${farmId}\n`,
    `${farmId}/other`,
  ])('hides the farm identifier %j', async (value) => {
    for (const write of [false, true]) {
      const input = event(write, { farmId: value })
      await refused(input, write, 404)
      expect(input.req.bodyUsed).toBe(false)
    }
    expect(authorizeAndTouch).not.toHaveBeenCalled()
  })

  it('hides the route when rule storage is not configured', async () => {
    delete (state.runtime as { signInRules?: unknown }).signInRules
    for (const write of [false, true]) await refused(event(write), write, 404)
    expect(authorizeAndTouch).not.toHaveBeenCalled()
  })

  it.each([
    null,
    'null',
    '',
    'https://evil.example.test',
    'http://farm.example.test',
    `${origin}/`,
    `${origin}, https://evil.example.test`,
  ])('refuses a write from origin %j', async (value) => {
    const input = event(true, { headers: { origin: value } })
    await refused(input, true, 403)
    expect(authorizeAndTouch).not.toHaveBeenCalled()
    expect(input.req.bodyUsed).toBe(false)
  })

  it('refuses a cross-origin read but allows one without an Origin', async () => {
    await refused(
      event(false, { headers: { origin: 'https://evil.example.test' } }),
      false,
      403,
    )
    expect(authorizeAndTouch).not.toHaveBeenCalled()

    await expect(route(event(false), false)).resolves.toEqual({
      rules: inviteOnly,
    })
  })

  it.each([
    ['no cookie', { cookie: undefined }],
    ['no session record', { sessionRecordId: undefined }],
    ['a non-string session record', { sessionRecordId: ['record-1'] }],
  ])('requires a session: %s', async (_name, options) => {
    for (const write of [false, true]) {
      const input = event(write, options)
      await refused(input, write, 401)
      expect(input.req.bodyUsed).toBe(false)
    }
    expect(consumeLimit).not.toHaveBeenCalled()
  })

  it.each([
    ['revoked', 401],
    ['storage-unavailable', 503],
  ])('refuses a session decision of %s', async (reason, status) => {
    authorizeAndTouch.mockResolvedValue({ ok: false, reason })
    for (const write of [false, true])
      await refused(event(write), write, status)
    expect(consumeLimit).not.toHaveBeenCalled()
  })

  it('refuses when the limit is exhausted or cannot be checked', async () => {
    consumeLimit.mockResolvedValue(false)
    const limited = event(true)
    await refused(limited, true, 429)
    expect(limited.req.bodyUsed).toBe(false)
    expect(consumeLimit).toHaveBeenCalledWith('a', `sign-in-rules:${accountId}`)

    consumeLimit.mockRejectedValue(new Error('limit store down'))
    await refused(event(true), true, 503)
    await refused(event(false), false, 503)
  })
})

describe('rules body refusals', () => {
  it.each<[string, Record<string, string | null>]>([
    ['a non-JSON type', { 'content-type': 'text/plain' }],
    ['a look-alike type', { 'content-type': 'application/jsonp' }],
    ['a list of types', { 'content-type': 'text/plain, application/json' }],
    ['an encoded body', { 'content-encoding': 'gzip' }],
  ])('refuses %s', async (_name, headers) => {
    const input = event(true, { headers })
    await refused(input, true, 415)
    expect(input.req.bodyUsed).toBe(false)
  })

  const withMode = (mode: unknown) =>
    JSON.stringify({ mode, allowedDomains: [] })
  const withDomains = (allowedDomains: unknown) =>
    JSON.stringify({ mode: 'allowed-domains', allowedDomains })

  it.each([
    ['empty text', ''],
    ['truncated JSON', '{"mode":"invite-only","allowedDomains":['],
    ['JSON null', 'null'],
    ['an array', '["invite-only",[]]'],
    ['a string', '"invite-only"'],
    ['a missing mode', '{"allowedDomains":[]}'],
    ['a missing domain list', '{"mode":"invite-only"}'],
    ['a renamed field', '{"type":"invite-only","allowedDomains":[]}'],
    [
      'an extra field',
      '{"mode":"invite-only","allowedDomains":[],"allowAll":true}',
    ],
    [
      'a prototype field',
      '{"mode":"invite-only","allowedDomains":[],"__proto__":{}}',
    ],
    ['a null mode', withMode(null)],
    ['an empty mode', withMode('')],
    ['an unknown mode', withMode('open')],
    ['a differently cased mode', withMode('Allowed-Domains')],
    ['a padded mode', withMode('allowed-domains ')],
    ['a wrapped mode', withMode(['allowed-domains'])],
    ['a null domain list', withDomains(null)],
    ['a bare domain', withDomains('example.test')],
    ['an array-like domain list', withDomains({ 0: 'a.test', length: 1 })],
    ['a non-string domain', withDomains([null])],
    ['a nested domain', withDomains([['example.test']])],
    ['an empty domain', withDomains([''])],
    ['a wildcard', withDomains(['*'])],
    ['a wildcard subdomain', withDomains(['*.example.test'])],
    ['a bare top-level label', withDomains(['test'])],
    ['an address', withDomains(['user@example.test'])],
    ['a leading @', withDomains(['@example.test'])],
    ['a leading dot', withDomains(['.example.test'])],
    ['a trailing dot', withDomains(['example.test.'])],
    ['a trailing newline', withDomains(['example.test\n'])],
    ['a non-ASCII look-alike', withDomains(['exаmple.test'])],
    ['a hyphen-edged label', withDomains(['-example.test'])],
    ['an over-long label', withDomains([`${'a'.repeat(64)}.test`])],
    ['one bad entry among good ones', withDomains(['a.test', '*'])],
    ['101 entries, even duplicates', withDomains(Array(101).fill('a.test'))],
    [
      'domains on invite-only',
      '{"mode":"invite-only","allowedDomains":["a.test"]}',
    ],
    [
      'domains on link-only',
      '{"mode":"link-only","allowedDomains":["a.test"]}',
    ],
  ])('refuses %s without writing', async (_name, body) => {
    await refused(event(true, { body }), true, 400)
  })

  it('applies the body size limit even to otherwise valid rules', async () => {
    const json = JSON.stringify(inviteOnly)
    await refused(event(true, { body: json.padEnd(30_001) }), true, 400)

    await expect(
      route(event(true, { body: json.padEnd(30_000) }), true),
    ).resolves.toEqual({ rules: inviteOnly })
  })

  it('refuses a body that fails while being read', async () => {
    const input = event(true)
    vi.spyOn(input.req, 'text').mockRejectedValue(new Error('aborted'))
    await refused(input, true, 400)
  })
})

describe('authorized rules access', () => {
  it.each([
    inviteOnly,
    { mode: 'link-only', allowedDomains: [] },
    { mode: 'allowed-domains', allowedDomains: [] },
    { mode: 'allowed-domains', allowedDomains: ['a.test', 'b.example.test'] },
  ])('writes exactly $mode with $allowedDomains', async (rules) => {
    const input = event(true, {
      body: JSON.stringify(rules),
      headers: { 'content-type': 'application/json; charset=utf-8' },
    })
    await expect(route(input, true)).resolves.toEqual({ rules })
    expect(access).toHaveBeenCalledTimes(1)
    expect(access).toHaveBeenCalledWith(accountId, farmId, rules)
    expect(input.res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('stores lower-case domains once, without widening them', async () => {
    const body = JSON.stringify({
      mode: 'allowed-domains',
      allowedDomains: ['Sub.Example.TEST', 'sub.example.test'],
    })
    await route(event(true, { body }), true)
    expect(access).toHaveBeenCalledWith(accountId, farmId, {
      mode: 'allowed-domains',
      allowedDomains: ['sub.example.test'],
    })
  })

  it('reads without sending an update', async () => {
    const input = event(false)
    await expect(route(input, false)).resolves.toEqual({ rules: inviteOnly })
    expect(access).toHaveBeenCalledWith(accountId, farmId, undefined)
    expect(input.res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('reports not found when storage denies the actor', async () => {
    access.mockResolvedValue(null)
    for (const write of [false, true])
      await expect(route(event(write), write)).rejects.toMatchObject({
        status: 404,
      })
    expect(access).toHaveBeenCalledTimes(2)
  })
})

describe('route over rule storage with a scripted SQL double', () => {
  let statements: string[]
  function storage(owner: boolean, rows: unknown[]) {
    statements = []
    const tx = async (strings: TemplateStringsArray) => {
      const text = strings.join('?')
      statements.push(text)
      if (text.includes('FROM farm.memberships')) return owner ? [{}] : []
      return text.startsWith('SELECT mode') ? rows : []
    }
    const sql = { begin: (run: (input: typeof tx) => unknown) => run(tx) }
    ;(state.runtime as { signInRules: unknown }).signInRules =
      new PostgresSignInRules(sql as never)
  }
  const wrote = () => statements.some((text) => text.startsWith('INSERT'))

  it('reports invite-only when a farm has no stored rule', async () => {
    storage(true, [])
    await expect(route(event(false), false)).resolves.toEqual({
      rules: inviteOnly,
    })
    expect(wrote()).toBe(false)
  })

  it.each([
    { mode: 'open', allowed_domains: [] },
    { mode: null, allowed_domains: [] },
    { mode: 'allowed-domains', allowed_domains: null },
    { mode: 'allowed-domains', allowed_domains: ['*'] },
    { mode: 'invite-only', allowed_domains: ['a.test'] },
  ])('does not report a malformed stored rule %j', async (row) => {
    storage(true, [row])
    await expect(route(event(false), false)).rejects.toMatchObject({
      status: 404,
    })
    expect(wrote()).toBe(false)
  })

  it('never writes for an actor who is not an owner', async () => {
    storage(false, [])
    const body = JSON.stringify({
      mode: 'allowed-domains',
      allowedDomains: ['a.test'],
    })
    await expect(route(event(true, { body }), true)).rejects.toMatchObject({
      status: 404,
    })
    expect(wrote()).toBe(false)
  })
})
