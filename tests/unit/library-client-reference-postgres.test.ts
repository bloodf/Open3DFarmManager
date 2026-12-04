/**
 * #994: client references on PostgreSQL (migration 0135). Deferred with the
 * other PostgreSQL suites: these cases are source only until the final
 * acceptance run, and are no evidence of locking, migrations or webhook
 * delivery before then. No printer is involved and no command is sent.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ directory: '' }))

vi.mock('nuxt/server', () => ({
  useRuntimeConfig: () => ({
    library: {
      enabled: true,
      // Never dialled: server-mode bytes only touch the blob directory.
      databaseUrl: 'postgres://fixture:fixture@127.0.0.1:1/fixture',
      directory: state.directory,
    },
  }),
}))

import {
  catalogThrough,
  loadMigrationCatalog,
  runMigrations,
} from '../../scripts/db/migrations.ts'
import {
  IntegrationLibraryService,
  type IntegrationLibraryUploads,
} from '../../apps/farm/server/services/integration-library.ts'
import { PostgresIntegrationLibrary } from '../../apps/farm/server/storage/integration-library-postgres.ts'
import type { IntegrationGrant } from '../../apps/farm/server/services/integration-apps.ts'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'
import {
  disposablePostgres,
  findPostgresBin,
} from '../helpers/disposable-postgres.ts'
import { vitestPostgresOptions } from '../helpers/vitest-postgres.ts'

let postgresReady = false
try {
  if (process.env.OPENFARM_PG !== 'docker') findPostgresBin()
  postgresReady = true
} catch {
  // The unit suite also runs on hosts with no PostgreSQL executable.
}

const MIGRATION = '0135_library_version_client_references'
const EVENT = 'library.version.created'
const sha = (data: Uint8Array) =>
  createHash('sha256').update(data).digest('hex')
const gcode = (label: string) =>
  Buffer.from(`; ${label}\nG28\n${'G1 X10 Y10\n'.repeat(20)}`)

describe.skipIf(!postgresReady)('client references with PostgreSQL', () => {
  const database = postgresReady
    ? disposablePostgres({
        ...vitestPostgresOptions('openfarm-library-client-reference'),
        isolated: true,
        through: MIGRATION,
      })
    : undefined
  let root: Sql
  /** A login with only the integration upload role. */
  let api: Sql

  beforeAll(async () => {
    state.directory = await mkdtemp(join(tmpdir(), 'library-client-ref-'))
    root = await database!.start()
    await root.unsafe(
      `CREATE ROLE library_client_ref_api LOGIN PASSWORD 'client-ref-fixture' IN ROLE farm_integration_jobs`,
    )
    const url = new URL(database!.connectionString)
    url.username = 'library_client_ref_api'
    url.password = 'client-ref-fixture'
    api = postgres(url.toString(), { max: 3, onnotice: () => {} })
  }, 60_000)
  afterAll(async () => {
    await api?.end({ timeout: 3 })
    await database?.stop()
    if (state.directory)
      await rm(state.directory, { recursive: true, force: true })
  })

  /** A server-mode farm and `count` apps, each subscribed farm-wide. */
  async function farmFixture(count = 2) {
    const owner = `owner_${randomUUID().replaceAll('-', '')}`
    const farm = randomUUID()
    await root`INSERT INTO farm.session_accounts (id) VALUES (${owner})`
    await root`INSERT INTO farm.farms (id, sandbox) VALUES (${farm}, false)`
    await root`INSERT INTO farm.memberships (farm_id, account_id, role) VALUES (${farm}, ${owner}, 'owner')`
    await root`INSERT INTO farm.library_settings (farm_id, storage_mode, quota_bytes, retention_days, updated_by, updated_at)
      VALUES (${farm}, 'server', 1073741824, 30, 'fixture', 1)`
    const apps = []
    for (let index = 0; index < count; index++) {
      const app = randomUUID()
      const hook = randomUUID()
      await root`INSERT INTO farm.integration_apps (id, farm_id, name, sandbox, created_at, created_by)
        VALUES (${app}, ${farm}, ${'client ref ' + index}, false, 1, ${owner})`
      await root`INSERT INTO farm.integration_app_grants (id, app_id, farm_id, printer_assignment_id, scopes, created_at, created_by)
        VALUES (${randomUUID()}, ${app}, ${farm}, NULL,
          ARRAY['events:subscribe', 'library:read', 'library:write']::text[], 1, ${owner})`
      await root`INSERT INTO farm.integration_webhooks (id, app_id, url, events, signing_secret, created_at)
        VALUES (${hook}, ${app}, 'https://example.invalid/client-ref', ARRAY[${EVENT}]::text[], 'client-ref-secret', 1)`
      const scopes: IntegrationGrant['scopes'] = [
        'library:read',
        'library:write',
      ]
      const principal: IntegrationPrincipal = {
        appId: app,
        scopes,
        grants: [
          {
            id: randomUUID(),
            appId: app,
            farmId: farm,
            printerAssignmentId: null,
            scopes,
            requiresApproval: false,
            createdAt: 1,
            disabledAt: null,
            disabledReason: null,
          },
        ],
      }
      apps.push({ app, hook, principal })
    }
    const upload = (
      library: IntegrationLibraryService,
      principal: IntegrationPrincipal,
      bytes: Buffer,
      clientReference?: string,
    ) =>
      library.upload(
        principal,
        {
          farmId: farm,
          name: 'part.gcode',
          bytes,
          ...(clientReference === undefined ? {} : { clientReference }),
        },
        1 << 20,
      )
    return { owner, farm, apps, upload }
  }

  const references = (farm: string) =>
    root<{ app: string; version: string; reference: string }[]>`
      SELECT app_id::text AS app, version_id::text AS version, client_reference AS reference
      FROM farm.library_version_client_references WHERE farm_id = ${farm}
      ORDER BY app_id`.then((rows) => [...rows])

  const queued = (farm: string) =>
    root<{ subscription: string; body: { data: Record<string, unknown> } }[]>`
      SELECT subscription_id::text AS subscription, body
      FROM farm.integration_webhook_outbox
      WHERE farm_id = ${farm} AND body->>'type' = ${EVENT}
      ORDER BY subscription_id`.then((rows) => [...rows])

  const ok = <T>(result: { ok: true; value: T } | { ok: false }) => {
    if (!result.ok) throw new Error('upload refused')
    return result.value
  }

  it('creates a private table writable only through the integration role', async () => {
    const privileges = await root<{ grantee: string; privilege: string }[]>`
      SELECT grantee, privilege_type AS privilege
      FROM information_schema.role_table_grants
      WHERE table_schema = 'farm' AND table_name = 'library_version_client_references'
        AND grantee <> (SELECT tableowner FROM pg_tables
          WHERE schemaname = 'farm' AND tablename = 'library_version_client_references')
      ORDER BY grantee, privilege_type`
    expect([...privileges]).toEqual([
      { grantee: 'farm_integration_jobs', privilege: 'INSERT' },
      { grantee: 'farm_integration_jobs', privilege: 'SELECT' },
    ])
    // The version key is deferred so the capture can read a new reference.
    const [key] = await root<{ deferrable: boolean; deferred: boolean }[]>`
      SELECT condeferrable AS deferrable, condeferred AS deferred
      FROM pg_constraint
      WHERE conrelid = 'farm.library_version_client_references'::regclass
        AND confrelid = 'farm.library_versions'::regclass`
    expect(key).toEqual({ deferrable: true, deferred: true })
  })

  it('a new upload sends its reference only to the uploading app', async () => {
    const f = await farmFixture(2)
    const [a, b] = f.apps
    const library = new IntegrationLibraryService(
      new PostgresIntegrationLibrary(api),
    )
    const bytes = gcode(`private ${f.farm}`)
    const created = ok(await f.upload(library, a!.principal, bytes, ' Ref-A '))
    expect(created.deduplicated).toBe(false)
    expect(created.version.clientReference).toBe(' Ref-A ')
    const rows = await queued(f.farm)
    expect(rows).toHaveLength(2)
    const five = {
      farmId: f.farm,
      itemId: created.item.id,
      versionId: created.version.id,
      storageMode: 'server',
      sha256: sha(bytes),
    }
    const bySubscription = new Map(rows.map((row) => [row.subscription, row]))
    expect(bySubscription.get(a!.hook)!.body.data).toEqual({
      ...five,
      clientReference: ' Ref-A ',
    })
    expect(bySubscription.get(b!.hook)!.body.data).toEqual(five)
    // B attaches its own reference: no new version and no new event.
    const deduplicated = ok(await f.upload(library, b!.principal, bytes, 'B'))
    expect(deduplicated.deduplicated).toBe(true)
    expect(deduplicated.version.clientReference).toBe('B')
    expect(await queued(f.farm)).toEqual(rows)
    expect(await references(f.farm)).toEqual(
      [
        { app: a!.app, version: created.version.id, reference: ' Ref-A ' },
        { app: b!.app, version: created.version.id, reference: 'B' },
      ].sort((x, y) => x.app.localeCompare(y.app)),
    )
    // Each app reads only its own reference.
    const readA = ok(await library.get(a!.principal, created.item.id))
    const readB = ok(await library.get(b!.principal, created.item.id))
    expect(readA.latest.clientReference).toBe(' Ref-A ')
    expect(readB.latest.clientReference).toBe('B')
  })

  it('concurrent uploads keep exactly one first reference', async () => {
    const f = await farmFixture(1)
    const [a] = f.apps
    const plain = new PostgresIntegrationLibrary(api)
    let looked = 0
    let release!: () => void
    const both = new Promise<void>((resolve) => (release = resolve))
    class Gated extends PostgresIntegrationLibrary {
      override readonly uploads: IntegrationLibraryUploads = {
        find: async (identity) => {
          const found = await plain.uploads.find(identity)
          if (++looked === 2) release()
          await both
          return found
        },
        findOrCreate: (input) => plain.uploads.findOrCreate(input),
        clientReferences: (query) => plain.uploads.clientReferences!(query),
      }
    }
    const library = new IntegrationLibraryService(new Gated(api))
    const bytes = gcode(`race ${f.farm}`)
    const values = (
      await Promise.all([
        f.upload(library, a!.principal, bytes, 'left'),
        f.upload(library, a!.principal, bytes, 'right'),
      ])
    ).map(ok)
    expect(values.map((value) => value.deduplicated).sort()).toEqual([
      false,
      true,
    ])
    expect(values[1]!.version).toEqual(values[0]!.version)
    const stored = await references(f.farm)
    expect(stored).toHaveLength(1)
    expect(values[0]!.version.clientReference).toBe(stored[0]!.reference)
    const rows = await queued(f.farm)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.body.data.clientReference).toBe(stored[0]!.reference)
  })

  it('a rolled-back upload keeps no reference and no event', async () => {
    const f = await farmFixture(1)
    const [a] = f.apps
    // A fixture trigger refuses this farm's version rows after the reference
    // and the capture ran in the same transaction. Fixture data only.
    await root.unsafe(`CREATE FUNCTION public.client_ref_refuse() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture refusal'; END $$`)
    await root.unsafe(`CREATE TRIGGER client_ref_refuse AFTER INSERT ON farm.library_versions
      FOR EACH ROW WHEN (NEW.farm_id = '${f.farm}'::uuid)
      EXECUTE FUNCTION public.client_ref_refuse()`)
    try {
      const library = new IntegrationLibraryService(
        new PostgresIntegrationLibrary(api),
      )
      const result = await f.upload(
        library,
        a!.principal,
        gcode(`rollback ${f.farm}`),
        'gone',
      )
      expect(result).toEqual({ ok: false, problem: 'service-unavailable' })
      expect(library.events).toEqual([])
    } finally {
      await root.unsafe(
        'DROP TRIGGER client_ref_refuse ON farm.library_versions',
      )
      await root.unsafe('DROP FUNCTION public.client_ref_refuse()')
    }
    expect(await references(f.farm)).toEqual([])
    expect(await queued(f.farm)).toEqual([])
    expect(
      await root`SELECT 1 FROM farm.library_versions WHERE farm_id = ${f.farm}`,
    ).toHaveLength(0)
  })

  // Last: rolls 0135 back, then forward again.
  it('rolling 0135 back keeps every stored reference and restores the 0133 capture', async () => {
    const f = await farmFixture(1)
    const [a] = f.apps
    const library = new IntegrationLibraryService(
      new PostgresIntegrationLibrary(api),
    )
    const before = ok(
      await f.upload(library, a!.principal, gcode(`kept ${f.farm}`), 'kept'),
    )
    const kept = await references(f.farm)
    expect(kept).toEqual([
      { app: a!.app, version: before.version.id, reference: 'kept' },
    ])
    const catalog = catalogThrough(await loadMigrationCatalog(), MIGRATION)
    const position = catalog.findIndex(({ id }) => id === MIGRATION)
    expect(position).toBe(catalog.length - 1)
    await runMigrations(root, catalog.slice(0, position + 1), {
      kind: 'down',
      expectedLastId: MIGRATION,
    })
    try {
      // User data stays; the grant surface is gone.
      expect(await references(f.farm)).toEqual(kept)
      expect(
        await root`SELECT has_table_privilege('farm_integration_jobs',
          'farm.library_version_client_references', 'INSERT') AS allowed`,
      ).toEqual([{ allowed: false }])
      // Code from before 0135 (no reference capability) on the 0133
      // capture: exactly the five original data fields.
      const current = new PostgresIntegrationLibrary(api)
      class Prior extends PostgresIntegrationLibrary {
        override readonly uploads: IntegrationLibraryUploads = {
          find: (identity) => current.uploads.find(identity),
          findOrCreate: (input) => current.uploads.findOrCreate(input),
        }
      }
      const prior = new IntegrationLibraryService(new Prior(api))
      const plain = ok(
        await f.upload(prior, a!.principal, gcode(`after down ${f.farm}`)),
      )
      const rows = await queued(f.farm)
      const after = rows.filter(
        (row) => row.body.data.versionId === plain.version.id,
      )
      expect(after).toHaveLength(1)
      expect(Object.keys(after[0]!.body.data).sort()).toEqual([
        'farmId',
        'itemId',
        'sha256',
        'storageMode',
        'versionId',
      ])
    } finally {
      await runMigrations(root, catalog, { kind: 'up' })
    }
    // Reapplied over the retained table: rows and grants are back in use.
    expect(await references(f.farm)).toEqual(kept)
    const again = ok(
      await f.upload(library, a!.principal, gcode(`kept ${f.farm}`), 'new'),
    )
    expect(again.deduplicated).toBe(true)
    expect(again.version.clientReference).toBe('kept')
  })
})
