import type { Sql } from 'postgres'
import { describe, expect, test } from 'vitest'
import { validateSpoolLibraryRole } from '../../apps/farm/server/utils/spool-library/role-policy.ts'

// A recording double: it captures the statement the validator sends and answers
// with fixed rows. Nothing is executed, so these tests pin the shape of the
// privilege query; PostgreSQL behaviour stays with the integration suites.
function recorder(rows: unknown[]) {
  const calls: { text: string; values: unknown[] }[] = []
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.reduce(
      (out, part, index) =>
        out + part + (index < values.length ? `$${index + 1}` : ''),
      '',
    )
    calls.push({ text: text.replace(/\s+/g, ' ').trim(), values })
    return Promise.resolve(rows)
  }) as unknown as Sql
  return { sql, calls }
}

async function statement() {
  const { sql, calls } = recorder([{ allowed: true }])
  await validateSpoolLibraryRole(sql)
  expect(calls).toHaveLength(1)
  return calls[0]!
}

/** The table array bound to the allow-list that follows `privilege`. */
async function allowList(privilege: 'INSERT' | 'DELETE' | 'UPDATE') {
  const { text, values } = await statement()
  const check =
    privilege === 'DELETE' ? 'has_table_privilege' : 'has_any_column_privilege'
  const match = new RegExp(
    `\\(${check}\\(current_user,c\\.oid,'${privilege}'\\) ` +
      `AND NOT \\(n\\.nspname='farm' AND c\\.relname = ANY\\(\\$(\\d+)::text\\[\\]\\)\\)\\)`,
  ).exec(text)
  expect(match, `${privilege} allow-list in the query`).not.toBeNull()
  return [...(values[Number(match![1]) - 1] as string[])].sort()
}

const LIBRARY_TABLES = [
  'spool_vendors',
  'spool_filaments',
  'spools',
  'spool_library_counters',
  'spool_library_credentials',
]
const FEATURE_TABLES = [
  'spool_library_settings',
  'spool_library_fields',
  'spool_locations',
  'spool_drying_logs',
  'spool_humidity_readings',
  'spool_farm_settings',
  'spool_slot_assignments',
  'spool_usage_records',
]
const MOVE_TABLES = ['spool_identities', 'spool_moves']

describe('spool library role: answer handling fails closed', () => {
  test('accepts only a literal true', async () => {
    const { sql } = recorder([{ allowed: true }])
    await expect(validateSpoolLibraryRole(sql)).resolves.toBeUndefined()
  })

  test.each([
    ['no rows', []],
    ['a row without the column', [{}]],
    ['false', [{ allowed: false }]],
    ['null', [{ allowed: null }]],
    ['the string "true"', [{ allowed: 'true' }]],
    ['the text boolean "t"', [{ allowed: 't' }]],
    ['the number 1', [{ allowed: 1 }]],
    ['an undefined row', [undefined]],
    ['true only in a later row', [{ allowed: false }, { allowed: true }]],
  ])('refuses %s', async (_label, rows) => {
    const { sql } = recorder(rows)
    await expect(validateSpoolLibraryRole(sql)).rejects.toThrow(
      'Invalid spool library database role',
    )
  })

  test('a failed query is never treated as approval', async () => {
    const sql = (() =>
      Promise.reject(new Error('connection lost'))) as unknown as Sql
    await expect(validateSpoolLibraryRole(sql)).rejects.toThrow(
      'connection lost',
    )
  })
})

describe('spool library role: query shape', () => {
  test('is one read-only statement that changes no role or privilege', async () => {
    const { text } = await statement()
    expect(text.startsWith('SELECT ')).toBe(true)
    expect(text).not.toContain(';')
    expect(text).not.toMatch(
      /\b(GRANT|REVOKE|ALTER|CREATE|DROP|SET|RESET)\s+[A-Za-z_]/,
    )
  })

  test('is scoped to the login role and the two allowed memberships', async () => {
    const { text, values } = await statement()
    expect(text).toContain(
      "pg_has_role(current_user,'farm_spool_library','USAGE')",
    )
    expect(text).toContain(
      'EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolcanlogin)',
    )
    for (const attribute of [
      'rolsuper',
      'rolcreatedb',
      'rolcreaterole',
      'rolreplication',
      'rolbypassrls',
    ])
      expect(text).toContain(`r.${attribute}`)
    expect(text).toMatch(
      /r\.rolname NOT IN \(current_user,'farm_spool_library',\$\d+\)/,
    )
    expect(text).toMatch(
      /r\.rolname IN \('farm_spool_library',\$\d+\) AND r\.rolcanlogin/,
    )
    expect(values.filter((value) => typeof value === 'string')).toEqual([
      'farm_spool_features',
      'farm_spool_features',
    ])
  })

  test('scans every non-system relation kind and refuses ownership', async () => {
    const { text } = await statement()
    expect(text).toContain(
      "left(n.nspname,3)<>'pg_' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','v','m','f')",
    )
    expect(text).toContain("pg_has_role(current_user,c.relowner,'MEMBER')")
  })

  test.each([
    "has_table_privilege(current_user,'farm.spools','SELECT')",
    "has_table_privilege(current_user,'farm.spools','INSERT')",
    "has_table_privilege(current_user,'farm.spools','DELETE')",
    "has_any_column_privilege(current_user,'farm.spools','UPDATE')",
    "has_table_privilege(current_user,'farm.spool_library_credentials','SELECT')",
    "has_table_privilege(current_user,'farm.spool_library_credentials','INSERT')",
    "has_table_privilege(current_user,'farm.memberships','SELECT')",
  ])('requires %s', async (privilege) => {
    const { text } = await statement()
    expect(text).toContain(`AND ${privilege}`)
    expect(text).not.toContain(`NOT ${privilege}`)
  })

  test.each([
    "has_table_privilege(current_user,'farm.spool_library_credentials','DELETE')",
    "has_column_privilege(current_user,'farm.spool_library_credentials','secret_sha256','UPDATE')",
    "has_column_privilege(current_user,'farm.spools','farm_id','UPDATE')",
  ])('forbids %s', async (privilege) => {
    const { text } = await statement()
    expect(text).toContain(`AND NOT ${privilege}`)
  })

  test.each(['TRUNCATE', 'TRIGGER', 'UPDATE'])(
    'refuses table-level %s on any relation',
    async (privilege) => {
      const { text } = await statement()
      expect(text).toContain(
        `OR has_table_privilege(current_user,c.oid,'${privilege}')`,
      )
    },
  )

  test('refuses REFERENCES granted on a table or on a single column', async () => {
    const { text } = await statement()
    expect(text).toContain(
      "OR has_any_column_privilege(current_user,c.oid,'REFERENCES')",
    )
  })

  test('limits INSERT, including column grants, to the spool tables', async () => {
    expect(await allowList('INSERT')).toEqual(
      [...LIBRARY_TABLES, ...FEATURE_TABLES, ...MOVE_TABLES].sort(),
    )
  })

  test('limits column UPDATE to the spool tables and session touch columns', async () => {
    expect(await allowList('UPDATE')).toEqual(
      [
        ...LIBRARY_TABLES,
        ...FEATURE_TABLES,
        'session_accounts',
        'account_sessions',
        'memberships',
      ].sort(),
    )
  })

  // Migrations 0085 and 0089 grant DELETE on these tables and on no others:
  // counters, credentials, farm settings, slot bindings, usage records and the
  // move identity map and journal are SELECT and INSERT only.
  test('limits DELETE to the tables the migrations grant it on', async () => {
    expect(await allowList('DELETE')).toEqual(
      [
        'spool_vendors',
        'spool_filaments',
        'spools',
        'spool_library_settings',
        'spool_library_fields',
        'spool_locations',
        'spool_drying_logs',
        'spool_humidity_readings',
      ].sort(),
    )
  })
})
