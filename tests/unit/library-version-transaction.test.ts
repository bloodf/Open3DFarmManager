import { registerHooks } from 'node:module'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PostgresLibrary } from '../../apps/farm/server/utils/library/store.ts'

const boundary = { send: vi.fn(), release: vi.fn() }
const poolKey = Symbol.for('library-version-transaction-pool')
Reflect.set(globalThis, poolKey, boundary)
// Intercept only the driver's native ESM pool import. Its SQL builder and
// transaction wrapper remain the production implementations.
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === './pool.js' &&
      context.parentURL?.endsWith('/postgres/src/index.js')
    )
      return {
        shortCircuit: true,
        url:
          'data:text/javascript,' +
          encodeURIComponent(`
          export function Pool() {
            const boundary = globalThis[Symbol.for('library-version-transaction-pool')]
            return { lease: async () => ({
              send: boundary.send,
              release: boundary.release,
              closed: new Promise(() => {}),
              connection: { closed: false },
            }) }
          }
        `),
      }
    return nextResolve(specifier, context)
  },
})
const { default: createSql } = await import('postgres')
afterAll(() => {
  hooks.deregister()
  Reflect.deleteProperty(globalThis, poolKey)
})

const farmId = '11111111-1111-4111-8111-111111111111'
const item = {
  id: '22222222-2222-4222-8222-222222222222',
  title: 'Peça',
  tags: [],
  archived: false,
  createdAt: 100,
}
const version = {
  id: '33333333-3333-4333-8333-333333333333',
  itemId: item.id,
  versionNumber: 1,
  sha256: 'a'.repeat(64),
  sizeBytes: 10,
  storageLocation: 'server',
  agentId: null,
  originalName: 'peca.gcode',
  kind: 'gcode',
  plateCount: 1,
  metadata: {},
  hasThumbnail: false,
  notes: '',
  uploadedBy: 'account',
  createdAt: 100,
  deletedAt: null,
  purgedAt: null,
} as const
const input = {
  farmId,
  sessionRecordId: 'session',
  policy: { idleTimeoutMs: 1000 },
  version: {
    title: 'Peça',
    sha256: version.sha256,
    sizeBytes: 10,
    location: 'server',
    originalName: 'peca.gcode',
    kind: 'gcode',
    plateCount: 1,
    metadata: {},
  },
} as const

type Query = {
  build(): { text: string; values: unknown[] }
  resolve(value: unknown): void
  reject(error: Error): void
}
type MissingReceipt = 'item' | 'number' | 'version' | null

function poolFixture(missing: MissingReceipt = null, mode = 'server') {
  const commands: string[] = []
  const writes: string[] = []
  let pendingVersions = 0
  let committedVersions = 0
  boundary.send.mockImplementation((query: Query) => {
    const { text } = query.build()
    const sql = text.replace(/\s+/g, ' ').trim()
    commands.push(sql)
    let rows: unknown = []
    if (sql === 'begin') pendingVersions = 0
    else if (sql === 'commit') {
      committedVersions += pendingVersions
      pendingVersions = 0
      rows = { command: 'COMMIT' }
    } else if (sql === 'rollback') pendingVersions = 0
    else if (
      sql.startsWith('SET LOCAL') ||
      sql.includes('pg_advisory_xact_lock')
    ) {
      // Session limits and advisory locks do not mutate library records.
    } else if (sql.includes('FROM farm.session_accounts'))
      rows = [{ id: 'account', sessionVersion: 1, disabled: false }]
    else if (sql.includes('FROM farm.account_sessions'))
      rows = [
        {
          id: 'session',
          accountId: 'account',
          accountVersion: 1,
          createdAt: 0,
          lastSeenAt: 0,
          absoluteExpiresAt: 10000,
          revokedAt: null,
        },
      ]
    else if (sql.includes('FROM farm.memberships'))
      rows = [{ role: 'owner', revoked_at: null }]
    else if (sql.includes('FROM farm.library_settings'))
      rows = [
        {
          storageMode: mode,
          quotaBytes: 1000,
          retentionDays: 30,
          keepVersions: null,
        },
      ]
    else if (sql.includes('AS used FROM farm.library_blobs'))
      rows = [{ used: 0 }]
    else if (sql.includes('FROM farm.library_blobs')) rows = []
    else if (sql.startsWith('INSERT INTO farm.library_blobs'))
      writes.push('blob')
    else if (sql.startsWith('INSERT INTO farm.library_items')) {
      writes.push('item')
      rows = missing === 'item' ? [] : [item]
    } else if (sql.includes('max(version_number)'))
      rows = missing === 'number' ? [] : [{ n: 1 }]
    else if (sql.startsWith('INSERT INTO farm.library_versions')) {
      writes.push('version')
      pendingVersions++
    } else if (sql.includes('FROM farm.library_versions v JOIN'))
      rows = missing === 'version' ? [] : [version]
    else if (!sql.startsWith('UPDATE farm.account_sessions')) {
      query.reject(new Error(`Unexpected SQL: ${sql}`))
      return
    }
    query.resolve(rows)
  })
  return {
    store: new PostgresLibrary(createSql({ fetch_types: false }), () => 100),
    commands,
    writes,
    committedVersions: () => committedVersions,
    pendingVersions: () => pendingVersions,
  }
}

beforeEach(() => vi.clearAllMocks())

describe('addVersion transaction receipts', () => {
  it.each([
    ['item', ['blob', 'item']],
    ['number', ['blob', 'item']],
    ['version', ['blob', 'item', 'version']],
  ] as const)(
    'rolls back a missing %s receipt after writing',
    async (missing, writes) => {
      const db = poolFixture(missing)
      expect(await db.store.addVersion(input)).toEqual({
        ok: false,
        reason: 'storage-unavailable',
      })
      expect(db.writes).toEqual(writes)
      expect(db.commands[0]).toBe('begin')
      expect(db.commands.at(-1)).toBe('rollback')
      expect(db.commands).not.toContain('commit')
      expect(db.committedVersions()).toBe(0)
      expect(db.pendingVersions()).toBe(0)
      expect(boundary.release).toHaveBeenCalledExactlyOnceWith()
    },
  )

  it('commits a successful version and returns its receipt', async () => {
    const db = poolFixture()
    expect(await db.store.addVersion(input)).toEqual({
      ok: true,
      item,
      version,
      deduplicated: false,
      orphanedServerCopy: false,
    })
    expect(db.writes).toEqual(['blob', 'item', 'version'])
    expect(db.commands.at(-1)).toBe('commit')
    expect(db.commands).not.toContain('rollback')
    expect(db.committedVersions()).toBe(1)
    expect(db.pendingVersions()).toBe(0)
    expect(boundary.release).toHaveBeenCalledExactlyOnceWith()
  })

  it('refuses a mode mismatch before any library mutation', async () => {
    const db = poolFixture(null, 'connector')
    expect(await db.store.addVersion(input)).toEqual({
      ok: false,
      reason: 'mode-mismatch',
    })
    expect(db.writes).toEqual([])
    expect(db.commands.at(-1)).toBe('commit')
    expect(db.committedVersions()).toBe(0)
    expect(db.pendingVersions()).toBe(0)
  })

  it('rolls back when file confirmation throws after the blob insert', async () => {
    const db = poolFixture()
    const confirmFile = vi.fn().mockRejectedValue(new Error('file unavailable'))
    expect(await db.store.addVersion({ ...input, confirmFile })).toEqual({
      ok: false,
      reason: 'storage-unavailable',
    })
    expect(confirmFile).toHaveBeenCalledExactlyOnceWith()
    expect(db.writes).toEqual(['blob'])
    expect(db.commands.at(-1)).toBe('rollback')
    expect(db.commands).not.toContain('commit')
    expect(db.committedVersions()).toBe(0)
    expect(db.pendingVersions()).toBe(0)
  })
})
