import { beforeEach, describe, expect, test, vi } from 'vitest'

// Pure recording-SQL doubles: the validation query is captured as text and its
// answer is synthetic. Nothing connects or executes SQL, so this proves query
// shape and refusal handling only. Real PostgreSQL privilege evaluation of the
// migration grants stays deferred to the held integration suite.
const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  postgres: vi.fn(),
}))

vi.mock('postgres', () => ({ default: mocks.postgres }))
vi.mock('nuxt/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('nuxt/server')>()),
  useRuntimeConfig: () => mocks.config,
}))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: () => ({}),
}))
vi.mock('../../apps/farm/server/utils/auth/password.ts', () => ({}))

function recordingSql(allowed: unknown) {
  const statements: { text: string; args: unknown[] }[] = []
  const end = vi.fn(async () => {})
  const tag = Object.assign(
    async (parts: TemplateStringsArray, ...args: unknown[]) => {
      statements.push({ text: parts.join('?').replace(/\s+/g, ' '), args })
      return [{ allowed }]
    },
    { end },
  )
  mocks.postgres.mockReturnValue(tag)
  return { statements, end, tag }
}

async function load() {
  vi.resetModules()
  return import('../../apps/farm/server/services/spool-drying.ts')
}

beforeEach(() => {
  mocks.postgres.mockReset()
  mocks.config = {
    spoolFeatures: {
      enabled: true,
      databaseUrl:
        'postgres://feature:secret@db.example.invalid:5432/farm_features',
    },
  }
})

describe('spool feature role column-level privilege validation', () => {
  test('checks INSERT and REFERENCES with column granularity, not table-only', async () => {
    const { statements } = recordingSql(true)
    const { spoolFeaturesSql } = await load()
    await spoolFeaturesSql()
    expect(statements).toHaveLength(1)
    const text = statements[0]!.text
    // A single-column GRANT INSERT (col) / GRANT REFERENCES (col) is invisible
    // to has_table_privilege; has_any_column_privilege also covers table grants.
    expect(text).toContain(
      "has_any_column_privilege(current_user,c.oid,'INSERT')",
    )
    expect(text).toContain(
      "has_any_column_privilege(current_user,c.oid,'REFERENCES')",
    )
    expect(text).not.toContain(
      "has_table_privilege(current_user,c.oid,'INSERT')",
    )
    expect(text).not.toContain(
      "has_table_privilege(current_user,c.oid,'REFERENCES')",
    )
  })

  test('keeps the existing deny checks and the allowlisted write tables', async () => {
    const { statements } = recordingSql(true)
    const { spoolFeaturesSql } = await load()
    await spoolFeaturesSql()
    const { text, args } = statements[0]!
    for (const check of [
      "pg_has_role(current_user,'farm_spool_features','USAGE')",
      "pg_has_role(current_user,c.relowner,'MEMBER')",
      "has_table_privilege(current_user,c.oid,'TRUNCATE')",
      "has_table_privilege(current_user,c.oid,'TRIGGER')",
      "has_table_privilege(current_user,c.oid,'UPDATE')",
      "has_table_privilege(current_user,c.oid,'DELETE')",
      "has_any_column_privilege(current_user,c.oid,'UPDATE')",
      'r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls',
    ])
      expect(text).toContain(check)
    // REFERENCES is denied everywhere, never inside the allowlisted exemption.
    const exemption = text.indexOf(
      "((has_any_column_privilege(current_user,c.oid,'INSERT')",
    )
    expect(exemption).toBeGreaterThan(-1)
    expect(
      text.indexOf("has_any_column_privilege(current_user,c.oid,'REFERENCES')"),
    ).toBeLessThan(exemption)
    expect(args).toEqual([
      [
        'spool_library_settings',
        'spool_library_fields',
        'spool_locations',
        'spool_drying_logs',
        'spool_humidity_readings',
        'spool_farm_settings',
        'spool_slot_assignments',
        'spool_usage_records',
        'spool_filaments',
        'spools',
        'session_accounts',
        'account_sessions',
        'memberships',
      ],
    ])
  })

  test.each([false, null, undefined, 'true', 1])(
    'refuses the login and closes the pool when validation answers %s',
    async (allowed) => {
      const { end } = recordingSql(allowed)
      const { spoolFeaturesSql } = await load()
      await expect(spoolFeaturesSql()).rejects.toMatchObject({
        status: 503,
        message: 'Recurso indisponível.',
      })
      expect(end).toHaveBeenCalledWith({ timeout: 3 })
    },
  )

  test('does not cache a refused login and revalidates on the next call', async () => {
    const first = recordingSql(false)
    const { spoolFeaturesSql } = await load()
    await expect(spoolFeaturesSql()).rejects.toMatchObject({ status: 503 })
    const second = recordingSql(true)
    await expect(spoolFeaturesSql()).resolves.toBe(second.tag)
    expect(first.statements).toHaveLength(1)
    expect(second.statements).toHaveLength(1)
    expect(second.end).not.toHaveBeenCalled()
  })
})
