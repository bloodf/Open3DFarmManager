import type { Sql } from 'postgres'
import { describe, expect, it } from 'vitest'
import { validateSpoolImportRole } from '../../apps/farm/server/utils/spool-library-import/role-policy.ts'

// Grants from migration 0086, kept here so a policy change that widens the
// allowed set is a deliberate test edit rather than a silent drift.
const MIGRATION_0086_INSERT_TABLES = [
  'spool_vendors',
  'spool_filaments',
  'spools',
  'spool_library_counters',
  'spool_import_runs',
  'spool_import_identities',
  'spool_library_fields',
  'spool_library_settings',
]
const MIGRATION_0086_UPDATE_TABLES = [
  ...MIGRATION_0086_INSERT_TABLES,
  'session_accounts',
  'account_sessions',
  'memberships',
]

interface RecordedQuery {
  text: string
  values: unknown[]
}

function recordingSql(rows: unknown[]): { sql: Sql; queries: RecordedQuery[] } {
  const queries: RecordedQuery[] = []
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    queries.push({ text: strings.join('$?'), values })
    return Promise.resolve(rows)
  }) as unknown as Sql
  return { sql, queries }
}

async function recordedPolicy(): Promise<RecordedQuery> {
  const { sql, queries } = recordingSql([{ allowed: true }])
  await validateSpoolImportRole(sql)
  expect(queries).toHaveLength(1)
  return queries[0]!
}

function compact(text: string): string {
  return text.replace(/\s+/g, ' ')
}

describe('spool import role policy contract boundaries', () => {
  it('accepts only an explicit allowed=true row', async () => {
    await expect(
      validateSpoolImportRole(recordingSql([{ allowed: true }]).sql),
    ).resolves.toBeUndefined()
    for (const rows of [
      [],
      [{ allowed: false }],
      [{ allowed: null }],
      [{ allowed: 'true' }],
      [{}],
    ]) {
      await expect(
        validateSpoolImportRole(recordingSql(rows).sql),
      ).rejects.toThrow('Invalid spool import database role')
    }
  })

  it('binds exactly the migration 0086 INSERT and UPDATE table sets', async () => {
    const query = await recordedPolicy()
    expect(query.values).toEqual([
      MIGRATION_0086_INSERT_TABLES,
      MIGRATION_0086_UPDATE_TABLES,
    ])
    for (const table of ['session_accounts', 'account_sessions', 'memberships'])
      expect(MIGRATION_0086_INSERT_TABLES).not.toContain(table)
  })

  it('refuses a column-only INSERT grant outside the library tables', async () => {
    // has_table_privilege(...,'INSERT') is false for GRANT INSERT (col) ON t,
    // so the policy must ask the column-aware function too.
    const text = compact((await recordedPolicy()).text)
    expect(text).toMatch(
      /OR \(has_any_column_privilege\(current_user,c\.oid,'INSERT'\) AND NOT \(n\.nspname='farm' AND c\.relname = ANY\(\$\?::text\[\]\)\)\)/,
    )
    expect(text).not.toMatch(
      /has_table_privilege\(current_user,c\.oid,'INSERT'\)/,
    )
  })

  it('refuses a column-only REFERENCES grant on any relation', async () => {
    const text = compact((await recordedPolicy()).text)
    expect(text).toContain(
      "OR has_any_column_privilege(current_user,c.oid,'REFERENCES')",
    )
    expect(text).not.toContain(
      "has_table_privilege(current_user,c.oid,'REFERENCES')",
    )
  })

  it('keeps the remaining least-privilege refusals and required grants', async () => {
    const text = compact((await recordedPolicy()).text)
    for (const fragment of [
      "pg_has_role(current_user,'farm_spool_import','USAGE')",
      'r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls',
      "r.rolname NOT IN (current_user,'farm_spool_import')",
      "pg_has_role(current_user,c.relowner,'MEMBER')",
      "OR has_table_privilege(current_user,c.oid,'DELETE')",
      "OR has_table_privilege(current_user,c.oid,'TRUNCATE')",
      "OR has_table_privilege(current_user,c.oid,'TRIGGER')",
      "OR has_table_privilege(current_user,c.oid,'UPDATE')",
      "OR (has_any_column_privilege(current_user,c.oid,'UPDATE') AND NOT (n.nspname='farm' AND c.relname = ANY($?::text[])))",
      "c.relkind IN ('r','p','v','m','f')",
      "AND has_table_privilege(current_user,'farm.spools','INSERT')",
      "AND has_table_privilege(current_user,'farm.spool_import_identities','INSERT')",
      "AND NOT has_column_privilege(current_user,'farm.spools','farm_id','UPDATE')",
      "AND NOT has_column_privilege(current_user,'farm.spool_import_identities','farm_id','UPDATE')",
      "AND has_table_privilege(current_user,'farm.memberships','SELECT')",
    ])
      expect(text).toContain(fragment)
  })
})
