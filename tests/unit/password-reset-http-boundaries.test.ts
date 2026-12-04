import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { passwordResetHttp } from '../../apps/farm/server/services/password-reset-http.ts'
import {
  PasswordCapacityError,
  hashPassword,
} from '../../apps/farm/server/utils/auth/password.ts'
import { PasswordResetRuntime } from '../../apps/farm/server/utils/auth/password-reset-runtime.ts'

// Only key derivation is replaced. The real HTTP, origin, body, rate-limit,
// proof, runtime and queue boundaries run against in-memory doubles.
vi.mock('../../apps/farm/server/utils/auth/password.ts', async (original) => ({
  ...(await original()),
  hashPassword: vi.fn(),
}))

const ORIGIN = 'https://farm.example'
const TOKEN = 'T'.repeat(43)
const PASSWORD = 'synthetic-new-password'
const HASH = '$synthetic$hash'
const INVALID_LINK =
  'Não foi possível redefinir a senha. Peça um novo link ao proprietário da farm.'
const UNAVAILABLE = 'Redefinição indisponível. Tente novamente.'
const ACCEPTED =
  'Se a conta puder receber instruções, elas serão enviadas pelo canal cadastrado.'
const VALID_BODY = JSON.stringify({ username: 'alice', password: PASSWORD })
const endpoints = [
  ['completion', true],
  ['request', false],
] as const

beforeEach(() => {
  vi.mocked(hashPassword).mockReset().mockResolvedValue(HASH)
})

function harness({ selfService = true } = {}) {
  const consumeLimit = vi.fn(
    async (_kind: 'a' | 's', _key: string) => true as boolean,
  )
  const store = {
    issue: vi.fn(async () => false),
    consume: vi.fn(async () => true),
    issueForMember: vi.fn(async () => null),
  }
  const auth = {
    origin: ORIGIN,
    credentials: { consumeLimit },
  } as unknown as ConstructorParameters<typeof PasswordResetRuntime>[0]
  const runtime = new PasswordResetRuntime(
    auth,
    store,
    selfService ? { deliver: vi.fn(async () => {}) } : undefined,
  )
  // Observe admission only; the queue's deferred work is covered by its own tests.
  const enqueue = runtime.queue
    ? vi.spyOn(runtime.queue, 'enqueue').mockReturnValue(true)
    : undefined
  return { runtime, store, consumeLimit, enqueue }
}

function resetEvent(
  context: unknown,
  {
    body = VALID_BODY,
    headers = {},
    ip,
    query = '',
  }: {
    body?: string | Uint8Array<ArrayBuffer> | null
    headers?: Record<string, string | undefined>
    ip?: string | undefined
    query?: string
  } = {},
) {
  const merged = new Headers()
  for (const [name, value] of Object.entries({
    origin: ORIGIN,
    'content-type': 'application/json',
    'x-password-reset-token': TOKEN,
    ...headers,
  }))
    if (value !== undefined) merged.set(name, value)
  const req = new Request(ORIGIN + '/api/auth/password-reset' + query, {
    method: 'POST',
    headers: merged,
    body,
  })
  if (ip) Object.defineProperty(req, 'ip', { value: ip })
  return {
    req,
    res: { status: 200, statusText: 'OK', headers: new Headers() },
    context: { passwordReset: context },
  }
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise
  } catch (error) {
    const { status, message } = error as { status: number; message: string }
    return { status, message }
  }
  throw new Error('Expected a refusal')
}

function expectNoMutation(h: ReturnType<typeof harness>) {
  expect(hashPassword).not.toHaveBeenCalled()
  expect(h.store.consume).not.toHaveBeenCalled()
  expect(h.store.issue).not.toHaveBeenCalled()
  expect(h.store.issueForMember).not.toHaveBeenCalled()
  if (h.enqueue) expect(h.enqueue).not.toHaveBeenCalled()
}

describe.each(endpoints)('%s admission', (_name, complete) => {
  test('is absent unless the real reset runtime was injected', async () => {
    const h = harness()
    for (const context of [undefined, { ...h.runtime }]) {
      const event = resetEvent(context)
      expect(await refusal(passwordResetHttp(event, complete))).toEqual({
        status: 404,
        message: 'Recurso indisponível.',
      })
      expect(event.req.bodyUsed).toBe(false)
      expect(event.res.headers.get('cache-control')).toBe('no-store')
    }
    expect(h.consumeLimit).not.toHaveBeenCalled()
    expectNoMutation(h)
  })

  test.each([
    ['missing', undefined],
    ['null', 'null'],
    ['cross-site', 'https://attacker.example'],
    ['plain HTTP', 'http://farm.example'],
    ['suffixed', 'https://farm.example.attacker.example'],
  ])('refuses a %s origin before any work', async (_case, origin) => {
    const h = harness()
    const event = resetEvent(h.runtime, { headers: { origin } })
    expect(await refusal(passwordResetHttp(event, complete))).toEqual({
      status: 403,
      message: 'Origem da solicitação não permitida.',
    })
    expect(event.req.bodyUsed).toBe(false)
    expect(h.consumeLimit).not.toHaveBeenCalled()
    expectNoMutation(h)
  })

  test('limits the transport source, ignoring forwarded headers, before reading the body', async () => {
    const h = harness()
    h.consumeLimit.mockResolvedValue(false)
    for (const ip of ['192.0.2.10', undefined]) {
      const event = resetEvent(h.runtime, {
        ip,
        headers: { 'x-forwarded-for': '198.51.100.99' },
      })
      expect(await refusal(passwordResetHttp(event, complete))).toEqual({
        status: 429,
        message: 'Muitas tentativas. Aguarde 15 minutos.',
      })
      expect(event.req.bodyUsed).toBe(false)
    }
    expect(h.consumeLimit.mock.calls).toEqual([
      ['s', 'reset:192.0.2.10'],
      ['s', 'reset:unknown-source'],
    ])
    expectNoMutation(h)
  })

  test('stops at an exhausted account limit', async () => {
    const h = harness()
    h.consumeLimit.mockImplementation(async (kind) => kind === 's')
    expect(
      await refusal(passwordResetHttp(resetEvent(h.runtime), complete)),
    ).toEqual({
      status: 429,
      message: 'Muitas tentativas. Aguarde 15 minutos.',
    })
    expect(h.consumeLimit).toHaveBeenLastCalledWith('a', 'reset:alice')
    expectNoMutation(h)
  })

  test.each(['s', 'a'] as const)(
    'fails closed without internal detail when the %s limit store fails',
    async (failing) => {
      const h = harness()
      h.consumeLimit.mockImplementation(async (kind) => {
        if (kind === failing) throw new Error('private storage ' + TOKEN)
        return true
      })
      expect(
        await refusal(passwordResetHttp(resetEvent(h.runtime), complete)),
      ).toEqual({ status: 503, message: UNAVAILABLE })
      expect(h.consumeLimit).toHaveBeenCalledTimes(failing === 's' ? 1 : 2)
      expectNoMutation(h)
    },
  )

  const json = (extra: object) =>
    JSON.stringify({ username: 'alice', password: PASSWORD, ...extra })
  test.each([
    [
      'form content type',
      415,
      { headers: { 'content-type': 'application/x-www-form-urlencoded' } },
    ],
    [
      'missing content type',
      415,
      { headers: { 'content-type': undefined }, body: Buffer.from(VALID_BODY) },
    ],
    ['content encoding', 415, { headers: { 'content-encoding': 'identity' } }],
    ['absent body', 400, { body: null }],
    ['empty body', 400, { body: '' }],
    ['truncated JSON', 400, { body: VALID_BODY.slice(0, -1) }],
    ['invalid UTF-8', 400, { body: Uint8Array.of(0x7b, 0xff, 0x7d) }],
    ['null document', 400, { body: 'null' }],
    ['array document', 400, { body: '["alice","x"]' }],
    ['body token', 400, { body: json({ token: TOKEN }) }],
    ['extra account id', 400, { body: json({ accountId: 'synthetic' }) }],
    ['extra destination', 400, { body: json({ email: 'a@farm.example' }) }],
    [
      'token replacing the password',
      400,
      { body: JSON.stringify({ username: 'alice', token: TOKEN }) },
    ],
    ['missing password', 400, { body: '{"username":"alice"}' }],
    [
      'duplicate username',
      400,
      { body: '{"username":"alice","username":"bob"}' },
    ],
    ['nested password', 400, { body: json({ password: { value: 'x' } }) }],
    ['numeric password', 400, { body: json({ password: 123456789012 }) }],
    ['empty password', 400, { body: json({ password: '' }) }],
    ['NUL in password', 400, { body: json({ password: PASSWORD + '\0' }) }],
    [
      'password over 1024 bytes',
      400,
      { body: json({ password: 'é'.repeat(513) }) },
    ],
    ['uppercase username', 400, { body: json({ username: 'Alice' }) }],
    ['short username', 400, { body: json({ username: 'al' }) }],
    ['long username', 400, { body: json({ username: 'a'.repeat(65) }) }],
    ['body over 4096 bytes', 413, { body: VALID_BODY + ' '.repeat(4096) }],
  ] satisfies [string, number, Parameters<typeof resetEvent>[1]][])(
    'refuses %s with only the source limit spent',
    async (_case, status, options) => {
      const h = harness()
      const failure = await refusal(
        passwordResetHttp(resetEvent(h.runtime, options), complete),
      )
      expect(failure.status).toBe(status)
      expect(failure.message).not.toContain(TOKEN)
      expect(failure.message).not.toContain(PASSWORD)
      expect(h.consumeLimit.mock.calls.map(([kind]) => kind)).toEqual(['s'])
      expectNoMutation(h)
    },
  )
})

describe('completion proof', () => {
  test.each([
    ['no token', { headers: { 'x-password-reset-token': undefined } }],
    ['an empty token', { headers: { 'x-password-reset-token': '' } }],
    [
      'a 42-character token',
      { headers: { 'x-password-reset-token': 'T'.repeat(42) } },
    ],
    [
      'a 44-character token',
      { headers: { 'x-password-reset-token': 'T'.repeat(44) } },
    ],
    [
      'a non-base64url token',
      { headers: { 'x-password-reset-token': 'T'.repeat(42) + '=' } },
    ],
    [
      'a combined token header',
      { headers: { 'x-password-reset-token': TOKEN + ', ' + TOKEN } },
    ],
    [
      'a token only in the query',
      {
        headers: { 'x-password-reset-token': undefined },
        query: '?token=' + TOKEN,
      },
    ],
    [
      'an 11-character password',
      {
        body: JSON.stringify({ username: 'alice', password: 'a'.repeat(11) }),
      },
    ],
    [
      'an 11-code-point password of surrogate pairs',
      {
        body: JSON.stringify({ username: 'alice', password: '🔑'.repeat(11) }),
      },
    ],
  ] satisfies [string, Parameters<typeof resetEvent>[1]][])(
    'refuses %s without hashing or touching the credential',
    async (_case, options) => {
      const h = harness()
      expect(
        await refusal(passwordResetHttp(resetEvent(h.runtime, options), true)),
      ).toEqual({ status: 400, message: INVALID_LINK })
      expectNoMutation(h)
    },
  )

  test('answers a store refusal exactly like a malformed proof', async () => {
    const h = harness()
    h.store.consume.mockResolvedValue(false)
    for (const username of ['alice', 'nobody']) {
      const body = JSON.stringify({ username, password: PASSWORD })
      expect(
        await refusal(passwordResetHttp(resetEvent(h.runtime, { body }), true)),
      ).toEqual({ status: 400, message: INVALID_LINK })
    }
    expect(h.store.consume).toHaveBeenCalledTimes(2)
    expect(h.store.issue).not.toHaveBeenCalled()
  })

  test.each([12, 1024])(
    'passes only the digest and hash to storage for a %i-character password',
    async (length) => {
      const h = harness({ selfService: false })
      const password = 'p'.repeat(length)
      const event = resetEvent(h.runtime, {
        body: JSON.stringify({ username: 'alice', password }),
      })
      expect(await passwordResetHttp(event, true)).toEqual({
        message: 'Senha redefinida. Entre novamente.',
      })
      expect(hashPassword).toHaveBeenCalledExactlyOnceWith(password)
      expect(h.store.consume).toHaveBeenCalledExactlyOnceWith(
        'alice',
        createHash('sha256').update(TOKEN).digest('hex'),
        HASH,
      )
      expect(h.consumeLimit.mock.calls).toEqual([
        ['s', 'reset:unknown-source'],
        ['a', 'reset:alice'],
      ])
      expect(event.res.headers.get('cache-control')).toBe('no-store')
      expect(event.res.headers.get('pragma')).toBe('no-cache')
    },
  )

  test.each([
    ['capacity', new PasswordCapacityError('private capacity detail')],
    ['derivation', new Error('private derivation detail')],
  ])(
    'does not consume the link when password %s fails',
    async (_case, error) => {
      const h = harness()
      vi.mocked(hashPassword).mockRejectedValue(error)
      expect(
        await refusal(passwordResetHttp(resetEvent(h.runtime), true)),
      ).toEqual({ status: 503, message: UNAVAILABLE })
      expect(h.store.consume).not.toHaveBeenCalled()
    },
  )

  test('does not retry or disclose an uncertain storage commit', async () => {
    const h = harness()
    h.store.consume.mockRejectedValue(new Error('private ' + TOKEN))
    expect(
      await refusal(passwordResetHttp(resetEvent(h.runtime), true)),
    ).toEqual({ status: 503, message: UNAVAILABLE })
    expect(h.store.consume).toHaveBeenCalledTimes(1)
  })
})

describe('self-service request', () => {
  test('stays unavailable without trusted delivery and cannot replace a link', async () => {
    const h = harness({ selfService: false })
    expect(
      await refusal(passwordResetHttp(resetEvent(h.runtime), false)),
    ).toEqual({ status: 404, message: 'Recurso indisponível.' })
    expectNoMutation(h)
  })

  test.each([true, false])(
    'admits only the username and answers generically (queue accepted: %s)',
    async (accepted) => {
      const h = harness()
      h.enqueue!.mockReturnValue(accepted)
      expect(await passwordResetHttp(resetEvent(h.runtime), false)).toEqual({
        message: ACCEPTED,
      })
      expect(h.enqueue).toHaveBeenCalledExactlyOnceWith('alice')
      expect(hashPassword).not.toHaveBeenCalled()
      expect(h.store.consume).not.toHaveBeenCalled()
      expect(h.store.issue).not.toHaveBeenCalled()
    },
  )
})
