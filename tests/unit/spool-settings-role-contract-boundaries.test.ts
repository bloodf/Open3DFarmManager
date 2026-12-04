// SPDX-License-Identifier: AGPL-3.0-or-later
// Spoolman settings role policy against migration 0052, using a recording SQL
// double and a static migration comparison. No database is contacted.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Sql } from 'postgres'
import { describe, expect, test } from 'vitest'
import { validateSpoolmanSettingsRole } from '../../apps/farm/server/utils/spoolman-settings/role-policy.ts'

const ROLE = 'farm_spoolman_settings'
const SETTINGS = 'spoolman_connector_settings'
const migration = readFileSync(
  resolve(
    __dirname,
    '../../infra/db/migrations/0052_spoolman_farm_settings.up.sql',
  ),
  'utf8',
)

function recordingSql(rows: unknown[]) {
  const queries: { text: string; values: unknown[] }[] = []
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    queries.push({ text: strings.join('$'), values })
    return Promise.resolve(rows)
  }) as unknown as Sql
  return { sql, queries }
}

async function capturedQuery(): Promise<string> {
  const { sql, queries } = recordingSql([{ allowed: true }])
  await validateSpoolmanSettingsRole(sql)
  expect(queries).toHaveLength(1)
  return queries[0]!.text.replace(/\s+/g, ' ')
}

/** Grants to the settings role in migration 0052, split into table and column grants. */
function migrationGrants() {
  const table = new Map<string, Set<string>>()
  const column = new Map<string, Set<string>>()
  const add = (map: Map<string, Set<string>>, key: string, value: string) =>
    map.set(key, (map.get(key) ?? new Set()).add(value))
  const grants = [
    ...migration.matchAll(/^GRANT (.+?) ON (?!SCHEMA)(.+?) TO (\w+);$/gm),
  ]
  expect(grants.length).toBeGreaterThan(0)
  for (const [, privs, targets, grantee] of grants) {
    expect(grantee).toBe(ROLE)
    const names = targets!
      .split(',')
      .map((t) => t.trim().replace(/^farm\./, ''))
    const col = /^(\w+) \(([^)]+)\)$/.exec(privs!.trim())
    if (col) {
      expect(names).toHaveLength(1)
      for (const c of col[2]!.split(','))
        add(column, `${col[1]}:${names[0]}`, c.trim())
    } else {
      for (const p of privs!.split(','))
        for (const n of names) add(table, p.trim(), n)
    }
  }
  return { table, column }
}

describe('spoolman settings role policy result handling', () => {
  test('accepts only an explicit true verdict from a single query', async () => {
    const ok = recordingSql([{ allowed: true }])
    await expect(validateSpoolmanSettingsRole(ok.sql)).resolves.toBeUndefined()
    expect(ok.queries).toHaveLength(1)
    for (const rows of [
      [{ allowed: false }],
      [],
      [{ allowed: 'true' }],
      [{ allowed: null }],
      [{}],
    ]) {
      const { sql, queries } = recordingSql(rows)
      await expect(validateSpoolmanSettingsRole(sql)).rejects.toThrow(
        'Invalid Spoolman settings database role',
      )
      expect(queries).toHaveLength(1)
    }
  })

  test('binds no runtime values into the privilege query', async () => {
    const { sql, queries } = recordingSql([{ allowed: true }])
    await validateSpoolmanSettingsRole(sql)
    expect(queries[0]!.values).toEqual([])
  })
})

describe('spoolman settings role policy against migration 0052', () => {
  test('migration 0052 grants writes only on the settings table and the session touch columns', () => {
    const { table, column } = migrationGrants()
    expect([...(table.get('INSERT') ?? [])]).toEqual([SETTINGS])
    expect([...(table.get('UPDATE') ?? [])]).toEqual([SETTINGS])
    expect(
      table.has('DELETE') ||
        table.has('TRUNCATE') ||
        table.has('REFERENCES') ||
        table.has('TRIGGER'),
    ).toBe(false)
    expect([...column.keys()].every((k) => k.startsWith('UPDATE:'))).toBe(true)
  })

  test('rejects single-column INSERT and REFERENCES grants that table checks cannot see', async () => {
    const q = await capturedQuery()
    // has_table_privilege ignores column-level grants, so the policy must walk pg_attribute.
    expect(q).toMatch(
      /FROM pg_attribute a JOIN pg_class c ON c\.oid=a\.attrelid/,
    )
    expect(q).toMatch(/a\.attnum>0 AND NOT a\.attisdropped/)
    expect(q).toMatch(
      /has_column_privilege\(current_user,c\.oid,a\.attnum,'INSERT'\) AND NOT \(n\.nspname='farm' AND c\.relname='spoolman_connector_settings'\)/,
    )
    expect(q).toMatch(
      /OR has_column_privilege\(current_user,c\.oid,a\.attnum,'REFERENCES'\)/,
    )
  })

  test('column UPDATE allowlist matches migration 0052 exactly', async () => {
    const q = await capturedQuery()
    const update =
      /has_column_privilege\(current_user,c\.oid,a\.attnum,'UPDATE'\) AND NOT \(n\.nspname='farm' AND \((.+?)\)\)\)\)\) AND has_table_privilege/.exec(
        q,
      )
    expect(update).not.toBeNull()
    const allowed = new Set<string>()
    for (const part of update![1]!.split(' OR ')) {
      const whole = /^c\.relname='(\w+)'$/.exec(part)
      if (whole) {
        allowed.add(`${whole[1]}:*`)
        continue
      }
      const cols =
        /^\(c\.relname='(\w+)' AND a\.attname IN \(([^)]+)\)\)$/.exec(part)
      expect(cols, part).not.toBeNull()
      for (const c of cols![2]!.split(','))
        allowed.add(`${cols![1]}:${c.replace(/'/g, '').trim()}`)
    }
    const expected = new Set([`${SETTINGS}:*`])
    for (const [key, cols] of migrationGrants().column)
      for (const c of cols) expected.add(`${key.slice('UPDATE:'.length)}:${c}`)
    expect([...allowed].sort()).toEqual([...expected].sort())
  })

  test('keeps table-level write checks and the legitimate settings access', async () => {
    const q = await capturedQuery()
    expect(q).toContain(`pg_has_role(current_user,'${ROLE}','USAGE')`)
    expect(q).toContain(`r.rolname NOT IN (current_user,'${ROLE}')`)
    expect(q).toContain(
      `has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,REFERENCES,TRIGGER')`,
    )
    expect(q).toContain(
      `(has_table_privilege(current_user,c.oid,'INSERT') AND NOT (n.nspname='farm' AND c.relname='${SETTINGS}'))`,
    )
    expect(q).toContain(
      `(has_table_privilege(current_user,c.oid,'UPDATE') AND NOT (n.nspname='farm' AND c.relname='${SETTINGS}'))`,
    )
    for (const [table, priv] of [
      [SETTINGS, 'SELECT'],
      [SETTINGS, 'INSERT'],
      ['memberships', 'SELECT'],
      ['connector_enrollments', 'SELECT'],
    ])
      expect(q).toContain(
        `has_table_privilege(current_user,'farm.${table}','${priv}')`,
      )
  })
})
