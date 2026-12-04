import assert from 'node:assert/strict'
import test from 'node:test'
import { PostgresSessionRepository } from '../../apps/farm/server/storage/postgres-session.ts'
import { PostgresCredentials } from '../../apps/farm/server/storage/postgres-credentials.ts'

function database() {
  const statements: Array<{ sql: string; values: unknown[] }> = []
  const query = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const statement = strings.join('?')
    statements.push({ sql: statement, values })
    return Promise.resolve(
      statement.includes('RETURNING account_id')
        ? [{ account_id: 'account-1' }]
        : [],
    )
  }
  const sql = Object.assign(query, {
    begin: async <T>(operation: (tx: typeof query) => Promise<T>) =>
      operation(query),
  })
  return { sql: sql as never, statements }
}

test('password replacement is conditional on the credential snapshot', async () => {
  const db = database()
  const credentials = new PostgresCredentials(db.sql)
  const updated = await credentials.replacePassword(
    {
      accountId: 'account-1',
      passwordHash: 'old-hash',
      credentialVersion: '4',
      sessionVersion: '2',
    },
    'new-hash',
  )
  assert.equal(updated, true)
  const update = db.statements.at(-1)!
  assert.match(update.sql, /credential_version::text = \?/)
  assert.match(update.sql, /password_hash = \?/)
  assert.deepEqual(update.values, ['new-hash', 'account-1', '4', 'old-hash'])
})

test('password change revokes other sessions while keeping the current session', async () => {
  const db = database()
  const sessions = new PostgresSessionRepository(db.sql)
  await sessions.revokeOtherSessions('account-1', 'session-current', 1234)
  const revoke = db.statements.at(-1)!
  assert.match(
    revoke.sql,
    /account_id = \? AND id <> \? AND revoked_at IS NULL/,
  )
  assert.deepEqual(revoke.values, [1234, 'account-1', 'session-current', 1234])
})

test('sign out everywhere increments the account session version', async () => {
  const db = database()
  const sessions = new PostgresSessionRepository(db.sql)
  await sessions.revokeAccountSessions('account-1')
  assert.match(
    db.statements.at(-1)!.sql,
    /session_version = session_version \+ 1/,
  )
  assert.deepEqual(db.statements.at(-1)!.values, ['account-1'])
})

// A fake SQL client that models one transaction over in-memory rows: writes go
// to a working copy that is published only when the transaction callback
// resolves and the simulated commit succeeds. It interprets only the two
// UPDATE statements under test; no SQL is executed, so this is not proof of
// real Postgres rollback.
function transactional(
  options: { failOn?: RegExp; failCommit?: boolean } = {},
) {
  type Session = {
    id: string
    accountId: string
    createdAt: number
    revokedAt: number | null
  }
  let committed = {
    credential: {
      accountId: 'account-1',
      passwordHash: 'old-hash',
      version: 4,
    },
    sessions: [
      {
        id: 'session-current',
        accountId: 'account-1',
        createdAt: 1000,
        revokedAt: null,
      },
      {
        id: 'session-other',
        accountId: 'account-1',
        createdAt: 1000,
        revokedAt: null,
      },
      {
        id: 'session-revoked',
        accountId: 'account-1',
        createdAt: 1000,
        revokedAt: 900,
      },
      {
        id: 'session-future',
        accountId: 'account-1',
        createdAt: 5000,
        revokedAt: null,
      },
      {
        id: 'session-bystander',
        accountId: 'account-2',
        createdAt: 1000,
        revokedAt: null,
      },
    ] as Session[],
  }
  const statements: Array<{ sql: string; values: unknown[] }> = []
  const events: string[] = []
  const query = () => {
    throw new Error('replacePassword must not query outside a transaction')
  }
  const sql = Object.assign(query, {
    begin: async <T>(operation: (tx: unknown) => Promise<T>) => {
      events.push('begin')
      const working = structuredClone(committed)
      const tx = (strings: TemplateStringsArray, ...values: unknown[]) => {
        const statement = strings.join('?')
        statements.push({ sql: statement, values })
        if (options.failOn?.test(statement))
          return Promise.reject(new Error('synthetic statement failure'))
        if (statement.includes('UPDATE farm.password_credentials')) {
          const [hash, accountId, version, oldHash] = values
          const row = working.credential
          if (
            row.accountId !== accountId ||
            String(row.version) !== version ||
            row.passwordHash !== oldHash
          )
            return Promise.resolve([])
          row.passwordHash = hash as string
          row.version += 1
          return Promise.resolve([{ account_id: row.accountId }])
        }
        if (statement.includes('UPDATE farm.account_sessions')) {
          const [now, accountId, keep, createdBound] = values
          for (const session of working.sessions)
            if (
              session.accountId === accountId &&
              session.id !== keep &&
              session.revokedAt === null &&
              session.createdAt <= (createdBound as number)
            )
              session.revokedAt = now as number
          return Promise.resolve([])
        }
        return Promise.resolve([])
      }
      let result: T
      try {
        result = await operation(tx)
      } catch (error) {
        events.push('rollback')
        throw error
      }
      if (options.failCommit) {
        events.push('rollback')
        throw new Error('synthetic commit failure')
      }
      committed = working
      events.push('commit')
      return result
    },
  })
  return {
    sql: sql as never,
    statements,
    events,
    state: () => committed,
    revokedAt: (id: string) =>
      committed.sessions.find((session) => session.id === id)!.revokedAt,
  }
}

const snapshot = {
  accountId: 'account-1',
  passwordHash: 'old-hash',
  credentialVersion: '4',
  sessionVersion: '2',
}
const REVOKE_SQL =
  /^UPDATE farm\.account_sessions SET revoked_at = \? WHERE account_id = \? AND id <> \? AND revoked_at IS NULL AND created_at <= \?$/

test('password replacement revokes other sessions in the same transaction', async () => {
  const db = transactional()
  const credentials = new PostgresCredentials(db.sql)
  const updated = await credentials.replacePassword(snapshot, 'new-hash', {
    keepSessionId: 'session-current',
    now: 2000,
  })
  assert.equal(updated, true)
  assert.deepEqual(db.events, ['begin', 'commit'])
  const update = db.statements.findIndex((s) =>
    s.sql.includes('UPDATE farm.password_credentials'),
  )
  const revoke = db.statements.at(-1)!
  assert.equal(update, db.statements.length - 2)
  assert.match(revoke.sql, REVOKE_SQL)
  assert.deepEqual(revoke.values, [2000, 'account-1', 'session-current', 2000])
  assert.equal(db.state().credential.passwordHash, 'new-hash')
  assert.equal(db.state().credential.version, 5)
  assert.equal(db.revokedAt('session-current'), null)
  assert.equal(db.revokedAt('session-other'), 2000)
  assert.equal(db.revokedAt('session-revoked'), 900)
  assert.equal(db.revokedAt('session-future'), null)
  assert.equal(db.revokedAt('session-bystander'), null)
})

test('the revocation statement matches the session repository statement', async () => {
  const db = database()
  await new PostgresSessionRepository(db.sql).revokeOtherSessions(
    'account-1',
    'session-current',
    2000,
  )
  const fake = transactional()
  await new PostgresCredentials(fake.sql).replacePassword(
    snapshot,
    'new-hash',
    { keepSessionId: 'session-current', now: 2000 },
  )
  assert.deepEqual(fake.statements.at(-1), db.statements.at(-1))
})

test('a stale snapshot updates nothing and revokes nothing', async () => {
  const db = transactional()
  const credentials = new PostgresCredentials(db.sql)
  const updated = await credentials.replacePassword(
    { ...snapshot, credentialVersion: '3' },
    'new-hash',
    { keepSessionId: 'session-current', now: 2000 },
  )
  assert.equal(updated, false)
  assert.equal(
    db.statements.some((s) => s.sql.includes('farm.account_sessions SET')),
    false,
  )
  assert.equal(db.state().credential.passwordHash, 'old-hash')
  assert.equal(db.state().credential.version, 4)
  assert.equal(db.revokedAt('session-other'), null)
})

test('a failed revocation rolls back the password replacement', async () => {
  const db = transactional({ failOn: /UPDATE farm\.account_sessions/ })
  const credentials = new PostgresCredentials(db.sql)
  await assert.rejects(
    credentials.replacePassword(snapshot, 'new-hash', {
      keepSessionId: 'session-current',
      now: 2000,
    }),
    /synthetic statement failure/,
  )
  assert.deepEqual(db.events, ['begin', 'rollback'])
  assert.ok(
    db.statements.some((s) =>
      s.sql.includes('UPDATE farm.password_credentials'),
    ),
  )
  assert.equal(db.state().credential.passwordHash, 'old-hash')
  assert.equal(db.state().credential.version, 4)
  assert.equal(db.revokedAt('session-other'), null)
})

test('a failed commit publishes neither the password nor the revocation', async () => {
  const db = transactional({ failCommit: true })
  const credentials = new PostgresCredentials(db.sql)
  await assert.rejects(
    credentials.replacePassword(snapshot, 'new-hash', {
      keepSessionId: 'session-current',
      now: 2000,
    }),
    /synthetic commit failure/,
  )
  assert.deepEqual(db.events, ['begin', 'rollback'])
  assert.equal(
    db.statements.at(-1)!.sql.includes('farm.account_sessions'),
    true,
  )
  assert.equal(db.state().credential.passwordHash, 'old-hash')
  assert.equal(db.revokedAt('session-other'), null)
})

test('invalid revocation requests are refused before the transaction', async () => {
  for (const [accountId, keepSessionId, now] of [
    ['account-1', '', 2000],
    ['account-1', 'session current', 2000],
    ['account-1', 'x'.repeat(129), 2000],
    ['account-1', 'session-current', -1],
    ['account-1', 'session-current', 1.5],
    ['account-1', 'session-current', Number.NaN],
    ['account 1', 'session-current', 2000],
  ] as const) {
    const db = transactional()
    await assert.rejects(
      new PostgresCredentials(db.sql).replacePassword(
        { ...snapshot, accountId },
        'new-hash',
        { keepSessionId, now },
      ),
      /Invalid revocation request/,
    )
    assert.deepEqual(db.events, [])
    assert.deepEqual(db.statements, [])
  }
})

test('the two-argument form replaces the password without revoking sessions', async () => {
  const db = transactional()
  const updated = await new PostgresCredentials(db.sql).replacePassword(
    snapshot,
    'new-hash',
  )
  assert.equal(updated, true)
  assert.deepEqual(db.events, ['begin', 'commit'])
  assert.equal(
    db.statements.some((s) => s.sql.includes('farm.account_sessions SET')),
    false,
  )
  assert.equal(db.revokedAt('session-other'), null)
})
