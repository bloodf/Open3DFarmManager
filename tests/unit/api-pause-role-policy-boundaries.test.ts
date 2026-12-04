// SPDX-License-Identifier: AGPL-3.0-or-later
// Pause authority role policy against the repository migrations, using a
// recording SQL double. No database is contacted.
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Sql } from 'postgres'
import { describe, expect, test } from 'vitest'
import {
  actionsForControlRole,
  validatePauseAuthorityRole,
} from '../../apps/farm/server/utils/pause-authority/role-policy.ts'

const ROLE = 'farm_pause_authority'
const REFUSED = 'Invalid pause authority database role'
const MIGRATIONS = resolve(__dirname, '../../infra/db/migrations')

function recordingSql(result: () => Promise<unknown[]>) {
  const queries: { text: string; values: unknown[] }[] = []
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    queries.push({ text: strings.join('$'), values })
    return result()
  }) as unknown as Sql
  return { sql, queries }
}

async function capturedQuery(): Promise<string> {
  const { sql, queries } = recordingSql(async () => [{ allowed: true }])
  await validatePauseAuthorityRole(sql)
  expect(queries).toHaveLength(1)
  return queries[0]!.text.replace(/\s+/g, ' ')
}

/** Everything the up migrations grant to the pause role, one entry per privilege. */
function migrationGrants() {
  const grants = {
    select: new Set<string>(),
    insert: new Set<string>(),
    update: new Set<string>(),
    execute: new Set<string>(),
    schema: new Set<string>(),
  }
  for (const file of readdirSync(MIGRATIONS).sort()) {
    if (!file.endsWith('.up.sql')) continue
    const source = readFileSync(resolve(MIGRATIONS, file), 'utf8').replace(
      /--.*$/gm,
      '',
    )
    for (const found of source.matchAll(/\b(?:GRANT|REVOKE)\b[^;]*;/g)) {
      const statement = found[0]
      if (!new RegExp(`\\b${ROLE}\\b`).test(statement)) continue
      const flat = statement.replace(/\s+/g, ' ')
      // A revoke or role membership grant would need replay logic: fail loudly.
      const parsed = /^GRANT (.+?) ON (.+?) TO ([\w, ]+?) ?;$/.exec(flat)
      expect(parsed, `${file}: ${flat}`).not.toBeNull()
      const [, privilege, target] = parsed!
      if (privilege === 'USAGE' && target!.startsWith('SCHEMA ')) {
        grants.schema.add(target!.slice('SCHEMA '.length))
        continue
      }
      if (privilege === 'EXECUTE' && target!.startsWith('FUNCTION ')) {
        grants.execute.add(
          target!.slice('FUNCTION '.length).replaceAll('pg_catalog.', ''),
        )
        continue
      }
      const tables = target!
        .split(',')
        .map((name) => name.trim().replace(/^farm\./, ''))
      const columns = /^UPDATE ?\(([^)]+)\)$/.exec(privilege!)
      for (const table of tables) {
        if (columns)
          for (const column of columns[1]!.split(','))
            grants.update.add(`${table}.${column.trim()}`)
        else {
          expect(['SELECT', 'INSERT'], `${file}: ${flat}`).toContain(privilege)
          grants[privilege === 'SELECT' ? 'select' : 'insert'].add(table)
        }
      }
    }
  }
  return grants
}

/** Rows of one VALUES allowlist, with multi-column rows joined by a dot. */
function allowlist(query: string, header: string): string[] {
  const start = query.indexOf(`${header} AS (VALUES `)
  expect(start, header).toBeGreaterThanOrEqual(0)
  const body = query.slice(start + header.length + ' AS (VALUES '.length)
  const rows = /^(\((?:'\w+',?)+\),? ?)+/.exec(body)
  expect(rows, header).not.toBeNull()
  return [...rows![0].matchAll(/\(([^)]+)\)/g)]
    .map((row) => row[1]!.replaceAll("'", '').split(',').join('.'))
    .sort()
}

const sorted = (values: Set<string>) => [...values].sort()

describe('pause authority role verdict', () => {
  test('accepts only a single explicit true verdict', async () => {
    const ok = recordingSql(async () => [{ allowed: true }])
    await expect(validatePauseAuthorityRole(ok.sql)).resolves.toBeUndefined()
    expect(ok.queries).toHaveLength(1)
    expect(ok.queries[0]!.values).toEqual([])
    for (const rows of [
      [],
      [{}],
      [{ allowed: false }],
      [{ allowed: null }],
      [{ allowed: 'true' }],
      [{ allowed: 1 }],
      [{ allowed: true }, { allowed: true }],
    ]) {
      const { sql, queries } = recordingSql(async () => rows)
      await expect(
        validatePauseAuthorityRole(sql),
        JSON.stringify(rows),
      ).rejects.toThrow(REFUSED)
      expect(queries).toHaveLength(1)
    }
  })

  test('fails closed without a retry when the catalog query fails', async () => {
    const failure = new Error('synthetic catalog failure')
    const { sql, queries } = recordingSql(() => Promise.reject(failure))
    await expect(validatePauseAuthorityRole(sql)).rejects.toBe(failure)
    expect(queries).toHaveLength(1)
  })
})

describe('pause authority role policy against the migrations', () => {
  test('table and column allowlists equal the granted privileges', async () => {
    const query = await capturedQuery()
    const grants = migrationGrants()
    expect(sorted(grants.schema)).toEqual(['farm'])
    expect(allowlist(query, 'readable(name)')).toEqual(sorted(grants.select))
    expect(allowlist(query, 'insertable(name)')).toEqual(sorted(grants.insert))
    expect(allowlist(query, 'updatable(name,col)')).toEqual(
      sorted(grants.update),
    )
  })

  test('only the granted functions are exempt, and each one is required', async () => {
    const query = await capturedQuery()
    const granted = sorted(migrationGrants().execute)
    const exempt = /p\.oid NOT IN \((.+?)\)\)\)? AND has_schema/.exec(query)
    expect(exempt).not.toBeNull()
    expect(
      [...exempt![1]!.matchAll(/'farm\.([^']+)'::regprocedure/g)]
        .map((match) => `farm.${match[1]}`)
        .sort(),
    ).toEqual(granted)
    expect(
      [
        ...query.matchAll(
          /has_function_privilege\(current_user,'([^']+)','EXECUTE'\)/g,
        ),
      ]
        .map((match) => match[1])
        .sort(),
    ).toEqual(granted)
  })

  test('scans both the effective role and the login for excess privileges', async () => {
    const query = await capturedQuery()
    expect(query).toContain(
      'principals(name) AS (VALUES (current_user::text),(session_user::text))',
    )
    // Database, schema, table, column, sequence and function scans.
    expect(
      query.match(/NOT EXISTS \(SELECT 1 FROM principals who CROSS JOIN/g),
    ).toHaveLength(6)
    // No table-level write beyond INSERT is ever exempted by an allowlist.
    expect(query).toContain(
      "OR has_table_privilege(who.name,c.oid,'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')))",
    )
    expect(query).toContain(
      "OR has_column_privilege(who.name,c.oid,a.attnum,'REFERENCES')",
    )
  })
})

describe('pause authority advertised controls', () => {
  test('an empty advertised list never falls back to the default actions', () => {
    for (const role of ['owner', 'admin', 'operator'])
      expect(actionsForControlRole(role, [])).toEqual([])
  })
})
