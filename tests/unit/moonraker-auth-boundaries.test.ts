import { inspect } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  moonrakerAuthHeaders,
  moonrakerSession,
  validateMoonrakerInput,
} from '../../packages/connector/src/config/moonraker.ts'
import { readPrivateJsonFile } from '../../packages/connector/src/config/private-json.ts'
import { createMoonrakerSession } from '../../packages/connector/src/moonraker/auth.ts'

vi.mock('../../packages/connector/src/config/private-json.ts', () => ({
  readPrivateJsonFile: vi.fn(),
}))

const origin = 'http://printer.invalid:7125'
const username = 'sentinel-user'
const password = 'sentinel-password'
const failed = (status: number) => `Moonraker authentication failed: ${status}`

const jwt = (secondsFromNow: number, signature = 'signature') =>
  `e30.${Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + secondsFromNow })).toString('base64url')}.${signature}`
const reply = (result: unknown) => Response.json({ result })

/** In-process double: no request leaves the test. */
function stubFetch(
  handler: (path: string, init: RequestInit) => Response | Promise<Response>,
) {
  const fetch = vi.fn(async (url: URL, init: RequestInit) =>
    handler(url.pathname, init),
  )
  vi.stubGlobal('fetch', fetch)
  return fetch
}
const paths = (fetch: ReturnType<typeof stubFetch>) =>
  fetch.mock.calls.map(([url]) => url.pathname)
const open = () => createMoonrakerSession({ origin, username, password })

/** The message and every property a logger could print. */
async function rejection(promise: Promise<unknown>) {
  const error = await promise.then(
    () => {
      throw new Error('expected a rejection')
    },
    (reason: unknown) => reason as Error,
  )
  return { message: error.message, printed: inspect(error, { depth: 5 }) }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(readPrivateJsonFile).mockReset()
})

describe('Moonraker session origin', () => {
  it.each([
    'http://sentinel-user:sentinel-password@printer.invalid',
    'http://sentinel-user:sentinel-password@[malformed',
    'sentinel-user:sentinel-password@printer.invalid',
    'ftp://printer.invalid',
    'ws://printer.invalid',
    '',
  ])('rejects %j with the fixed error and no request', async (bad) => {
    const fetch = stubFetch(() => reply(null))
    const { message, printed } = await rejection(
      (async () =>
        createMoonrakerSession({ origin: bad, username, password }))(),
    )
    expect(message).toBe(failed(0))
    expect(printed).not.toContain('sentinel')
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('Moonraker credential exchange', () => {
  it('keeps secrets out of URLs and never follows redirects or cookies', async () => {
    const token = jwt(30)
    const next = jwt(3600)
    const fetch = stubFetch((path) => {
      if (path === '/access/login')
        return reply({ token, refresh_token: 'sentinel-refresh' })
      if (path === '/access/refresh_jwt') return reply({ token: next })
      return reply('one-shot')
    })
    const session = open()
    await expect(session.getAuthHeaders()).resolves.toEqual({
      Authorization: `Bearer ${token}`,
    })
    const socket = new URL(await session.getWebsocketUrl())

    expect(socket.toString()).toBe(
      'ws://printer.invalid:7125/websocket?token=one-shot',
    )
    expect(paths(fetch)).toEqual([
      '/access/login',
      '/access/refresh_jwt',
      '/access/oneshot_token',
    ])
    for (const [url, init] of fetch.mock.calls) {
      expect(url.origin).toBe(origin)
      expect(url.search).toBe('')
      expect(init).toMatchObject({ redirect: 'error', credentials: 'omit' })
    }
    const [login, refresh, oneshot] = fetch.mock.calls.map(([, init]) => init)
    expect(login!.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(JSON.parse(login!.body as string)).toEqual({ username, password })
    expect(refresh!.headers).toEqual({
      Authorization: 'Bearer sentinel-refresh',
    })
    expect(refresh!.body).toBeUndefined()
    expect(oneshot!.headers).toEqual({ Authorization: `Bearer ${next}` })
    expect(oneshot!.body).toBeUndefined()
  })

  it.each([
    ['rejected login', () => new Response(password, { status: 401 }), 401],
    ['server error', () => new Response(password, { status: 500 }), 500],
    [
      'transport error',
      () => {
        throw new Error(`socket closed after ${password}`)
      },
      0,
    ],
    ['non-JSON body', () => new Response(password), 0],
    ['null body', () => Response.json(null), 0],
    ['missing result', () => Response.json({}), 0],
    ['null result', () => reply(null), 0],
    ['missing token', () => reply({ refresh_token: 'r' }), 0],
    ['empty token', () => reply({ token: '', refresh_token: 'r' }), 0],
    ['numeric token', () => reply({ token: 1, refresh_token: 'r' }), 0],
    ['opaque token', () => reply({ token: password, refresh_token: 'r' }), 0],
    [
      'token without expiry',
      () => reply({ token: 'e30.e30.s', refresh_token: 'r' }),
      0,
    ],
    ['missing refresh token', () => reply({ token: jwt(3600) }), 0],
    [
      'empty refresh token',
      () => reply({ token: jwt(3600), refresh_token: '' }),
      0,
    ],
  ])(
    'fails closed on %s without an unauthenticated fallback',
    async (_name, respond, status) => {
      const fetch = stubFetch(respond)
      const session = open()
      for (const attempt of [
        () => session.getAuthHeaders(),
        () => session.getWebsocketUrl(),
      ]) {
        const { message, printed } = await rejection(attempt())
        expect(message).toBe(failed(status))
        expect(printed).not.toContain(password)
      }
      // One login per call: no retry, and no oneshot request without a token.
      expect(paths(fetch)).toEqual(['/access/login', '/access/login'])
    },
  )

  // fetch and Headers quote an invalid header value in their error, so such a
  // token must not reach a caller that builds its own request.
  it.each(['\r\nX-Injected: 1', '\nline', '\u0000', ' space', '☃'])(
    'rejects a malformed bearer token (suffix %j)',
    async (suffix) => {
      const unsafe = jwt(3600, `sentinel-token${suffix}end`)
      const fetch = stubFetch(() =>
        reply({ token: unsafe, refresh_token: 'refresh' }),
      )
      const { message, printed } = await rejection(
        open()
          .getAuthHeaders()
          .then((headers) => {
            new Headers(headers)
            throw new Error('unsafe token was handed to the caller')
          }),
      )
      expect(message).toBe(failed(0))
      expect(printed).not.toContain('sentinel')
      expect(paths(fetch)).toEqual(['/access/login'])
    },
  )

  it('does not keep a refresh token that cannot be sent as a header', async () => {
    let logins = 0
    const fetch = stubFetch(() =>
      reply({
        token: jwt(3600),
        refresh_token: ++logins === 1 ? 'bad\r\nrefresh' : 'refresh',
      }),
    )
    const session = open()
    await expect(session.getAuthHeaders()).rejects.toThrow(failed(0))
    await expect(session.getAuthHeaders()).resolves.toHaveProperty(
      'Authorization',
    )
    expect(paths(fetch)).toEqual(['/access/login', '/access/login'])
  })

  it('does not hand out the old token when a refresh is refused', async () => {
    const fetch = stubFetch((path) =>
      path === '/access/login'
        ? reply({ token: jwt(30), refresh_token: 'refresh' })
        : new Response(null, { status: 401 }),
    )
    const session = open()
    await session.getAuthHeaders()
    await expect(session.getAuthHeaders()).rejects.toThrow(failed(401))
    await expect(session.getWebsocketUrl()).rejects.toThrow(failed(401))
    expect(paths(fetch)).toEqual([
      '/access/login',
      '/access/refresh_jwt',
      '/access/refresh_jwt',
    ])
  })

  it.each([
    ['refused', () => new Response(null, { status: 401 }), 401],
    ['empty', () => reply(''), 0],
    ['not a string', () => reply({ token: 'one-shot' }), 0],
  ])(
    'returns no WebSocket URL when the oneshot token is %s',
    async (_name, respond, status) => {
      stubFetch((path) =>
        path === '/access/login'
          ? reply({ token: jwt(3600), refresh_token: 'refresh' })
          : respond(),
      )
      await expect(open().getWebsocketUrl()).rejects.toThrow(failed(status))
    },
  )

  it('shares one login between concurrent callers', async () => {
    const fetch = stubFetch(() =>
      reply({ token: jwt(3600), refresh_token: 'refresh' }),
    )
    const session = open()
    const [first, second] = await Promise.all([
      session.getAuthHeaders(),
      session.getAuthHeaders(),
    ])
    expect(second).toEqual(first)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('configured Moonraker credential', () => {
  const limits = {
    maxMessageBytes: 1024,
    connectTimeoutMs: 100,
    requestTimeoutMs: 100,
    staleAfterMs: 100,
    reconnectMinMs: 10,
    reconnectMaxMs: 20,
  }
  const validate = () =>
    validateMoonrakerInput({
      assignment: { printerKey: 'p1', origin, apiKeyFile: 'private.json' },
      allowedOrigins: [origin],
      limits,
    })

  it.each([
    ['empty object', {}],
    ['origin only', { origin }],
    ['empty API key', { origin, apiKey: '' }],
    [
      'API key with a line break',
      { origin, apiKey: 'sentinel\r\nX-Injected: 1' },
    ],
    ['missing password', { origin, username }],
    ['empty password', { origin, username, password: '' }],
    ['empty username', { origin, username: '', password }],
    ['mixed forms', { origin, apiKey: 'sentinel', username, password }],
    [
      'another origin',
      { origin: 'http://other.invalid', apiKey: 'sentinel-key' },
    ],
  ])('refuses %s instead of running anonymously', async (_name, content) => {
    vi.mocked(readPrivateJsonFile).mockReturnValue(content)
    const { message, printed } = await rejection((async () => validate())())
    expect(message).toBe('Invalid private Moonraker credential')
    expect(printed).not.toContain('sentinel')
  })

  it('never sends a credential to another origin', () => {
    vi.mocked(readPrivateJsonFile).mockReturnValue({
      origin,
      apiKey: 'sentinel-key',
    })
    const checked = validate()
    expect(moonrakerAuthHeaders(origin, checked.limits)).toEqual({
      'X-Api-Key': 'sentinel-key',
    })
    for (const use of [moonrakerAuthHeaders, moonrakerSession])
      expect(() => use('http://other.invalid', checked.limits)).toThrow(
        'Invalid Moonraker credential origin',
      )
  })
})
