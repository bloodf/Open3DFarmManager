// Refusal and revocation boundaries of the password change: the exported body
// parser, and the POST /api/auth/password composition over in-memory doubles.
// Not database, concurrency or transaction proof.
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'
import handler from '../../apps/farm/server/api/auth/password.post.ts'
import {
  authenticatedSession,
  establishSession,
} from '../../apps/farm/server/services/authenticated-session.ts'
import { parsePasswordChange } from '../../apps/farm/server/services/password-change.ts'
import type { CredentialSnapshot } from '../../apps/farm/server/storage/postgres-credentials.ts'
import {
  SESSION_COOKIE_ATTRIBUTES,
  SESSION_COOKIE_NAME,
} from '../../apps/farm/server/utils/auth/boundary.ts'
import {
  hashPassword,
  verifyPassword,
} from '../../apps/farm/server/utils/auth/password.ts'
import type { AuthRuntime } from '../../apps/farm/server/utils/auth/runtime.ts'
import { MemorySessionRepository } from '../helpers/memory-session-repository.ts'

const injected = vi.hoisted(() => ({ runtime: undefined as unknown }))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: () => injected.runtime,
}))

const ORIGIN = 'https://farm.example.invalid'
const CURRENT = 'synthetic-current-password'
const NEXT = 'synthetic-replacement-password'
const INVALID = 'Dados de senha inválidos.'
const SHORT = 'Use uma nova senha com 12 caracteres ou mais.'
const REFUSED =
  'Não foi possível alterar a senha. Confira a senha atual e tente novamente.'

const valid = { currentPassword: CURRENT, newPassword: NEXT }

describe('parsePasswordChange refusals', () => {
  const refuses = (input: unknown, message = INVALID) =>
    expect(() => parsePasswordChange(input)).toThrow(
      expect.objectContaining({ status: 400, message }),
    )

  test.each([
    ['undefined', undefined],
    ['null', null],
    ['string', CURRENT],
    ['number', 2],
    ['boolean', true],
    ['empty array', []],
    ['two element array', [CURRENT, NEXT]],
    ['empty object', {}],
  ])('a %s body', (_name, input) => {
    refuses(input)
  })

  test.each([
    ['no current password', { newPassword: NEXT }],
    ['no new password', { currentPassword: CURRENT }],
    ['an extra account selector', { ...valid, accountId: 'other-account' }],
    ['a misnamed current password', { password: CURRENT, newPassword: NEXT }],
    ['a misnamed new password', { currentPassword: CURRENT, password: NEXT }],
  ])('a body with %s', (_name, input) => {
    refuses(input)
  })

  describe.each(['currentPassword', 'newPassword'] as const)('%s', (field) => {
    test.each([
      ['undefined', undefined],
      ['null', null],
      ['a number', 123456789012],
      ['a boolean', false],
      ['an array', [NEXT]],
      ['an object with a length', { length: 20 }],
      ['empty', ''],
      ['NUL terminated', NEXT + '\0'],
      ['over 1024 ASCII bytes', 'a'.repeat(1025)],
      // 513 characters, 1026 bytes: the limit is on bytes.
      ['over 1024 multibyte bytes', 'é'.repeat(513)],
    ])('refuses %s', (_name, value) => {
      refuses({ ...valid, [field]: value })
    })

    test.each([
      ['ASCII', 'a'.repeat(1024)],
      ['multibyte', 'é'.repeat(512)],
    ])('accepts exactly 1024 %s bytes', (_name, value) => {
      const input = { ...valid, [field]: value }
      expect(parsePasswordChange(input)).toEqual(input)
    })
  })

  test('the minimum applies only to the new password', () => {
    const input = { currentPassword: 'a', newPassword: 'b'.repeat(12) }
    expect(parsePasswordChange(input)).toEqual(input)
    refuses({ currentPassword: CURRENT, newPassword: 'b'.repeat(11) }, SHORT)
  })

  test('a malformed current password outranks a short new password', () => {
    refuses({ currentPassword: '', newPassword: 'short' })
  })

  test('passwords are neither trimmed nor Unicode normalized', () => {
    const input = {
      currentPassword: '  é current  ',
      newPassword: '  é replacement  ',
    }
    expect(parsePasswordChange(input)).toEqual(input)
  })
})

let currentHash: string
beforeAll(async () => {
  currentHash = await hashPassword(CURRENT)
})

async function fixture() {
  const now = Date.now()
  const session = (id: string, accountId: string) => ({
    id,
    accountId,
    accountVersion: 0,
    createdAt: now,
    lastSeenAt: now,
    absoluteExpiresAt: now + 600_000,
    revokedAt: null,
  })
  const sessions = new MemorySessionRepository(
    [
      { id: 'account', sessionVersion: 0, disabled: false },
      { id: 'bystander', sessionVersion: 0, disabled: false },
    ],
    [
      session('current_session', 'account'),
      session('other_session', 'account'),
      session('bystander_session', 'bystander'),
    ],
  )
  const stored: CredentialSnapshot = {
    accountId: 'account',
    passwordHash: currentHash,
    credentialVersion: '0',
    sessionVersion: '0',
  }
  const consumeLimit = vi.fn(async (_kind: 'a' | 's', _key: string) => true)
  const findByAccount = vi.fn(
    async (accountId: string): Promise<CredentialSnapshot | null> =>
      accountId === stored.accountId ? { ...stored } : null,
  )
  // Models the storage transaction: the credential update and the revocation
  // of the account's other sessions are staged, then published together only
  // when neither the revocation nor the simulated commit fails. Not database
  // rollback proof.
  const transaction = {
    failRevoke: false,
    failCommit: false,
    events: [] as string[],
  }
  const replacePassword = vi.fn(
    async (
      snapshot: CredentialSnapshot,
      hash: string,
      revoke?: { keepSessionId: string; now: number },
    ) => {
      transaction.events.push('begin')
      const working = { ...stored }
      const revoked: string[] = []
      try {
        if (
          snapshot.credentialVersion !== working.credentialVersion ||
          snapshot.passwordHash !== working.passwordHash
        ) {
          transaction.events.push('commit')
          return false
        }
        working.passwordHash = hash
        working.credentialVersion = String(
          Number(working.credentialVersion) + 1,
        )
        if (revoke) {
          if (transaction.failRevoke)
            throw new Error('synthetic revocation failure')
          for (const id of [
            'current_session',
            'other_session',
            'bystander_session',
          ]) {
            const row = sessions.sessionForTest(id)
            if (
              row &&
              row.accountId === snapshot.accountId &&
              row.id !== revoke.keepSessionId &&
              row.revokedAt === null &&
              row.createdAt <= revoke.now
            )
              revoked.push(id)
          }
        }
        if (transaction.failCommit) throw new Error('synthetic commit failure')
      } catch (error) {
        transaction.events.push('rollback')
        throw error
      }
      Object.assign(stored, working)
      for (const id of revoked) await sessions.revokeSession(id, revoke!.now)
      transaction.events.push('commit')
      return true
    },
  )
  // A capability spy only: revocation now happens inside replacePassword.
  const revokeOtherSessions = vi.fn(
    async (_accountId: string, _keep: string, _now: number) => {},
  )
  const runtime: AuthRuntime = {
    origin: ORIGIN,
    cookie: {
      name: SESSION_COOKIE_NAME,
      password: 'synthetic-cookie-key-never-used-outside-tests',
      maxAge: 600,
      cookie: { ...SESSION_COOKIE_ATTRIBUTES },
    },
    sessions: Object.assign(sessions, { revokeOtherSessions }),
    idleTimeoutMs: 600_000,
    lifetimeMs: 600_000,
    credentials: {
      consumeLimit,
      findByAccount,
      replacePassword,
      find: async () => ({ ...stored }),
      issue: async () => 'current_session',
    },
  }
  injected.runtime = runtime

  const signIn = event({})
  await establishSession(signIn, runtime, { ...stored })
  const cookie = signIn.res.headers.getSetCookie()[0]!.split(';')[0]!

  return {
    runtime,
    sessions,
    stored,
    cookie,
    consumeLimit,
    findByAccount,
    replacePassword,
    revokeOtherSessions,
    transaction,
    expectUnchanged() {
      expect(replacePassword).not.toHaveBeenCalled()
      expect(revokeOtherSessions).not.toHaveBeenCalled()
      expect(stored).toMatchObject({
        passwordHash: currentHash,
        credentialVersion: '0',
      })
      for (const id of [
        'current_session',
        'other_session',
        'bystander_session',
      ])
        expect(sessions.sessionForTest(id)?.revokedAt).toBeNull()
    },
  }
}

function event(headers: Record<string, string>, body?: string) {
  return {
    req: new Request(ORIGIN + '/api/auth/password', {
      method: 'POST',
      headers,
      ...(body === undefined ? {} : { body }),
    }),
    res: { status: 200, statusText: 'OK', headers: new Headers() },
  }
}

function change(
  cookie: string | null,
  body: string | undefined = JSON.stringify(valid),
  headers: Record<string, string> = {},
) {
  const request = event(
    {
      origin: ORIGIN,
      'content-type': 'application/json',
      ...(cookie === null ? {} : { cookie }),
      ...headers,
    },
    body,
  )
  return Promise.resolve(
    (handler as unknown as (input: typeof request) => unknown)(request),
  )
}

describe('POST /api/auth/password', () => {
  let state: Awaited<ReturnType<typeof fixture>>
  beforeEach(async () => {
    state = await fixture()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test.each([
    [
      'a missing current password',
      JSON.stringify({ newPassword: NEXT }),
      INVALID,
    ],
    [
      'an empty current password',
      JSON.stringify({ ...valid, currentPassword: '' }),
      INVALID,
    ],
    [
      'a null current password',
      JSON.stringify({ ...valid, currentPassword: null }),
      INVALID,
    ],
    [
      'a short new password',
      JSON.stringify({ ...valid, newPassword: 'a'.repeat(11) }),
      SHORT,
    ],
    [
      'a NUL in the new password',
      JSON.stringify({ ...valid, newPassword: NEXT + '\0' }),
      INVALID,
    ],
    [
      'an oversized new password',
      JSON.stringify({ ...valid, newPassword: 'a'.repeat(1025) }),
      INVALID,
    ],
    [
      'an extra field',
      JSON.stringify({ ...valid, accountId: 'bystander' }),
      INVALID,
    ],
    [
      'a duplicated key',
      `{"currentPassword":"${CURRENT}","newPassword":"${NEXT}","newPassword":"${NEXT}"}`,
      INVALID,
    ],
    [
      'an unpaired surrogate',
      `{"currentPassword":"${CURRENT}","newPassword":"${NEXT}\\ud800"}`,
      INVALID,
    ],
    ['truncated JSON', `{"currentPassword":"${CURRENT}"`, INVALID],
    ['an empty body', '', INVALID],
  ])('refuses %s before reading credentials', async (_name, body, message) => {
    await expect(change(state.cookie, body)).rejects.toMatchObject({
      status: 400,
      message,
    })
    expect(state.findByAccount).not.toHaveBeenCalled()
    state.expectUnchanged()
  })

  test.each([
    ['another media type', { 'content-type': 'text/plain' }, 415],
    ['an encoded body', { 'content-encoding': 'gzip' }, 415],
    ['a foreign origin', { origin: 'https://other.example.invalid' }, 403],
  ])('refuses %s', async (_name, headers, status) => {
    await expect(
      change(state.cookie, JSON.stringify(valid), headers),
    ).rejects.toMatchObject({ status })
    expect(state.findByAccount).not.toHaveBeenCalled()
    state.expectUnchanged()
  })

  test('refuses a body over 4096 bytes', async () => {
    await expect(
      change(state.cookie, JSON.stringify(valid) + ' '.repeat(4096)),
    ).rejects.toMatchObject({ status: 413 })
    expect(state.findByAccount).not.toHaveBeenCalled()
    state.expectUnchanged()
  })

  test('refuses a caller without a session cookie', async () => {
    await expect(change(null)).rejects.toMatchObject({ status: 401 })
    expect(state.consumeLimit).not.toHaveBeenCalled()
    expect(state.findByAccount).not.toHaveBeenCalled()
    state.expectUnchanged()
  })

  test.each(['s', 'a'] as const)(
    'refuses when the %s limit is exhausted, even with valid credentials',
    async (exhausted) => {
      state.consumeLimit.mockImplementation(async (kind) => kind !== exhausted)
      await expect(change(state.cookie)).rejects.toMatchObject({ status: 429 })
      expect(state.findByAccount).not.toHaveBeenCalled()
      state.expectUnchanged()
    },
  )

  test.each([
    ['a different password', 'synthetic-wrong-password'],
    ['a trailing space', CURRENT + ' '],
    ['different letter case', CURRENT.toUpperCase()],
    ['the proposed new password', NEXT],
  ])(
    'refuses a current password that is %s',
    async (_name, currentPassword) => {
      await expect(
        change(
          state.cookie,
          JSON.stringify({ currentPassword, newPassword: NEXT }),
        ),
      ).rejects.toMatchObject({ status: 401, message: REFUSED })
      state.expectUnchanged()
    },
  )

  test('refuses an account without a password credential', async () => {
    state.findByAccount.mockResolvedValue(null)
    await expect(change(state.cookie)).rejects.toMatchObject({
      status: 401,
      message: REFUSED,
    })
    state.expectUnchanged()
  })

  test('a stale credential snapshot revokes nothing', async () => {
    state.replacePassword.mockResolvedValue(false)
    await expect(change(state.cookie)).rejects.toMatchObject({
      status: 401,
      message: REFUSED,
    })
    expect(state.replacePassword).toHaveBeenCalledTimes(1)
    expect(state.revokeOtherSessions).not.toHaveBeenCalled()
    expect(state.sessions.sessionForTest('other_session')?.revokedAt).toBeNull()
  })

  test('a failed replacement is attempted once and revokes nothing', async () => {
    state.replacePassword.mockRejectedValue(new Error('synthetic outage'))
    await expect(change(state.cookie)).rejects.toMatchObject({
      status: 503,
      message: 'Não foi possível alterar a senha agora.',
    })
    expect(state.replacePassword).toHaveBeenCalledTimes(1)
    expect(state.revokeOtherSessions).not.toHaveBeenCalled()
    expect(state.sessions.sessionForTest('other_session')?.revokedAt).toBeNull()
  })

  test('a snapshot that went stale before replacement revokes nothing', async () => {
    state.findByAccount.mockResolvedValueOnce({
      ...state.stored,
      credentialVersion: '-1',
    })
    await expect(change(state.cookie)).rejects.toMatchObject({
      status: 401,
      message: REFUSED,
    })
    expect(state.replacePassword).toHaveBeenCalledTimes(1)
    expect(state.transaction.events).toEqual(['begin', 'commit'])
    expect(state.revokeOtherSessions).not.toHaveBeenCalled()
    expect(state.stored).toMatchObject({
      passwordHash: currentHash,
      credentialVersion: '0',
    })
    for (const id of ['current_session', 'other_session', 'bystander_session'])
      expect(state.sessions.sessionForTest(id)?.revokedAt).toBeNull()
  })

  test.each([
    ['revocation', 'failRevoke'],
    ['commit', 'failCommit'],
  ] as const)(
    'a failed %s keeps the old password and sessions and reports no success',
    async (_name, failure) => {
      state.transaction[failure] = true
      await expect(change(state.cookie)).rejects.toMatchObject({
        status: 503,
        message: 'Não foi possível alterar a senha agora.',
      })
      expect(state.replacePassword).toHaveBeenCalledTimes(1)
      expect(state.transaction.events).toEqual(['begin', 'rollback'])
      expect(state.revokeOtherSessions).not.toHaveBeenCalled()
      expect(state.stored).toMatchObject({
        passwordHash: currentHash,
        credentialVersion: '0',
      })
      expect(await verifyPassword(state.stored.passwordHash, CURRENT)).toBe(
        true,
      )
      for (const id of [
        'current_session',
        'other_session',
        'bystander_session',
      ])
        expect(state.sessions.sessionForTest(id)?.revokedAt).toBeNull()
    },
  )

  test('does not change a password it cannot follow with revocation', async () => {
    delete state.runtime.sessions.revokeOtherSessions
    await expect(change(state.cookie)).rejects.toMatchObject({ status: 503 })
    state.expectUnchanged()
  })

  test('a valid change replaces the hash and revokes all but the calling session atomically', async () => {
    const fixed = Date.now() + 5_000
    vi.spyOn(Date, 'now').mockReturnValue(fixed)
    await expect(change(state.cookie)).resolves.toEqual({
      message: 'Senha alterada. As outras sessões foram encerradas.',
    })

    expect(state.replacePassword).toHaveBeenCalledTimes(1)
    expect(state.replacePassword.mock.calls[0]![0]).toEqual({
      accountId: 'account',
      passwordHash: currentHash,
      credentialVersion: '0',
      sessionVersion: '0',
    })
    expect(state.stored.passwordHash).not.toContain(NEXT)
    expect(await verifyPassword(state.stored.passwordHash, NEXT)).toBe(true)
    expect(await verifyPassword(state.stored.passwordHash, CURRENT)).toBe(false)

    expect(state.replacePassword.mock.calls[0]![1]).not.toContain(NEXT)
    expect(state.replacePassword.mock.calls[0]![2]).toEqual({
      keepSessionId: 'current_session',
      now: fixed,
    })
    expect(state.transaction.events).toEqual(['begin', 'commit'])
    expect(state.revokeOtherSessions).not.toHaveBeenCalled()
    expect(state.sessions.sessionForTest('other_session')?.revokedAt).toBe(
      fixed,
    )
    expect(
      state.sessions.sessionForTest('current_session')?.revokedAt,
    ).toBeNull()
    expect(
      state.sessions.sessionForTest('bystander_session')?.revokedAt,
    ).toBeNull()
    await expect(
      authenticatedSession(event({ cookie: state.cookie }), state.runtime),
    ).resolves.toEqual({ accountId: 'account' })

    // The old password no longer authorizes a further change.
    await expect(change(state.cookie)).rejects.toMatchObject({
      status: 401,
      message: REFUSED,
    })
    expect(state.replacePassword).toHaveBeenCalledTimes(1)
    expect(state.revokeOtherSessions).not.toHaveBeenCalled()
  })
})
