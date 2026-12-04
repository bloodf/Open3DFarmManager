// SPDX-License-Identifier: AGPL-3.0-or-later
// Resin ledger runtime role probe against migration 0092, using a recording SQL
// double and in-process dependency doubles. No database, HTTP server, browser or
// native service is contacted: the probe's shape and its refusal handling are
// asserted here, while evaluation against a real PostgreSQL role stays deferred.
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { listResinLedger } from '../../apps/farm/server/utils/resin-ledger/service.ts'

const ROLE = 'farm_resin_ledger'
const DATABASE_URL = 'postgres://farm_resin_ledger:secret@127.0.0.1:5432/farm'
const FARM_ID = '11111111-1111-4111-8111-111111111111'
const QUERY = { farmId: FARM_ID, printerKey: 'p1' }
const ALLOWED_TABLES = [
  'resin_ledger_entries',
  'session_accounts',
  'account_sessions',
  'memberships',
]
const RECORDS = [
  {
    id: 'entry-2',
    recordedAt: 300,
    entry: {
      kind: 'volume',
      target: 'vat',
      name: 'Cuba A',
      volumeMl: 250,
      source: 'manual',
    },
  },
  {
    id: 'entry-1',
    recordedAt: 200,
    entry: { kind: 'vat', name: 'Cuba A', source: 'manual' },
  },
]

const migration = readFileSync(
  new URL(
    '../../infra/db/migrations/0092_resin_ledger.up.sql',
    import.meta.url,
  ),
  'utf8',
)

const state = vi.hoisted(() => {
  class ResinLedgerError extends Error {
    readonly status: number
    constructor(status: number) {
      super('Resin ledger request rejected')
      this.status = status
    }
  }
  return {
    ResinLedgerError,
    config: {} as Record<string, unknown>,
    queries: [] as { text: string; values: unknown[] }[],
    connections: [] as { url: string; options: Record<string, unknown> }[],
    ends: 0,
    probeRows: [{ allowed: true }] as unknown[],
    probeError: null as Error | null,
    constructed: 0,
    runs: [] as { authority: unknown; request: unknown }[],
    runResult: undefined as unknown,
    runError: null as unknown,
  }
})

// Every boundary the service imports is a double, registered before the module
// under test is loaded, so no pool, session or server is ever started.
vi.mock('postgres', () => ({
  default: (url: string, options: Record<string, unknown>) => {
    state.connections.push({ url, options })
    const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      state.queries.push({ text: strings.join(' ? '), values })
      return state.probeError
        ? Promise.reject(state.probeError)
        : Promise.resolve(state.probeRows)
    }) as unknown as { end: (options?: unknown) => Promise<void> }
    sql.end = async () => {
      state.ends += 1
    }
    return sql
  },
}))
vi.mock('nuxt/server', () => ({
  createError: (input: { status: number; message: string }) =>
    Object.assign(new Error(input.message), { status: input.status }),
  useRuntimeConfig: () => state.config,
}))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: () => ({ idleTimeoutMs: 600_000 }),
}))
vi.mock('../../apps/farm/server/services/authenticated-session.ts', () => ({
  authResponse: () => {},
  mutation: () => {},
  sealedSessionRecordId: async () => 'session-record',
}))
vi.mock('../../apps/farm/server/storage/resin-ledger-postgres.ts', () => ({
  ResinLedgerError: state.ResinLedgerError,
  PostgresResinLedger: class {
    constructor() {
      state.constructed += 1
    }
    async run(authority: unknown, request: unknown) {
      state.runs.push({ authority, request })
      if (state.runError) throw state.runError
      return state.runResult
    }
  },
}))

type ServiceEvent = Parameters<typeof listResinLedger>[0]

const listEvent = (): ServiceEvent =>
  ({
    req: new Request('https://farm.test/api/resin-ledger', { method: 'GET' }),
    res: { headers: new Headers() },
  }) as unknown as ServiceEvent

const recordEvent = (body: unknown): ServiceEvent =>
  ({
    req: new Request('https://farm.test/api/resin-ledger', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    res: { headers: new Headers() },
  }) as unknown as ServiceEvent

const reset = () => {
  state.config = { resinLedger: { enabled: true, databaseUrl: DATABASE_URL } }
  state.queries.length = 0
  state.connections.length = 0
  state.ends = 0
  state.probeRows = [{ allowed: true }]
  state.probeError = null
  state.constructed = 0
  state.runs.length = 0
  state.runResult = RECORDS
  state.runError = null
}
beforeEach(reset)

/** The service caches its verified runtime, so each case loads a fresh module. */
const load = async () => {
  vi.resetModules()
  return await import('../../apps/farm/server/utils/resin-ledger/service.ts')
}

/** The single privilege query the runtime issues before opening the ledger. */
async function probe(): Promise<{ text: string; values: unknown[] }> {
  const { listResinLedger: list } = await load()
  await list(listEvent(), QUERY)
  expect(state.queries).toHaveLength(1)
  return {
    text: state.queries[0]!.text.replace(/\s+/g, ' '),
    values: state.queries[0]!.values,
  }
}

const tablePrivilege = (privilege: string) =>
  `has_table_privilege(current_user,c.oid,'${privilege}')`
const columnPrivilege = (privilege: string) =>
  `has_any_column_privilege(current_user,c.oid,'${privilege}')`
const EXEMPTION = "AND NOT (n.nspname='farm' AND c.relname=ANY("

/**
 * Splits the probe into the denials that apply to every table and the group
 * that the four ledger tables are exempted from.
 */
function regions(text: string) {
  const gate = text.indexOf(tablePrivilege('INSERT'))
  const exemption = text.indexOf(EXEMPTION)
  expect(gate).toBeGreaterThan(-1)
  expect(exemption).toBeGreaterThan(gate)
  return {
    unconditional: text.slice(0, gate),
    gated: text.slice(gate, exemption),
    exemption: text.slice(exemption),
  }
}

/** Grants to the runtime role in migration 0092, split by granularity. */
function migrationGrants() {
  const table = new Map<string, Set<string>>()
  const column = new Map<string, Set<string>>()
  const add = (map: Map<string, Set<string>>, key: string, value: string) =>
    map.set(key, (map.get(key) ?? new Set()).add(value))
  const grants = [
    ...migration.matchAll(/^GRANT (.+?) ON (?!SCHEMA)(.+?) TO (\w+);$/gm),
  ]
  expect(grants.length).toBeGreaterThan(0)
  for (const [, privileges, targets, grantee] of grants) {
    expect(grantee).toBe(ROLE)
    const names = targets!
      .split(',')
      .map((target) => target.trim().replace(/^farm\./, ''))
    const columnGrant = /^(\w+) \(([^)]+)\)$/.exec(privileges!.trim())
    if (columnGrant) {
      expect(names).toHaveLength(1)
      for (const name of columnGrant[2]!.split(','))
        add(column, `${columnGrant[1]}:${names[0]}`, name.trim())
    } else {
      for (const privilege of privileges!.split(','))
        for (const name of names) add(table, privilege.trim(), name)
    }
  }
  return { table, column }
}

describe('resin ledger role probe query shape', () => {
  test('rejects single-column INSERT and REFERENCES grants that table checks cannot see', async () => {
    const { text } = await probe()
    // has_table_privilege ignores column-level grants, so only these predicates
    // see a privilege granted on a single column.
    expect(text).toContain(columnPrivilege('INSERT'))
    expect(text).toContain(columnPrivilege('REFERENCES'))
    const { unconditional, gated, exemption } = regions(text)
    // REFERENCES is refused on every table, so its column form must stay
    // outside the ledger-table exemption.
    expect(unconditional).toContain(tablePrivilege('REFERENCES'))
    expect(unconditional).toContain(columnPrivilege('REFERENCES'))
    expect(unconditional).not.toContain("n.nspname='farm'")
    // INSERT is refused only outside the four ledger tables, so its column form
    // belongs to the exempted group, beside the granted column UPDATE.
    expect(gated).toContain(tablePrivilege('INSERT'))
    expect(gated).toContain(columnPrivilege('INSERT'))
    expect(gated).toContain(columnPrivilege('UPDATE'))
    expect(exemption).toContain('::text[])')
  })

  test('keeps the table-level denials, role membership and pool hardening', async () => {
    const { text, values } = await probe()
    expect(text).toContain(`pg_has_role(current_user,'${ROLE}','USAGE')`)
    expect(text).toContain('rolname=current_user AND rolcanlogin')
    expect(text).toContain(
      'r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls',
    )
    expect(text).toContain(`r.rolname NOT IN (current_user,'${ROLE}')`)
    expect(text).toContain("pg_has_role(current_user,c.relowner,'MEMBER')")
    expect(text).toContain(
      "left(n.nspname,3)<>'pg_' AND n.nspname<>'information_schema'",
    )
    expect(text).toContain("c.relkind IN ('r','p','v','m','f')")
    const { unconditional, gated } = regions(text)
    for (const privilege of [
      'TRUNCATE',
      'REFERENCES',
      'TRIGGER',
      'UPDATE',
      'DELETE',
    ])
      expect(unconditional).toContain(tablePrivilege(privilege))
    expect(gated).toContain(tablePrivilege('INSERT'))
    expect(values).toEqual([ALLOWED_TABLES])
    expect(state.connections).toHaveLength(1)
    expect(state.connections[0]!.url).toBe(DATABASE_URL)
    expect(state.connections[0]!.options).toEqual({
      max: 3,
      connect_timeout: 3,
      idle_timeout: 20,
      connection: {
        search_path: 'pg_catalog',
        statement_timeout: 2000,
        lock_timeout: 1000,
      },
    })
  })

  test('migration 0092 holds no column INSERT or REFERENCES, so the stricter probe still accepts it', () => {
    const { table, column } = migrationGrants()
    expect(
      [...column.keys()].filter(
        (key) => key.startsWith('INSERT:') || key.startsWith('REFERENCES:'),
      ),
    ).toEqual([])
    expect([...(table.get('INSERT') ?? [])]).toEqual(['resin_ledger_entries'])
    for (const privilege of [
      'UPDATE',
      'DELETE',
      'TRUNCATE',
      'REFERENCES',
      'TRIGGER',
    ])
      expect(table.has(privilege)).toBe(false)
    // The only column-level writes are the session touch columns of 0092.
    expect(
      [...column.keys()].filter((key) => key.startsWith('UPDATE:')).sort(),
    ).toEqual([
      'UPDATE:account_sessions',
      'UPDATE:memberships',
      'UPDATE:session_accounts',
    ])
  })

  test('the probe exempts exactly the tables migration 0092 lets the role write', async () => {
    const { values } = await probe()
    const { table, column } = migrationGrants()
    const writable = new Set([
      ...(table.get('INSERT') ?? []),
      ...[...column.keys()]
        .filter((key) => key.startsWith('UPDATE:'))
        .map((key) => key.slice('UPDATE:'.length)),
    ])
    expect([...writable].sort()).toEqual([...ALLOWED_TABLES].sort())
    // Same set as the migration's writable tables; the bound order is the
    // service's own declaration order, asserted above.
    expect([...(values[0] as string[])].sort()).toEqual([...writable].sort())
  })
})

describe('resin ledger role probe refusal handling', () => {
  test('only an explicit true verdict opens the ledger', async () => {
    for (const rows of [
      [{ allowed: false }],
      [],
      [{ allowed: 'true' }],
      [{ allowed: null }],
      [{ allowed: 1 }],
      [{}],
    ]) {
      reset()
      state.probeRows = rows
      const { listResinLedger: list } = await load()
      await expect(list(listEvent(), QUERY)).rejects.toMatchObject({
        status: 503,
        message: 'Recurso indisponível.',
      })
      expect(state.queries).toHaveLength(1)
      expect(state.constructed).toBe(0)
      expect(state.runs).toEqual([])
      expect(state.ends).toBe(1)
    }
  })

  test('a refused role is not cached, so the next request probes again', async () => {
    state.probeRows = [{ allowed: false }]
    const { listResinLedger: list } = await load()
    await expect(list(listEvent(), QUERY)).rejects.toMatchObject({
      status: 503,
    })
    await expect(list(listEvent(), QUERY)).rejects.toMatchObject({
      status: 503,
    })
    expect(state.queries).toHaveLength(2)
    expect(state.ends).toBe(2)
    expect(state.constructed).toBe(0)
  })

  test('a failing probe ends the pool and never reaches the ledger', async () => {
    state.probeError = new Error('permission denied for schema farm')
    const { listResinLedger: list } = await load()
    await expect(list(listEvent(), QUERY)).rejects.toMatchObject({
      status: 503,
      message: 'Recurso indisponível.',
    })
    expect(state.queries).toHaveLength(1)
    expect(state.ends).toBe(1)
    expect(state.runs).toEqual([])
  })

  test('a refused role never reaches a write', async () => {
    state.probeRows = [{ allowed: false }]
    const { recordResinLedger: record } = await load()
    await expect(
      record(
        recordEvent({
          ...QUERY,
          entry: { kind: 'vat', name: 'Cuba A', source: 'manual' },
        }),
      ),
    ).rejects.toMatchObject({ status: 503 })
    expect(state.runs).toEqual([])
    expect(state.constructed).toBe(0)
  })

  test('an unusable database URL never opens a connection', async () => {
    for (const databaseUrl of [
      'mysql://farm_resin_ledger:secret@127.0.0.1:5432/farm',
      'postgres://farm_resin_ledger@127.0.0.1:5432/farm',
      `postgres://farm_resin_ledger:secret@127.0.0.1:5432/${'a'.repeat(2100)}`,
    ]) {
      reset()
      state.config = { resinLedger: { enabled: true, databaseUrl } }
      const { listResinLedger: list } = await load()
      await expect(list(listEvent(), QUERY)).rejects.toMatchObject({
        status: 503,
        message: 'Recurso indisponível.',
      })
      expect(state.connections).toEqual([])
      expect(state.queries).toEqual([])
    }
  })

  test('a disabled ledger answers 404 without connecting', async () => {
    for (const resinLedger of [
      { enabled: false, databaseUrl: DATABASE_URL },
      { enabled: true, databaseUrl: '' },
    ]) {
      reset()
      state.config = { resinLedger }
      const { listResinLedger: list } = await load()
      await expect(list(listEvent(), QUERY)).rejects.toMatchObject({
        status: 404,
        message: 'Recurso indisponível.',
      })
      expect(state.connections).toEqual([])
    }
  })
})

describe('resin ledger role probe acceptance', () => {
  test('an explicit true verdict probes once and serves the list', async () => {
    const { listResinLedger: list } = await load()
    const result = await list(listEvent(), QUERY)
    expect(state.queries).toHaveLength(1)
    expect(state.constructed).toBe(1)
    expect(state.ends).toBe(0)
    expect(result.entries).toEqual(RECORDS)
    expect(result.summary.vat).toEqual({
      name: 'Cuba A',
      source: 'manual',
      recordedAt: 200,
    })
    expect(result.summary.vatVolumeMl).toEqual({
      value: 250,
      source: 'manual',
      recordedAt: 300,
    })
    expect(state.runs).toEqual([
      {
        authority: {
          farmId: FARM_ID,
          sessionRecordId: 'session-record',
          policy: { idleTimeoutMs: 600_000 },
        },
        request: { op: 'list', printerKey: 'p1' },
      },
    ])
    // The verified runtime is reused, so a second read does not probe again.
    await list(listEvent(), QUERY)
    expect(state.queries).toHaveLength(1)
    expect(state.runs).toHaveLength(2)
  })

  test('a record body reaches the ledger unchanged', async () => {
    state.runResult = { id: 'entry-3' }
    const { recordResinLedger: record } = await load()
    const entry = {
      kind: 'bottle',
      name: 'B1',
      volumeMl: null,
      source: 'manual',
    }
    await expect(record(recordEvent({ ...QUERY, entry }))).resolves.toEqual({
      id: 'entry-3',
    })
    expect(state.queries).toHaveLength(1)
    expect(state.runs).toEqual([
      {
        authority: {
          farmId: FARM_ID,
          sessionRecordId: 'session-record',
          policy: { idleTimeoutMs: 600_000 },
        },
        request: { op: 'record', printerKey: 'p1', entry },
      },
    ])
  })

  test('a ledger rejection keeps its status and leaks no detail', async () => {
    state.runResult = { id: 'entry-3' }
    state.runError = new state.ResinLedgerError(403)
    const { recordResinLedger: record } = await load()
    await expect(
      record(
        recordEvent({
          ...QUERY,
          entry: { kind: 'vat', name: 'Cuba A', source: 'manual' },
        }),
      ),
    ).rejects.toMatchObject({
      status: 403,
      message: 'Solicitação indisponível.',
    })
  })

  test('a list that is not an array of records is refused', async () => {
    state.runResult = { id: 'entry-3' }
    const { listResinLedger: list } = await load()
    await expect(list(listEvent(), QUERY)).rejects.toMatchObject({
      status: 503,
      message: 'Solicitação indisponível.',
    })
  })
})
