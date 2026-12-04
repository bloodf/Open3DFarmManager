import { describe, expect, it } from 'vitest'
import type { Sql } from 'postgres'
import {
  SPOOL_USAGE_ROLES,
  validateSpoolUsageRole,
} from '../../apps/farm/server/services/spool-usage-role'

type Call = { text: string; values: unknown[] }

function recordingSql(rows: unknown[]): { sql: Sql; calls: Call[] } {
  const calls: Call[] = []
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join('$?').replace(/\s+/g, ' '), values })
    return Promise.resolve(rows)
  }) as unknown as Sql
  return { sql, calls }
}

async function recordedQuery(): Promise<Call> {
  const { sql, calls } = recordingSql([{ allowed: true }])
  await validateSpoolUsageRole(sql)
  expect(calls).toHaveLength(1)
  return calls[0]!
}

describe('spool usage role contract boundaries', () => {
  it('rejects column-level REFERENCES grants, not only table-level ones', async () => {
    const { text } = await recordedQuery()
    // has_table_privilege(...,'REFERENCES') is false when only GRANT REFERENCES (col) exists.
    expect(text).toContain(
      `has_any_column_privilege(current_user,c.oid,'REFERENCES')`,
    )
    expect(text).not.toContain(
      `has_table_privilege(current_user,c.oid,'REFERENCES')`,
    )
  })

  it('keeps the remaining forbidden privileges, ownership and elevated attributes checked', async () => {
    const { text } = await recordedQuery()
    for (const fragment of [
      `has_table_privilege(current_user,c.oid,'TRUNCATE')`,
      `has_table_privilege(current_user,c.oid,'TRIGGER')`,
      "pg_has_role(current_user,c.relowner,'MEMBER')",
      'r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls',
      'rolcanlogin',
      `NOT has_column_privilege(current_user,'farm.spools','farm_id','UPDATE')`,
      `NOT has_table_privilege(current_user,'farm.job_history','INSERT')`,
    ])
      expect(text).toContain(fragment)
  })

  it('still requires the migration-granted usage writes and reads', async () => {
    const { text } = await recordedQuery()
    for (const fragment of [
      `has_table_privilege(current_user,'farm.spool_usage_records','INSERT')`,
      `has_column_privilege(current_user,'farm.spool_usage_records','grams','UPDATE')`,
      `has_column_privilege(current_user,'farm.spools','used_weight','UPDATE')`,
      `has_table_privilege(current_user,'farm.job_history','SELECT')`,
      `has_table_privilege(current_user,'farm.spool_slot_assignments','SELECT')`,
      `has_table_privilege(current_user,'farm.integration_webhook_outbox','INSERT')`,
      `has_table_privilege(current_user,'farm.memberships','SELECT')`,
    ])
      expect(text).toContain(fragment)
  })

  it('binds exactly the least-privilege role allowlist as a parameter', async () => {
    const { values } = await recordedQuery()
    expect(values).toEqual([SPOOL_USAGE_ROLES])
    expect(SPOOL_USAGE_ROLES).toEqual([
      'farm_spool_features',
      'farm_spool_library',
      'farm_job_history_reader',
      'farm_integration_apps',
    ])
  })

  it.each([
    ['false', [{ allowed: false }]],
    ['null', [{ allowed: null }]],
    ['truthy non-boolean', [{ allowed: 't' }]],
    ['no rows', []],
  ])('fails closed when the check returns %s', async (_label, rows) => {
    const { sql } = recordingSql(rows)
    await expect(validateSpoolUsageRole(sql)).rejects.toThrow(
      'Invalid spool usage database role',
    )
  })

  it('accepts only an explicit true result', async () => {
    const { sql } = recordingSql([{ allowed: true }])
    await expect(validateSpoolUsageRole(sql)).resolves.toBeUndefined()
  })
})
