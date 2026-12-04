import { createHash } from 'node:crypto'
import type { Sql } from 'postgres'
import { describe, expect, test } from 'vitest'
import type { BlobStore } from '../../apps/farm/server/utils/library/blob-store.ts'
import {
  isPurgeable,
  parseLibraryRetentionConfig,
  runLibraryRetention,
  type BlobFacts,
  type ConnectorLibraryPort,
} from '../../apps/farm/server/utils/library/retention.ts'

// Pure doubles: no database, no SQL execution, no filesystem and no Connector.
// The SQL double records the statements retention issues and answers from memory.

const NOW = 1_800_000_000_000
const DAY = 86_400_000
const FARM = '11111111-1111-4111-8111-111111111111'
const FARM2 = '22222222-2222-4222-8222-222222222222'
const AGENT = '33333333-3333-4333-8333-333333333333'
const AGENT2 = '44444444-4444-4444-8444-444444444444'
const AGENT3 = '55555555-5555-4555-8555-555555555555'
const config = { batchSize: 10 }
const sha = (text: string) => createHash('sha256').update(text).digest('hex')

const facts = (name: string, over: Partial<BlobFacts> = {}): BlobFacts => ({
  farmId: FARM,
  sha256: sha(name),
  sizeBytes: 7,
  location: 'server',
  agentId: null,
  createdAt: NOW - 90 * DAY,
  retentionDays: 30,
  refs: 1,
  live: false,
  newestDeletedAt: NOW - 31 * DAY,
  ...over,
})

type Statement = { text: string; values: unknown[] }

interface World {
  candidates?: BlobFacts[]
  /** What the recheck under the locks sees; defaults to the candidate. */
  fresh?: (candidate: BlobFacts) => BlobFacts | undefined
  /** The mark matches no row, as when another run already purged the blob. */
  markMisses?: boolean
  /** Server hashes another farm still has an unpurged row for. */
  referenced?: string[]
  connectorHosts?: string[]
  /** The transaction callback succeeds and the commit then fails. */
  commitFails?: boolean
}

function sqlDouble(world: World) {
  const statements: Statement[] = []
  const marked = new Set<BlobFacts>()
  const committed: BlobFacts[] = []
  const candidates = world.candidates ?? []
  const same = (c: BlobFacts, scope: unknown[]) =>
    c.farmId === scope[0] &&
    c.sha256 === scope[1] &&
    c.location === scope[2] &&
    c.agentId === scope[3]
  const query = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim()
    statements.push({ text, values })
    if (text.startsWith('SELECT b.farm_id') || text.startsWith('GROUP BY'))
      return { fragment: true }
    if (text.startsWith('SET LOCAL') || text.includes('pg_advisory_xact_lock'))
      return []
    if (text.startsWith('UPDATE farm.library_versions')) return []
    if (text.includes('HAVING')) return candidates
    if (text.includes('b.sha256=')) {
      const candidate = candidates.find((c) => same(c, values.slice(1, 5)))
      if (!candidate) return []
      const fresh = world.fresh ? world.fresh(candidate) : candidate
      return fresh ? [fresh] : []
    }
    if (text.startsWith('UPDATE farm.library_blobs SET purged_at')) {
      const candidate = candidates.find((c) => same(c, values.slice(1)))
      if (!candidate || world.markMisses) return []
      marked.add(candidate)
      return [{}]
    }
    if (text.startsWith('SELECT 1 FROM farm.library_blobs')) {
      const unpurged =
        world.referenced?.includes(values[0] as string) ||
        candidates.some(
          (c) =>
            c.location === 'server' &&
            c.sha256 === values[0] &&
            !marked.has(c) &&
            !committed.includes(c),
        )
      return unpurged ? [{}] : []
    }
    if (text.startsWith('SELECT DISTINCT agent_id'))
      return (world.connectorHosts ?? []).map((agentId) => ({ agentId }))
    if (text.startsWith('SELECT sha256 FROM farm.library_blobs')) return []
    throw new Error(`unexpected statement: ${text}`)
  }
  const sql = Object.assign(query, {
    begin: async (work: (tx: typeof query) => Promise<unknown>) => {
      try {
        const value = await work(query)
        if (world.commitFails && marked.size) throw new Error('commit failed')
        committed.push(...marked)
        return value
      } finally {
        // A throw rolls the mark back.
        marked.clear()
      }
    },
  }) as unknown as Sql
  return { sql, statements, committed }
}

function diskDouble(
  names: string[] = [],
  options: { failing?: string[] } = {},
) {
  const files = new Set(names.map(sha))
  const failing = new Set((options.failing ?? []).map(sha))
  const attempts: string[] = []
  const unused = async (): Promise<never> => {
    throw new Error('retention must not use this operation')
  }
  const blobs: BlobStore = {
    put: unused,
    has: unused,
    read: unused,
    sweepTemp: unused,
    list: async () =>
      [...files].map((sha256) => ({ sha256, size: 7, mtimeMs: 0 })),
    remove: async (sha256) => {
      attempts.push(sha256)
      if (failing.has(sha256)) throw new Error('EPERM')
      return files.delete(sha256)
    },
  }
  return { blobs, files, attempts }
}

function connectorDouble(over: Partial<ConnectorLibraryPort> = {}) {
  const purged: [string, string[]][] = []
  const port: ConnectorLibraryPort = {
    purge: async (agentId, hashes) => {
      purged.push([agentId, [...hashes]])
      return [...hashes]
    },
    sweep: async () => [],
    ...over,
  }
  return { port, purged }
}

const nothingPurged = { blobsPurged: 0, bytesFreed: 0 }

describe('versions an unresolved job uses', () => {
  test('are never purgeable, whatever else says the file can go', () => {
    for (const over of [
      {},
      { refs: 0, newestDeletedAt: null },
      { location: 'connector' as const, agentId: AGENT },
    ]) {
      expect(isPurgeable(facts('a', over), NOW)).toBe(true)
      expect(isPurgeable(facts('a', { ...over, inUse: true }), NOW)).toBe(false)
    }
  })

  test('are kept when the job appears between the scan and the locks', async () => {
    const db = sqlDouble({
      candidates: [
        facts('held'),
        facts('copy', { location: 'connector', agentId: AGENT }),
      ],
      fresh: (candidate) => ({ ...candidate, inUse: true }),
    })
    const disk = diskDouble()
    const connector = connectorDouble()

    const result = await runLibraryRetention(
      {
        sql: db.sql,
        blobs: disk.blobs,
        connectors: connector.port,
        clock: () => NOW,
      },
      config,
    )

    expect(result).toMatchObject({ ...nothingPurged, failed: 0 })
    expect(db.committed).toEqual([])
    expect(disk.attempts).toEqual([])
    expect(connector.purged).toEqual([])
    expect(
      db.statements.some((s) =>
        s.text.startsWith('UPDATE farm.library_blobs SET purged_at'),
      ),
    ).toBe(false)
  })

  test('are excluded by the trim and by the candidate scan', async () => {
    const db = sqlDouble({})
    await runLibraryRetention({ sql: db.sql, clock: () => NOW }, config)

    const trim = db.statements.find((s) =>
      s.text.startsWith('UPDATE farm.library_versions'),
    )
    expect(trim?.text).toContain(
      'NOT farm.library_version_in_use(old.id, old.farm_id, old.sha256)',
    )
    const scan = db.statements.find((s) => s.text.includes('HAVING'))
    expect(scan?.text).toContain(
      'NOT farm.library_sha256_in_use(b.farm_id, b.sha256)',
    )
  })
})

describe('a removal that did not happen is not reported as a purge', () => {
  test('server disk failure rolls the mark back and later blobs still go', async () => {
    const db = sqlDouble({ candidates: [facts('stuck'), facts('fine')] })
    const disk = diskDouble(['stuck', 'fine'], { failing: ['stuck'] })

    const result = await runLibraryRetention(
      { sql: db.sql, blobs: disk.blobs, clock: () => NOW },
      config,
    )

    expect(result).toMatchObject({ blobsPurged: 1, bytesFreed: 7, failed: 1 })
    expect(db.committed.map((c) => c.sha256)).toEqual([sha('fine')])
    expect(disk.files.has(sha('stuck'))).toBe(true)
  })

  test.each([
    ['confirms only another file', async () => [sha('something-else')]],
    [
      'is unreachable',
      async (): Promise<string[]> => {
        throw new Error('offline')
      },
    ],
  ])('a Connector that %s leaves the blob unpurged', async (_, purge) => {
    const db = sqlDouble({
      candidates: [facts('c', { location: 'connector', agentId: AGENT })],
      referenced: [sha('c')],
    })
    const disk = diskDouble(['c'])
    const result = await runLibraryRetention(
      {
        sql: db.sql,
        blobs: disk.blobs,
        connectors: connectorDouble({ purge }).port,
        clock: () => NOW,
      },
      config,
    )

    expect(result).toMatchObject({ ...nothingPurged, failed: 1 })
    expect(db.committed).toEqual([])
    // No fallback to the server copy of the same bytes.
    expect(disk.attempts).toEqual([])
  })

  test('a failed commit is a failure, not a purge', async () => {
    const db = sqlDouble({ candidates: [facts('a')], commitFails: true })
    const result = await runLibraryRetention(
      { sql: db.sql, blobs: diskDouble().blobs, clock: () => NOW },
      config,
    )
    expect(result).toMatchObject({ ...nothingPurged, failed: 1 })
    expect(db.committed).toEqual([])
  })
})

describe('farm and blob scope', () => {
  test('locks, rechecks and marks only the candidate copy', async () => {
    const copy = facts('shared', {
      farmId: FARM2,
      location: 'connector',
      agentId: AGENT2,
    })
    const db = sqlDouble({ candidates: [copy] })
    const connector = connectorDouble()

    await runLibraryRetention(
      { sql: db.sql, connectors: connector.port, clock: () => NOW },
      config,
    )

    const scope = [FARM2, copy.sha256, 'connector', AGENT2]
    const locks = db.statements.filter((s) =>
      s.text.includes('pg_advisory_xact_lock'),
    )
    expect(locks.map((s) => s.values[0])).toEqual([
      `library:${FARM2}`,
      `library-blob:${copy.sha256}`,
    ])
    expect(
      db.statements
        .find((s) => s.text.includes('b.sha256='))
        ?.values.slice(1, 5),
    ).toEqual(scope)
    expect(
      db.statements
        .find((s) => s.text.startsWith('UPDATE farm.library_blobs'))
        ?.values.slice(1),
    ).toEqual(scope)
    expect(connector.purged).toEqual([[AGENT2, [copy.sha256]]])
  })

  test('a file another farm still references stays on the server disk', async () => {
    const db = sqlDouble({
      candidates: [facts('shared')],
      referenced: [sha('shared')],
    })
    const disk = diskDouble(['shared'])
    await runLibraryRetention(
      { sql: db.sql, blobs: disk.blobs, clock: () => NOW },
      config,
    )
    expect(db.committed).toHaveLength(1)
    expect(disk.attempts).toEqual([])
  })

  test.each([
    ['the recheck finds no row', { fresh: () => undefined }],
    ['the mark matches no row', { markMisses: true }],
  ])('nothing is removed when %s', async (_, world) => {
    const db = sqlDouble({
      ...world,
      candidates: [facts('a')],
      referenced: [sha('a')],
    })
    const disk = diskDouble(['a'])
    const result = await runLibraryRetention(
      { sql: db.sql, blobs: disk.blobs, clock: () => NOW },
      config,
    )
    expect(result).toMatchObject({ ...nothingPurged, failed: 0 })
    expect(disk.attempts).toEqual([])
  })

  test('a missing transport defers; the other one is not used instead', async () => {
    const db = sqlDouble({ candidates: [facts('server-only')] })
    const connector = connectorDouble()
    const result = await runLibraryRetention(
      { sql: db.sql, connectors: connector.port, clock: () => NOW },
      config,
    )
    expect(result).toMatchObject({ ...nothingPurged, deferred: 1, failed: 0 })
    expect(connector.purged).toEqual([])
    expect(db.committed).toEqual([])
  })
})

describe('orphan sweeps', () => {
  test('one server file that cannot be removed does not stop the others', async () => {
    const db = sqlDouble({ referenced: [sha('kept')] })
    const disk = diskDouble(['first', 'stuck', 'kept', 'last'], {
      failing: ['stuck'],
    })

    const result = await runLibraryRetention(
      { sql: db.sql, blobs: disk.blobs, clock: () => NOW },
      config,
    )

    expect(disk.attempts).toEqual([sha('first'), sha('stuck'), sha('last')])
    expect([...disk.files]).toEqual([sha('stuck'), sha('kept')])
    expect(result).toMatchObject({ serverFilesSwept: 2, failed: 1 })
  })

  test('files swept before and after an unreachable Connector are counted', async () => {
    const db = sqlDouble({ connectorHosts: [AGENT, AGENT2, AGENT3] })
    const connector = connectorDouble({
      sweep: async (agentId) => {
        if (agentId === AGENT2) throw new Error('offline')
        return [sha(agentId)]
      },
    })

    const result = await runLibraryRetention(
      { sql: db.sql, connectors: connector.port, clock: () => NOW },
      config,
    )

    expect(result).toMatchObject({ connectorFilesSwept: 2, failed: 1 })
  })
})

describe('retention config', () => {
  test('an unparseable database URL is refused without echoing it', () => {
    const databaseUrl = 'postgres://retention:not-a-real-secret@[broken/farm'
    let thrown: unknown
    try {
      parseLibraryRetentionConfig({ enabled: true, databaseUrl })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).message).toBe(
      'Invalid library retention database URL',
    )
    // Node's URL error carries the whole input, password included.
    expect(
      JSON.stringify(thrown, Object.getOwnPropertyNames(thrown)),
    ).not.toContain('not-a-real-secret')
  })
})
