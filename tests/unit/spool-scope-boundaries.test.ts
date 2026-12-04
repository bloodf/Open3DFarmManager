// SPDX-License-Identifier: AGPL-3.0-or-later
// Boundaries of the farm-scoped spool storage contract (scope.ts), driven
// through its implementation with an in-process driver double. The double only
// records statement text and returns canned rows: no SQL is executed.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { PostgresSpoolLibrary } from '../../apps/farm/server/storage/postgres-spool-library.ts'
import { issueLegacyToken } from '../../apps/farm/server/storage/spool-library-credential.ts'
import type {
  AccountSessionState,
  SessionRecord,
} from '../../apps/farm/server/utils/auth/session-contract.ts'
import { spoolFeedBus } from '../../apps/farm/server/utils/spool-library/events.ts'
import type {
  SpoolLibraryAccess,
  SpoolLibraryAuthority,
  SpoolLibraryRepository,
} from '../../apps/farm/server/utils/spool-library/scope.ts'

const FARM = '11111111-1111-4111-8111-111111111111'
const OTHER_FARM = '22222222-2222-4222-8222-222222222222'
const SESSION = 'session-record-1'
const NOW = 10_000
const policy = { idleTimeoutMs: 1_000 }

interface Statement {
  text: string
  values: unknown[]
}

interface World {
  session: SessionRecord | null
  account: AccountSessionState | null
  /** Membership rows keyed by farm id. */
  members: Record<string, { role: string; revoked_at: number | null }>
  credential: { farmId: string; access: string; secretSha256: string } | null
}

function world(role = 'owner'): World {
  return {
    session: {
      id: SESSION,
      accountId: 'account-1',
      accountVersion: 1,
      createdAt: 9_000,
      lastSeenAt: 9_500,
      absoluteExpiresAt: 50_000,
      revokedAt: null,
    },
    account: { id: 'account-1', sessionVersion: 1, disabled: false },
    members: { [FARM]: { role, revoked_at: null } },
    credential: null,
  }
}

const isWrite = (statement: Statement) =>
  /^\s*(INSERT|UPDATE|DELETE)\b/.test(statement.text)

function fakeDriver(state: World) {
  const statements: Statement[] = []
  const transactions: ('committed' | 'rolled-back')[] = []
  const savepoints = { count: 0 }
  function rowsFor(text: string, values: unknown[]): unknown[] {
    if (text.includes('FROM farm.session_accounts'))
      return state.account ? [state.account] : []
    if (text.includes('FROM farm.account_sessions'))
      return state.session ? [state.session] : []
    if (text.includes('FROM farm.memberships')) {
      const row = state.members[String(values[0])]
      return row ? [row] : []
    }
    if (text.includes('AS "secretSha256"'))
      return state.credential ? [state.credential] : []
    return []
  }
  function tag(first: unknown, ...values: unknown[]) {
    // `sql(object)` is the column-list helper, not a statement.
    if (!Array.isArray(first) || !('raw' in first)) return first
    const text = first.join('?').replace(/\s+/g, ' ').trim()
    statements.push({ text, values })
    return Promise.resolve(rowsFor(text, values))
  }
  const handle = Object.assign(tag, {
    json: (value: unknown) => value,
    unsafe: (value: string) => value,
    async savepoint(work: (sp: unknown) => Promise<unknown>) {
      savepoints.count++
      return work(handle)
    },
  })
  const sql = {
    async begin(work: (tx: unknown) => Promise<unknown>) {
      try {
        const result = await work(handle)
        transactions.push('committed')
        return result
      } catch (error) {
        transactions.push('rolled-back')
        throw error
      }
    },
  }
  return {
    library: new PostgresSpoolLibrary(sql as never, () => NOW),
    statements,
    transactions,
    savepoints,
    writes: () => statements.filter(isWrite),
  }
}

const sessionAuthority = (farmId = FARM): SpoolLibraryAuthority => ({
  kind: 'session',
  sessionRecordId: SESSION,
  policy,
  farmId,
})

function withCredential(access: string) {
  const issued = issueLegacyToken()
  const state = world()
  // A legacy credential must not depend on any member session.
  state.session = null
  state.account = null
  state.members = {}
  state.credential = {
    farmId: FARM,
    access,
    secretSha256: issued.secretSha256,
  }
  return { state, issued }
}

/** Every repository operation, split by whether the contract lets `read` run it. */
type Operation = (repo: SpoolLibraryRepository) => Promise<{ ok: boolean }>

const field = {
  entityType: 'spool' as const,
  key: 'shelf',
  name: 'Prateleira',
  fieldType: 'text' as const,
  order: 0,
  unit: null,
  defaultValue: null,
  choices: null,
  multiChoice: false,
}

const mutations: Record<string, Operation> = {
  'extraFields.upsert': (r) => r.extraFields.upsert(field),
  'extraFields.delete': (r) => r.extraFields.delete('spool', 'shelf'),
  'settings.set': (r) => r.settings.set('currency', 'BRL'),
  'settings.reset': (r) => r.settings.reset('currency'),
  renameSpoolFieldValue: (r) => r.renameSpoolFieldValue('location', 'A', 'B'),
  'vendors.create': (r) => r.vendors.create({ name: 'Marca' }),
  'vendors.update': (r) => r.vendors.update(1, { name: 'Marca' }),
  'vendors.delete': (r) => r.vendors.delete(1),
  'filaments.create': (r) =>
    r.filaments.create({ density: 1.24, diameter: 1.75 }),
  'filaments.update': (r) => r.filaments.update(1, { name: 'PLA' }),
  'filaments.delete': (r) => r.filaments.delete(1),
  'spools.create': (r) => r.spools.create({ filamentId: 1 }),
  'spools.update': (r) => r.spools.update(1, { location: 'B' }),
  'spools.delete': (r) => r.spools.delete(1),
  'spools.use': (r) => r.spools.use(1, 5),
}

const reads: Record<string, Operation> = {
  'extraFields.list': (r) => r.extraFields.list('spool'),
  'settings.list': (r) => r.settings.list(),
  'locations.list': (r) => r.locations.list(),
  'vendors.list': (r) => r.vendors.list({ limit: 10 }),
  'vendors.get': (r) => r.vendors.get(1),
  'filaments.list': (r) => r.filaments.list({ limit: 10 }),
  'filaments.get': (r) => r.filaments.get(1),
  'spools.list': (r) => r.spools.list({ limit: 10 }),
  'spools.get': (r) => r.spools.get(1),
}

/** Run one operation in its own scope and report what reached the driver. */
async function runIn(
  state: World,
  authority: SpoolLibraryAuthority,
  operation: Operation,
) {
  const driver = fakeDriver(state)
  let before = 0
  let result: { ok: boolean; reason?: string } | undefined
  let access: SpoolLibraryAccess | undefined
  await driver.library.withScope(authority, async (repo) => {
    access = repo.access
    before = driver.statements.length
    result = await operation(repo)
    return { ok: true, value: null }
  })
  const inside = driver.statements
    .slice(before)
    // The authority bookkeeping that follows the work is not the operation's.
    .filter((s) => !s.text.startsWith('UPDATE farm.account_sessions'))
  return { result, access, inside, savepoints: driver.savepoints.count }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('session authority', () => {
  test.each([
    ['owner', 'manage'],
    ['admin', 'manage'],
    ['operator', 'write'],
    ['viewer', 'read'],
  ])('binds a %s to the named farm with %s access', async (role, access) => {
    const driver = fakeDriver(world(role))
    const result = await driver.library.withScope(
      sessionAuthority(),
      async (repo) => {
        await repo.spools.get(1)
        return { ok: true, value: [repo.farmId, repo.access] }
      },
    )
    expect(result).toEqual({ ok: true, value: [FARM, access] })
    const scoped = driver.statements.filter((s) =>
      /farm\.(memberships|spools)\b/.test(s.text),
    )
    expect(scoped).toHaveLength(2)
    for (const statement of scoped) expect(statement.values).toContain(FARM)
    expect(driver.transactions).toEqual(['committed'])
  })

  test.each<[string, (state: World) => void, string]>([
    ['no session record', (s) => (s.session = null), 'unauthorized'],
    ['no account', (s) => (s.account = null), 'unauthorized'],
    [
      'a revoked session',
      (s) => (s.session!.revokedAt = 9_600),
      'unauthorized',
    ],
    [
      'an expired session',
      (s) => (s.session!.absoluteExpiresAt = NOW),
      'unauthorized',
    ],
    [
      'an idle session',
      (s) => (s.session!.lastSeenAt = NOW - policy.idleTimeoutMs),
      'unauthorized',
    ],
    ['a disabled account', (s) => (s.account!.disabled = true), 'unauthorized'],
    [
      'a superseded account version',
      (s) => (s.account!.sessionVersion = 2),
      'unauthorized',
    ],
    ['no membership', (s) => (s.members = {}), 'forbidden'],
    [
      'membership of another farm only',
      (s) => (s.members = { [OTHER_FARM]: s.members[FARM]! }),
      'forbidden',
    ],
    [
      'a revoked membership',
      (s) => (s.members[FARM]!.revoked_at = 1),
      'forbidden',
    ],
    ['an unknown role', (s) => (s.members[FARM]!.role = 'guest'), 'forbidden'],
  ])('refuses %s without running work or writing', async (_, edit, reason) => {
    const state = world()
    edit(state)
    const driver = fakeDriver(state)
    const work = vi.fn()
    expect(await driver.library.withScope(sessionAuthority(), work)).toEqual({
      ok: false,
      reason,
    })
    expect(work).not.toHaveBeenCalled()
    expect(driver.writes()).toEqual([])
    expect(driver.transactions).toEqual(['rolled-back'])
  })

  test.each<[string, Partial<Record<string, unknown>>]>([
    ['farm id', { farmId: 'not-a-farm' }],
    ['session record id', { sessionRecordId: 'bad id' }],
    ['idle timeout', { policy: { idleTimeoutMs: 0 } }],
  ])('rejects a malformed %s before any transaction', async (_, patch) => {
    const driver = fakeDriver(world())
    const work = vi.fn()
    expect(
      await driver.library.withScope(
        { ...sessionAuthority(), ...patch } as SpoolLibraryAuthority,
        work,
      ),
    ).toEqual({ ok: false, reason: 'invalid-input' })
    expect(work).not.toHaveBeenCalled()
    expect(driver.statements).toEqual([])
    expect(driver.transactions).toEqual([])
  })

  test('rolls back work when the session is no longer valid afterwards', async () => {
    const state = world()
    const driver = fakeDriver(state)
    const result = await driver.library.withScope(
      sessionAuthority(),
      async (repo) => {
        await repo.vendors.delete(1)
        await repo.settings.set('currency', 'BRL')
        state.account!.disabled = true
        return { ok: true, value: true }
      },
    )
    expect(result).toEqual({ ok: false, reason: 'unauthorized' })
    expect(driver.writes().length).toBeGreaterThan(0)
    expect(driver.transactions).toEqual(['rolled-back'])
    expect(
      driver
        .writes()
        .filter((s) => s.text.startsWith('UPDATE farm.account_sessions')),
    ).toEqual([])
  })
})

describe('legacy credential authority', () => {
  test.each(['read', 'write'] as const)(
    'takes farm and %s access from the stored credential only',
    async (access) => {
      const { state, issued } = withCredential(access)
      const driver = fakeDriver(state)
      const result = await driver.library.withScope(
        // A farm smuggled next to the token must be ignored.
        {
          kind: 'legacy-credential',
          token: issued.token,
          farmId: OTHER_FARM,
        } as SpoolLibraryAuthority,
        async (repo) => {
          await repo.spools.get(1)
          return { ok: true, value: [repo.farmId, repo.access] }
        },
      )
      expect(result).toEqual({ ok: true, value: [FARM, access] })
      const lookup = driver.statements.find((s) =>
        s.text.includes('AS "secretSha256"'),
      )!
      expect(lookup.values).toEqual([issued.credentialId])
      expect(lookup.text).toContain('revoked_at IS NULL')
      const secret = issued.token.split('.')[2]!
      const sent = JSON.stringify(driver.statements)
      expect(sent).not.toContain(secret)
      expect(sent).not.toContain(OTHER_FARM)
      // Only the throttled last-use stamp; no member session is consulted.
      expect(driver.writes()).toHaveLength(1)
      expect(driver.writes()[0]!.text).toContain(
        'farm.spool_library_credentials SET last_used_at',
      )
      expect(sent).not.toMatch(/session_accounts|memberships/)
    },
  )

  test.each<[string, (state: World) => void]>([
    ['an unknown or revoked credential', (s) => (s.credential = null)],
    [
      'a wrong secret',
      (s) => (s.credential!.secretSha256 = issueLegacyToken().secretSha256),
    ],
    ['a stored manage access', (s) => (s.credential!.access = 'manage')],
  ])('refuses %s uniformly without writing', async (_, edit) => {
    const { state, issued } = withCredential('write')
    edit(state)
    const driver = fakeDriver(state)
    const work = vi.fn()
    expect(
      await driver.library.withScope(
        { kind: 'legacy-credential', token: issued.token },
        work,
      ),
    ).toEqual({ ok: false, reason: 'unauthorized' })
    expect(work).not.toHaveBeenCalled()
    expect(driver.writes()).toEqual([])
    expect(driver.transactions).toEqual(['rolled-back'])
  })

  test('refuses a malformed token before any transaction', async () => {
    const driver = fakeDriver(world())
    const work = vi.fn()
    expect(
      await driver.library.withScope(
        { kind: 'legacy-credential', token: 'sl1.nope' },
        work,
      ),
    ).toEqual({ ok: false, reason: 'unauthorized' })
    expect(work).not.toHaveBeenCalled()
    expect(driver.statements).toEqual([])
    expect(driver.transactions).toEqual([])
  })
})

describe('operation access separation', () => {
  test('classifies every repository operation', async () => {
    const driver = fakeDriver(world())
    const names: string[] = []
    await driver.library.withScope(sessionAuthority(), async (repo) => {
      const groups = {
        extraFields: repo.extraFields,
        settings: repo.settings,
        locations: repo.locations,
        vendors: repo.vendors,
        filaments: repo.filaments,
        spools: repo.spools,
      }
      for (const [group, operations] of Object.entries(groups))
        for (const name of Object.keys(operations))
          names.push(`${group}.${name}`)
      names.push('renameSpoolFieldValue')
      return { ok: true, value: null }
    })
    expect(names.sort()).toEqual(
      [...Object.keys(mutations), ...Object.keys(reads)].sort(),
    )
  })

  const readOnly: [
    string,
    () => { state: World; authority: SpoolLibraryAuthority },
  ][] = [
    [
      'viewer session',
      () => ({ state: world('viewer'), authority: sessionAuthority() }),
    ],
    [
      'read credential',
      () => {
        const { state, issued } = withCredential('read')
        return {
          state,
          authority: { kind: 'legacy-credential', token: issued.token },
        }
      },
    ],
  ]

  describe.each(readOnly)('%s', (_, setup) => {
    test.each(Object.entries(mutations))(
      'is denied %s before the repository is touched',
      async (_name, operation) => {
        const { state, authority } = setup()
        const run = await runIn(state, authority, operation)
        expect(run.access).toBe('read')
        expect(run.result).toEqual({ ok: false, reason: 'denied' })
        expect(run.inside).toEqual([])
        expect(run.savepoints).toBe(0)
      },
    )

    test.each(Object.entries(reads))(
      'runs %s without writing',
      async (_name, operation) => {
        const { state, authority } = setup()
        const run = await runIn(state, authority, operation)
        expect(run.result).not.toMatchObject({ reason: 'denied' })
        expect(run.savepoints).toBe(1)
        expect(run.inside).toHaveLength(1)
        expect(run.inside.filter(isWrite)).toEqual([])
        expect(run.inside[0]!.values).toContain(FARM)
      },
    )
  })

  // Positive control: the same calls do reach the driver on a write scope.
  test.each(Object.entries(mutations))(
    'lets an operator attempt %s within its own farm',
    async (_name, operation) => {
      const run = await runIn(world('operator'), sessionAuthority(), operation)
      expect(run.access).toBe('write')
      expect(run.result).not.toMatchObject({ reason: 'denied' })
      expect(run.savepoints).toBe(1)
      expect(run.inside.length).toBeGreaterThan(0)
      for (const statement of run.inside.filter((s) =>
        /\b(FROM|INTO|UPDATE) farm\./.test(s.text),
      ))
        expect(statement.values).toContain(FARM)
    },
  )

  test('a refusal returned by the work rolls the whole scope back', async () => {
    const driver = fakeDriver(world())
    const result = await driver.library.withScope(
      sessionAuthority(),
      async (repo) => {
        await repo.settings.set('currency', 'BRL')
        return { ok: false, reason: 'conflict' }
      },
    )
    expect(result).toEqual({ ok: false, reason: 'conflict' })
    expect(driver.transactions).toEqual(['rolled-back'])
  })

  test('a thrown failure rolls back and carries no driver detail', async () => {
    const driver = fakeDriver(world())
    const result = await driver.library.withScope(
      sessionAuthority(),
      async () => {
        throw new Error('synthetic driver detail')
      },
    )
    expect(result).toEqual({ ok: false, reason: 'storage-unavailable' })
    expect(driver.transactions).toEqual(['rolled-back'])
  })
})

describe('legacy credential management', () => {
  const input = {
    sessionRecordId: SESSION,
    policy,
    farmId: FARM,
  }
  const credentialId = '33333333-3333-4333-8333-333333333333'

  test.each(['operator', 'viewer'])(
    'is denied to a %s without touching credentials',
    async (role) => {
      const closed = vi.spyOn(spoolFeedBus, 'closeCredential')
      const calls = [
        (library: PostgresSpoolLibrary) =>
          library.issueLegacyCredential({
            ...input,
            label: 'Fatiador',
            access: 'write',
          }),
        (library: PostgresSpoolLibrary) => library.listLegacyCredentials(input),
        (library: PostgresSpoolLibrary) =>
          library.revokeLegacyCredential({ ...input, credentialId }),
      ]
      for (const call of calls) {
        const driver = fakeDriver(world(role))
        expect(await call(driver.library)).toEqual({
          ok: false,
          reason: 'denied',
        })
        expect(
          driver.statements.filter((s) =>
            s.text.includes('spool_library_credentials'),
          ),
        ).toEqual([])
        // The session touch is the only statement, and it is rolled back too.
        expect(
          driver
            .writes()
            .filter(
              (s) => !s.text.startsWith('UPDATE farm.account_sessions SET'),
            ),
        ).toEqual([])
        expect(driver.transactions).toEqual(['rolled-back'])
      }
      expect(closed).not.toHaveBeenCalled()
    },
  )

  test('revocation is bound to the session farm and closes no feed on a miss', async () => {
    const closed = vi.spyOn(spoolFeedBus, 'closeCredential')
    const driver = fakeDriver(world('admin'))
    expect(
      await driver.library.revokeLegacyCredential({ ...input, credentialId }),
    ).toEqual({ ok: false, reason: 'not-found' })
    const revoke = driver.statements.find((s) =>
      s.text.startsWith('UPDATE farm.spool_library_credentials'),
    )!
    expect(revoke.text).toContain('farm_id=?::uuid')
    expect(revoke.values).toEqual([NOW, credentialId, FARM])
    expect(driver.transactions).toEqual(['rolled-back'])
    expect(closed).not.toHaveBeenCalled()
  })
})
