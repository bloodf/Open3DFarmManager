import { readFileSync, readdirSync } from 'node:fs'
import type { Sql } from 'postgres'
import { describe, expect, it } from 'vitest'
import { validatePrinterAssignmentRole } from '../../apps/farm/server/utils/printer-assignments/role-policy.ts'

// A recording fake cannot evaluate PostgreSQL privileges. These cases cover how
// the validator reads the answer and which grants its statement names, compared
// with what the migrations actually grant. Real privilege checks stay held.
const ROLE = 'farm_printer_ownership'
const REFUSAL = 'Invalid printer assignment database role'

function recordingSql(answer: () => Promise<unknown>) {
  const queries: { text: string; values: unknown[] }[] = []
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    queries.push({ text: strings.join('$?'), values })
    return answer()
  }) as unknown as Sql
  return { sql, queries }
}

const answering = (rows: unknown) => recordingSql(() => Promise.resolve(rows))

async function recordedPolicy(): Promise<string> {
  const { sql, queries } = answering([{ allowed: true }])
  await validatePrinterAssignmentRole(sql)
  return queries[0]!.text.replace(/\s+/g, ' ')
}

const sorted = (values: Iterable<string>) => [...new Set(values)].sort()
const quoted = (list: string) =>
  [...list.matchAll(/'(\w+)'/g)].map((match) => match[1]!)

/** Everything the up migrations grant to the role, as `table` or `table.column`. */
function migrationGrants() {
  const directory = new URL('../../infra/db/migrations/', import.meta.url)
  const grants = {
    schemas: new Set<string>(),
    SELECT: new Set<string>(),
    INSERT: new Set<string>(),
    UPDATE: new Set<string>(),
  }
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith('.up.sql')) continue
    const statements = readFileSync(new URL(file, directory), 'utf8')
      .replace(/--.*$/gm, '')
      .split(';')
      .map((statement) => statement.replace(/\s+/g, ' ').trim())
      .filter((statement) => statement.includes(ROLE))
    for (const statement of statements) {
      if (statement.startsWith(`CREATE ROLE ${ROLE} NOLOGIN `)) continue
      const schema = /^GRANT USAGE ON SCHEMA (\w+) TO (\w+)$/.exec(statement)
      if (schema?.[2] === ROLE) {
        grants.schemas.add(schema[1]!)
        continue
      }
      // An unrecognised statement must fail the test instead of being skipped.
      const grant = /^GRANT (.+) ON (farm\.\w+(?:, farm\.\w+)*) TO (\w+)$/.exec(
        statement,
      )
      if (grant?.[3] !== ROLE)
        throw new Error(`Unrecognised statement in ${file}`)
      const tables = grant[2]!.split(', ').map((name) => name.slice(5))
      for (const part of grant[1]!.split(/, (?![^(]*\))/)) {
        const privilege = /^(SELECT|INSERT|UPDATE)(?: \(([\w, ]+)\))?$/.exec(
          part,
        )
        const kind = privilege?.[1] as 'SELECT' | 'INSERT' | 'UPDATE'
        const columns = privilege?.[2]?.split(', ')
        // Only UPDATE is column-scoped; a table-wide UPDATE is never expected.
        if (!privilege || (kind === 'UPDATE') !== Boolean(columns))
          throw new Error(`Unrecognised privilege in ${file}`)
        for (const table of tables)
          for (const name of columns?.map((c) => `${table}.${c}`) ?? [table])
            grants[kind].add(name)
      }
    }
  }
  return grants
}

function allowedUpdateColumns(text: string): string[] {
  const clause =
    /has_column_privilege\(current_user,c\.oid,a\.attnum,'UPDATE'\) AND NOT \(n\.nspname='farm' AND \((.*?)\)\)\)\)\)/.exec(
      text,
    )?.[1]
  expect(clause).toBeDefined()
  return sorted(
    [
      ...`${clause})`.matchAll(
        /c\.relname='(\w+)' AND a\.attname(?:='(\w+)'| IN \(([^)]*)\))/g,
      ),
    ].flatMap(([, table, one, many]) =>
      (one ? [one] : quoted(many!)).map((column) => `${table}.${column}`),
    ),
  )
}

const requiredTables = (text: string, privilege: string) =>
  sorted(
    [
      ...text.matchAll(
        /AND has_table_privilege\(current_user,'farm\.(\w+)','(\w+)'\)/g,
      ),
    ]
      .filter((match) => match[2] === privilege)
      .map((match) => match[1]!),
  )

describe('printer assignment role validator answer', () => {
  it('accepts an explicit allowed=true answer', async () => {
    await expect(
      validatePrinterAssignmentRole(answering([{ allowed: true }]).sql),
    ).resolves.toBeUndefined()
  })

  it.each([
    ['no row', []],
    ['a refusal', [{ allowed: false }]],
    ['SQL NULL', [{ allowed: null }]],
    ['a missing column', [{}]],
    ['the text "true"', [{ allowed: 'true' }]],
    ['the text "t"', [{ allowed: 't' }]],
    ['the number 1', [{ allowed: 1 }]],
    ['a later allowed row only', [{ allowed: false }, { allowed: true }]],
  ])('refuses the role on %s', async (_case, rows) => {
    await expect(
      validatePrinterAssignmentRole(answering(rows).sql),
    ).rejects.toThrow(REFUSAL)
  })

  it('surfaces a failed check without retrying it', async () => {
    const failure = new Error('statement timeout')
    const { sql, queries } = recordingSql(() => Promise.reject(failure))
    await expect(validatePrinterAssignmentRole(sql)).rejects.toBe(failure)
    expect(queries).toHaveLength(1)
  })

  it('checks the connected role in one statement with no caller input', async () => {
    const { sql, queries } = answering([{ allowed: true }])
    await validatePrinterAssignmentRole(sql)
    expect(queries).toHaveLength(1)
    expect(queries[0]!.values).toEqual([])
  })
})

describe('printer assignment role grants against the migrations', () => {
  it.each(['SELECT', 'INSERT'] as const)(
    'allows %s on exactly the granted tables, at table and column level',
    async (privilege) => {
      const text = await recordedPolicy()
      const granted = sorted(migrationGrants()[privilege])
      expect(granted).not.toHaveLength(0)
      for (const probe of [
        `has_table_privilege\\(current_user,c\\.oid,'${privilege}'\\)`,
        `has_column_privilege\\(current_user,c\\.oid,a\\.attnum,'${privilege}'\\)`,
      ]) {
        const list = new RegExp(
          `${probe} AND NOT \\(n\\.nspname='farm' AND c\\.relname IN \\(([^)]*)\\)`,
        ).exec(text)?.[1]
        expect(sorted(quoted(list ?? ''))).toEqual(granted)
      }
      expect(requiredTables(text, privilege)).toEqual(granted)
    },
  )

  it('allows UPDATE on exactly the granted columns', async () => {
    expect(allowedUpdateColumns(await recordedPolicy())).toEqual(
      sorted(migrationGrants().UPDATE),
    )
  })

  it('never requires a grant that the migrations do not provide', async () => {
    const text = await recordedPolicy()
    const grants = migrationGrants()
    const required = sorted(
      [
        ...text.matchAll(
          /AND has_column_privilege\(current_user,'farm\.(\w+)','(\w+)','UPDATE'\)/g,
        ),
      ].map(([, table, column]) => `${table}.${column}`),
    )
    for (const column of required) expect(grants.UPDATE).toContain(column)
    // Profile columns are only sampled by the policy, so they are not required
    // one by one here; every other granted column must be present at startup.
    const outsideProfiles = (column: string) =>
      !column.startsWith('printer_profiles.')
    expect(required.filter(outsideProfiles)).toEqual(
      sorted(grants.UPDATE).filter(outsideProfiles),
    )
    expect(
      sorted(
        [
          ...text.matchAll(
            /AND has_schema_privilege\(current_user,'(\w+)','USAGE'\)/g,
          ),
        ].map((match) => match[1]!),
      ),
    ).toEqual(sorted(grants.schemas))
  })
})
