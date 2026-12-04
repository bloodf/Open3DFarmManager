// PostgreSQL proof of migrations 0134 and 0136 (#994): the in-use predicate, the delete
// and job-insert guards, retention skips, rollback and the down migration.
// Runs against the existing disposable PostgreSQL fixture with the full
// migration catalog. Importing vitest-postgres marks it a PostgreSQL suite, so
// the ordinary unit gate defers it.
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  loadMigrationCatalog,
  runMigrations,
} from '../../scripts/db/migrations.ts'
import { PostgresIntegrationLibraryDeletion } from '../../apps/farm/server/storage/integration-library-deletion-postgres.ts'
import type { BlobStore } from '../../apps/farm/server/utils/library/blob-store.ts'
import { runLibraryRetention } from '../../apps/farm/server/utils/library/retention.ts'
import { isLibraryVersionInUse } from '../../apps/farm/server/utils/library/version-delete.ts'
import {
  disposablePostgres,
  findPostgresBin,
  type DisposablePostgresFixture,
} from '../helpers/disposable-postgres.ts'
import { vitestPostgresOptions } from '../helpers/vitest-postgres.ts'

let postgresReady = false
try {
  if (process.env.OPENFARM_PG !== 'docker') findPostgresBin()
  postgresReady = true
} catch {
  // The unit suite also runs on hosts with no PostgreSQL executable.
}

const DAY = 86_400_000
const LAST = '0134_library_version_use_guards'
const owner = 'in-use-owner'
const hex = (n: number) =>
  randomUUID().replaceAll('-', '').repeat(2).slice(0, n)

interface Farm {
  farm: string
  agent: string
  printer: string
  otherPrinter: string
  app: string
  grant: string
  heldGrant: string
}

/** Fixture-only state writes that skip the forward-only job and envelope guards. */
function asReplica(sql: Sql, work: (tx: Sql) => Promise<unknown>) {
  return sql.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`
    await work(tx as unknown as Sql)
  })
}

/** Runs one transaction as a member role, like that role's login would. */
function asRole(sql: Sql, role: string): Sql {
  return {
    begin: (work: (tx: Sql) => Promise<unknown>) =>
      sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE ${role}`)
        return work(tx as unknown as Sql)
      }),
  } as unknown as Sql
}

async function seedFarm(sql: Sql): Promise<Farm> {
  const f: Farm = {
    farm: randomUUID(),
    agent: randomUUID(),
    printer: randomUUID(),
    otherPrinter: randomUUID(),
    app: randomUUID(),
    grant: randomUUID(),
    heldGrant: randomUUID(),
  }
  await sql`INSERT INTO farm.farms (id, sandbox) VALUES (${f.farm}::uuid, false)`
  await sql`INSERT INTO farm.connector_enrollments (agent_id, farm_id, public_key_spki, fingerprint)
    VALUES (${f.agent}::uuid, ${f.farm}::uuid, ${'k'.repeat(59)}, ${hex(50)})`
  await sql`UPDATE farm.connector_enrollments SET status = 'approved' WHERE agent_id = ${f.agent}::uuid`
  for (const [id, key] of [
    [f.printer, 'printer-a'],
    [f.otherPrinter, 'printer-b'],
  ] as const)
    await sql`INSERT INTO farm.printer_assignments (id, farm_id, agent_id, printer_key, created_at, created_by)
      VALUES (${id}::uuid, ${f.farm}::uuid, ${f.agent}::uuid, ${key}, 1, ${owner})`
  await sql`INSERT INTO farm.integration_apps (id, farm_id, name, sandbox, created_at, created_by)
    VALUES (${f.app}::uuid, ${f.farm}::uuid, 'in-use', false, 1, ${owner})`
  await sql`INSERT INTO farm.integration_app_grants (id, app_id, farm_id, printer_assignment_id, scopes, requires_approval, created_at, created_by)
    VALUES (${f.grant}::uuid, ${f.app}::uuid, ${f.farm}::uuid, NULL, ${['jobs:start', 'library:write']}::text[], false, 1, ${owner}),
      (${f.heldGrant}::uuid, ${f.app}::uuid, ${f.farm}::uuid, ${f.otherPrinter}::uuid, ${['jobs:start']}::text[], true, 1, ${owner})`
  return f
}

async function seedVersion(sql: Sql, f: Farm, sha256 = hex(64)) {
  const id = randomUUID()
  const item = randomUUID()
  await sql`INSERT INTO farm.library_items (id, farm_id, title, created_by, created_at)
    VALUES (${item}::uuid, ${f.farm}::uuid, 'Bracket', ${owner}, 1)`
  await sql`INSERT INTO farm.library_blobs (farm_id, sha256, size_bytes, storage_location, agent_id, created_at)
    VALUES (${f.farm}::uuid, ${sha256}, 64, 'server', NULL, 1)
    ON CONFLICT DO NOTHING`
  await sql`INSERT INTO farm.library_versions (id, farm_id, item_id, version_number, sha256, size_bytes, storage_location, original_name, kind, uploaded_by, created_at)
    VALUES (${id}::uuid, ${f.farm}::uuid, ${item}::uuid, 1, ${sha256}, 64, 'server', 'bracket.gcode', 'gcode', ${owner}, 1)`
  return { id, item, sha256 }
}

async function insertJob(
  sql: Sql,
  f: Farm,
  version: { id: string | null; sha256: string },
  options: {
    held?: boolean
    key?: string
    id?: string
    createdAt?: number
  } = {},
) {
  const id = options.id ?? randomUUID()
  const createdAt = options.createdAt ?? 10
  const rows = await sql`
    INSERT INTO farm.integration_jobs (id, app_id, grant_id, farm_id, printer_assignment_id, idempotency_key, request_hash, file_url, sha256, size_bytes, display_name, library_version_id, status, created_at, updated_at)
    VALUES (${id}::uuid, ${f.app}::uuid, ${options.held ? f.heldGrant : f.grant}::uuid, ${f.farm}::uuid,
      ${options.held ? f.otherPrinter : f.printer}::uuid, ${options.key ?? `key-${id}`}, ${hex(64)},
      'https://library.openfarm.dev/versions/x', ${version.sha256}, 64, 'bracket.gcode',
      ${version.id}::uuid, ${options.held ? 'held' : 'submitted'}, ${createdAt}, ${createdAt})
    ON CONFLICT (app_id, idempotency_key) DO NOTHING
    RETURNING id`
  return { id, inserted: rows.length === 1 }
}

async function addEnvelope(
  sql: Sql,
  f: Farm,
  resource: string,
  options: {
    kind?: 'job' | 'action'
    status: string
    resultDetail?: string | null
    printer?: string
    replay?: { sha256: string } & (
      | { versionId?: never; profile?: never }
      | { versionId: string; profile: string }
    )
    wire?: string
    transformWire?: (wire: string) => string
  },
) {
  const kind = options.kind ?? 'job'
  const cmd = randomUUID()
  const wire =
    options.wire ??
    (options.replay
      ? JSON.stringify({
          v: 1,
          t: 'api-envelope.command',
          envelope: {
            v: 1,
            purpose: 'api-envelope',
            issuer: 'open3dfarm:api-envelope-issuer',
            kind: 'action',
            cmd_id: cmd,
            resource_id: resource,
            app_id: f.app,
            farm_id: f.farm,
            assignment_id: f.printer,
            grant_id: f.grant,
            agent_id: f.agent,
            action: {
              action: 'start_library_print',
              args: {
                sha256: options.replay.sha256,
                ...(options.replay.versionId === undefined
                  ? {}
                  : {
                      versionId: options.replay.versionId,
                      filename: 'bracket.gcode',
                      profile: options.replay.profile,
                      plate: 1,
                    }),
              },
            },
          },
        })
      : 'synthetic fixture')
  await asReplica(
    sql,
    (tx) => tx`
    INSERT INTO farm.integration_envelopes (cmd_id, app_id, grant_id, farm_id, agent_id, printer_assignment_id, kind, resource_id, required_scope, nonce, wire, issued_at, expires_at, status, refusal_code, result_detail, created_at, updated_at)
    VALUES (${cmd}::uuid, ${f.app}::uuid, ${f.grant}::uuid, ${f.farm}::uuid, ${f.agent}::uuid,
      ${options.printer ?? f.printer}::uuid, ${kind}, ${resource}::uuid,
      ${kind === 'job' ? 'jobs:start' : options.replay ? 'jobs:write' : 'control:basic'}, ${hex(22)}, ${options.transformWire?.(wire) ?? wire}, 12, 1012,
      ${options.status}, ${options.status === 'refused' ? 'printer-busy' : null},
      ${options.resultDetail ?? null}, 12, 12)`,
  )
  return cmd
}

const setJobStatus = (sql: Sql, job: string, status: string) =>
  asReplica(
    sql,
    (tx) =>
      tx`UPDATE farm.integration_jobs SET status = ${status} WHERE id = ${job}::uuid`,
  )

async function inUse(
  sql: Sql,
  version: { id: string; sha256: string },
  f: Farm,
) {
  const [row] = await sql<{ used: boolean }[]>`
    SELECT farm.library_version_in_use(${version.id}::uuid, ${f.farm}::uuid, ${version.sha256}) AS used`
  return row!.used
}

/** Error of a soft delete, or null when it committed. */
async function softDelete(sql: Sql, id: string, now = 5) {
  try {
    await sql`UPDATE farm.library_versions SET deleted_at = ${now} WHERE id = ${id}::uuid AND deleted_at IS NULL`
    return null
  } catch (error) {
    return error
  }
}

describe.skipIf(!postgresReady)(
  'migration 0134 library version use guards',
  () => {
    let pg: DisposablePostgresFixture
    let admin: Sql

    beforeAll(async () => {
      pg = disposablePostgres({
        ...vitestPostgresOptions('openfarm-994-in-use'),
        isolated: true,
        through: false,
      })
      admin = await pg.start()
      await runMigrations(admin, await loadMigrationCatalog(), { kind: 'up' })
      await admin`INSERT INTO farm.session_accounts (id) VALUES (${owner})`
    }, 120_000)
    afterAll(() => pg?.stop())

    it('held protects regardless of age, until rejected or expired', async () => {
      const f = await seedFarm(admin)
      for (const final of ['rejected', 'expired']) {
        const v = await seedVersion(admin, f)
        // Ancient creation time: no clock or HELD_TTL arithmetic releases it.
        const job = await insertJob(admin, f, v, { held: true, createdAt: 0 })
        expect(await inUse(admin, v, f)).toBe(true)
        expect(isLibraryVersionInUse(await softDelete(admin, v.id))).toBe(true)
        await setJobStatus(admin, job.id, final)
        expect(await inUse(admin, v, f)).toBe(false)
        expect(await softDelete(admin, v.id)).toBeNull()
      }
    })

    it('submitted without its job envelope, or with an unsettled one, protects', async () => {
      const f = await seedFarm(admin)
      const bare = await seedVersion(admin, f)
      await insertJob(admin, f, bare)
      expect(await inUse(admin, bare, f)).toBe(true)
      for (const status of [
        'pending',
        'sending',
        'sent',
        'delivered',
        'started',
        'outcome-unknown',
      ]) {
        const v = await seedVersion(admin, f)
        const job = await insertJob(admin, f, v)
        await addEnvelope(admin, f, job.id, { status })
        expect(await inUse(admin, v, f), status).toBe(true)
      }
      const uncertain = await seedVersion(admin, f)
      const job = await insertJob(admin, f, uncertain)
      await addEnvelope(admin, f, job.id, {
        status: 'failed',
        resultDetail: 'outcome-unknown',
      })
      expect(await inUse(admin, uncertain, f)).toBe(true)
    })

    it('only a known final state of the original job envelope releases', async () => {
      const f = await seedFarm(admin)
      for (const [status, detail] of [
        ['completed', null],
        ['cancelled', null],
        ['refused', null],
        ['rejected', null],
        ['expired', null],
        ['failed', 'printer-error'],
        ['failed', null],
      ] as const) {
        const v = await seedVersion(admin, f)
        const job = await insertJob(admin, f, v)
        await addEnvelope(admin, f, job.id, { status, resultDetail: detail })
        expect(await inUse(admin, v, f), `${status} ${detail}`).toBe(false)
      }
    })

    it('0136 releases actual FDM and resin replay actions only at known terminal outcomes', async () => {
      const f = await seedFarm(admin)
      for (const resin of [false, true]) {
        for (const status of [
          'completed',
          'refused',
          'rejected',
          'expired',
          'failed',
        ]) {
          const v = await seedVersion(admin, f)
          if (resin)
            await asReplica(
              admin,
              (tx) => tx`UPDATE farm.library_versions
            SET metadata = jsonb_build_object('resinProfile', 'fixture-resin') WHERE id = ${v.id}::uuid`,
            )
          const job = await insertJob(admin, f, v)
          await addEnvelope(admin, f, job.id, {
            kind: 'action',
            status,
            replay: {
              sha256: v.sha256,
              ...(resin ? { versionId: v.id, profile: 'fixture-resin' } : {}),
            },
          })
          expect(await inUse(admin, v, f), `${resin} ${status}`).toBe(false)
          expect(await softDelete(admin, v.id)).toBeNull()
        }
      }
    })

    it('0136 protects missing, uncertain, malformed and foreign replay actions', async () => {
      const f = await seedFarm(admin)
      for (const status of [
        'pending',
        'sending',
        'sent',
        'delivered',
        'outcome-unknown',
        'failed',
      ]) {
        const v = await seedVersion(admin, f)
        const job = await insertJob(admin, f, v)
        await addEnvelope(admin, f, job.id, {
          kind: 'action',
          status,
          resultDetail: 'outcome-unknown',
          replay: { sha256: v.sha256 },
        })
        expect(await inUse(admin, v, f), status).toBe(true)
        expect(isLibraryVersionInUse(await softDelete(admin, v.id))).toBe(true)
      }
      for (const wire of [
        'not JSON',
        '{}',
        '{"v":2,"t":"api-envelope.command"}',
        '{"v":1,"t":"api-envelope.result"}',
        '{"envelope":{"action":{"action":"pause"}}}',
        '{"envelope":{"action":{"action":"cancel"}}}',
      ]) {
        const v = await seedVersion(admin, f)
        const job = await insertJob(admin, f, v)
        await addEnvelope(admin, f, job.id, {
          kind: 'action',
          status: 'completed',
          replay: { sha256: v.sha256 },
          wire,
        })
        expect(await inUse(admin, v, f), wire).toBe(true)
      }
      for (const [before, after] of [
        ['"v":1', '"v":2'],
        ['"v":1,"purpose"', '"v":2,"purpose"'],
        ['"kind":"action"', '"job":{},"kind":"action"'],
        ['api-envelope.command', 'api-envelope.result'],
        ['start_library_print', 'pause'],
        ['start_library_print', 'cancel'],
        ['"kind":"action"', '"kind":"job"'],
        ['"purpose":"api-envelope"', '"purpose":"other"'],
        [f.app, randomUUID()],
        [f.farm, randomUUID()],
        [f.printer, randomUUID()],
      ] as const) {
        const v = await seedVersion(admin, f)
        const job = await insertJob(admin, f, v)
        await addEnvelope(admin, f, job.id, {
          kind: 'action',
          status: 'completed',
          replay: { sha256: v.sha256 },
          transformWire: (wire) => wire.replace(before, after),
        })
        expect(await inUse(admin, v, f), before).toBe(true)
      }
      for (const mismatch of [
        'hash',
        'version',
        'printer',
        'resource',
        'app',
        'farm',
      ]) {
        const v = await seedVersion(admin, f)
        const job = await insertJob(admin, f, v)
        const foreign =
          mismatch === 'app' || mismatch === 'farm' ? await seedFarm(admin) : f
        await addEnvelope(
          admin,
          {
            ...f,
            app: mismatch === 'app' ? foreign.app : f.app,
            farm: mismatch === 'farm' ? foreign.farm : f.farm,
          },
          mismatch === 'resource' ? randomUUID() : job.id,
          {
            kind: 'action',
            status: 'completed',
            printer: mismatch === 'printer' ? f.otherPrinter : f.printer,
            replay: {
              sha256: mismatch === 'hash' ? hex(64) : v.sha256,
              ...(mismatch === 'version'
                ? { versionId: randomUUID(), profile: 'fixture-resin' }
                : {}),
            },
          },
        )
        expect(await inUse(admin, v, f), mismatch).toBe(true)
      }
    })

    it('0136 down restores legacy protection and preserves replay rows', async () => {
      const f = await seedFarm(admin)
      const v = await seedVersion(admin, f)
      const job = await insertJob(admin, f, v)
      const cmd = await addEnvelope(admin, f, job.id, {
        kind: 'action',
        status: 'completed',
        replay: { sha256: v.sha256 },
      })
      expect(await inUse(admin, v, f)).toBe(false)
      const catalog = await loadMigrationCatalog()
      await runMigrations(admin, catalog, {
        kind: 'down',
        expectedLastId: '0136_library_replay_envelope_kind',
      })
      try {
        expect(await inUse(admin, v, f)).toBe(true)
        expect(
          await admin`SELECT 1 FROM farm.integration_envelopes WHERE cmd_id = ${cmd}::uuid`,
        ).toHaveLength(1)
        expect(
          await admin`SELECT 1 FROM farm.integration_jobs WHERE id = ${job.id}::uuid`,
        ).toHaveLength(1)
        expect(
          await admin`SELECT 1 FROM farm.library_versions WHERE id = ${v.id}::uuid`,
        ).toHaveLength(1)
      } finally {
        await runMigrations(admin, catalog, { kind: 'up' })
      }
      expect(await inUse(admin, v, f)).toBe(false)
    })

    it('an action acknowledgement or a mismatched envelope never releases a job', async () => {
      const f = await seedFarm(admin)
      const viaAction = await seedVersion(admin, f)
      const job = await insertJob(admin, f, viaAction)
      await addEnvelope(admin, f, job.id, {
        kind: 'action',
        status: 'completed',
      })
      expect(await inUse(admin, viaAction, f)).toBe(true)

      const mismatched = await seedVersion(admin, f)
      const other = await insertJob(admin, f, mismatched)
      await addEnvelope(admin, f, other.id, {
        status: 'completed',
        printer: f.otherPrinter,
      })
      expect(await inUse(admin, mismatched, f)).toBe(true)
    })

    it('every matching job must be final; other versions, hashes and farms are ignored', async () => {
      const f = await seedFarm(admin)
      const v = await seedVersion(admin, f)
      const done = await insertJob(admin, f, v)
      await addEnvelope(admin, f, done.id, { status: 'completed' })
      const active = await insertJob(admin, f, v)
      await addEnvelope(admin, f, active.id, { status: 'started' })
      expect(await inUse(admin, v, f)).toBe(true)

      // A sibling version with the same file, and another farm with the same file.
      const sibling = await seedVersion(admin, f, v.sha256)
      expect(await inUse(admin, sibling, f)).toBe(false)
      const g = await seedFarm(admin)
      const foreign = await seedVersion(admin, g, v.sha256)
      expect(await inUse(admin, foreign, g)).toBe(false)
      expect(await inUse(admin, { id: v.id, sha256: hex(64) }, f)).toBe(false)
      expect(await inUse(admin, v, g)).toBe(false)
      expect(await softDelete(admin, sibling.id)).toBeNull()
      expect(await softDelete(admin, foreign.id)).toBeNull()
    })

    it('a new job must name a live version of its farm and file; replays and URL jobs pass', async () => {
      const f = await seedFarm(admin)
      const v = await seedVersion(admin, f)
      const first = await insertJob(admin, f, v, { key: 'replayed' })
      await addEnvelope(admin, f, first.id, { status: 'completed' })
      expect(await softDelete(admin, v.id)).toBeNull()
      // ON CONFLICT DO NOTHING inserts nothing, so the AFTER INSERT guard is not reached.
      const replay = await insertJob(admin, f, v, { key: 'replayed' })
      expect(replay.inserted).toBe(false)
      const refused = await insertJob(admin, f, v).catch(
        (error: unknown) => error,
      )
      expect(refused).toMatchObject({
        code: '23514',
        constraint_name: 'integration_job_library_version_live',
      })
      const live = await seedVersion(admin, f)
      const wrongHash = await insertJob(admin, f, {
        id: live.id,
        sha256: hex(64),
      }).catch((error: unknown) => error)
      expect(wrongHash).toMatchObject({ code: '23514' })
      const external = await insertJob(admin, f, { id: null, sha256: hex(64) })
      expect(external.inserted).toBe(true)
      // The no-op lock write keeps every immutable column value.
      const [row] =
        await admin`SELECT deleted_at, metadata, created_at FROM farm.library_versions WHERE id = ${live.id}::uuid`
      expect(row).toMatchObject({ deleted_at: null, created_at: '1' })
    })

    it('read committed: a delete waiting on a job insert sees the job and is refused', async () => {
      const f = await seedFarm(admin)
      const v = await seedVersion(admin, f)
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      const inserting = admin.begin(async (tx) => {
        await insertJob(tx as unknown as Sql, f, v)
        await gate
      })
      await delay(100)
      const deleting = softDelete(admin, v.id)
      for (let i = 0; i < 100; i++) {
        const [waiting] = await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock'`
        if (waiting!.n > 0) break
        await delay(20)
      }
      release()
      await inserting
      expect(isLibraryVersionInUse(await deleting)).toBe(true)
    })

    it('repeatable read: a delete whose snapshot predates the job fails to serialize', async () => {
      const f = await seedFarm(admin)
      const v = await seedVersion(admin, f)
      const outcome = await admin
        .begin('isolation level repeatable read', async (tx) => {
          await tx`SELECT 1 FROM farm.library_versions WHERE id = ${v.id}::uuid`
          await insertJob(admin, f, v)
          await tx`UPDATE farm.library_versions SET deleted_at = 5 WHERE id = ${v.id}::uuid`
        })
        .catch((error: unknown) => error)
      expect(outcome).toMatchObject({ code: '40001' })
      expect(await inUse(admin, v, f)).toBe(true)
    })

    it('a committed delete refuses a job insert that waited for it', async () => {
      const f = await seedFarm(admin)
      const v = await seedVersion(admin, f)
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      const deleting = admin.begin(async (tx) => {
        await tx`UPDATE farm.library_versions SET deleted_at = 5 WHERE id = ${v.id}::uuid`
        await gate
      })
      await delay(100)
      const inserting = insertJob(admin, f, v).catch((error: unknown) => error)
      await delay(100)
      release()
      await deleting
      expect(await inserting).toMatchObject({
        code: '23514',
        constraint_name: 'integration_job_library_version_live',
      })
    })

    it('the integration store rolls back mark and app audit together on the guard', async () => {
      const f = await seedFarm(admin)
      const v = await seedVersion(admin, f)
      const job = await insertJob(admin, f, v)
      const store = new PostgresIntegrationLibraryDeletion(
        asRole(admin, 'farm_integration_jobs'),
      )
      const [clock] = await admin<{ now: number }[]>`
        SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS now`
      expect(Number.isFinite(clock!.now)).toBe(true)
      const input = {
        farmId: f.farm,
        itemId: v.item,
        versionId: v.id,
        appId: f.app,
        now: clock!.now,
      }
      expect(await store.softDelete(input)).toBe('in-use')
      const audits = () =>
        admin`SELECT outcome, resource_id, occurred_at, details FROM farm.integration_audit
        WHERE app_id = ${f.app}::uuid AND action = 'library.changed'`
      expect(await audits()).toHaveLength(0)
      await addEnvelope(admin, f, job.id, { status: 'completed' })
      expect(await store.softDelete(input)).toBe('deleted')
      const [deleted] = await admin<{ deleted_at: string }[]>`
        SELECT deleted_at FROM farm.library_versions WHERE id = ${v.id}::uuid`
      expect(Number(deleted!.deleted_at)).toBe(clock!.now)
      expect(await audits()).toEqual([
        {
          outcome: 'succeeded',
          resource_id: v.id,
          occurred_at: String(clock!.now),
          details: {
            operation: 'version.deleted',
            versionId: v.id,
            itemId: v.item,
          },
        },
      ])
      expect(await store.softDelete(input)).toBe('not-found')
    })

    it('grants: retention may call the predicates, other roles may not', async () => {
      const f = await seedFarm(admin)
      const v = await seedVersion(admin, f)
      await insertJob(admin, f, v, { held: true })
      await admin.begin(async (tx) => {
        await tx.unsafe('SET LOCAL ROLE farm_library_retention')
        const [row] =
          await tx`SELECT farm.library_version_in_use(${v.id}::uuid, ${f.farm}::uuid, ${v.sha256}) AS a,
        farm.library_sha256_in_use(${f.farm}::uuid, ${v.sha256}) AS b`
        expect(row).toEqual({ a: true, b: true })
      })
      for (const role of ['farm_library', 'farm_integration_jobs']) {
        const denied = await admin
          .begin(async (tx) => {
            await tx.unsafe(`SET LOCAL ROLE ${role}`)
            await tx`SELECT farm.library_version_in_use(${v.id}::uuid, ${f.farm}::uuid, ${v.sha256})`
          })
          .catch((error: unknown) => error)
        expect(denied, role).toMatchObject({ code: '42501' })
      }
      // The farm library's own soft delete hits the same guard.
      const session = await admin
        .begin(async (tx) => {
          await tx.unsafe('SET LOCAL ROLE farm_library')
          await tx`UPDATE farm.library_versions SET deleted_at = 5 WHERE id = ${v.id}::uuid`
        })
        .catch((error: unknown) => error)
      expect(isLibraryVersionInUse(session)).toBe(true)
    })

    it('retention keeps protected versions and files, then trims and purges once released', async () => {
      const f = await seedFarm(admin)
      await admin`INSERT INTO farm.library_settings (farm_id, storage_mode, quota_bytes, retention_days, keep_versions, updated_by, updated_at)
      VALUES (${f.farm}::uuid, 'server', 1000000, 1, 1, ${owner}, 1)`
      // Two versions of one item: keep-newest-1 trims the older one.
      const older = await seedVersion(admin, f)
      const newerId = randomUUID()
      await admin`INSERT INTO farm.library_versions (id, farm_id, item_id, version_number, sha256, size_bytes, storage_location, original_name, kind, uploaded_by, created_at)
      VALUES (${newerId}::uuid, ${f.farm}::uuid, ${older.item}::uuid, 2, ${older.sha256}, 64, 'server', 'bracket.gcode', 'gcode', ${owner}, 2)`
      const job = await insertJob(admin, f, older)

      // A legacy version deleted before 0134 whose file an active job still uses.
      const legacy = await seedVersion(admin, f)
      const legacyJob = await insertJob(admin, f, legacy)
      await asReplica(
        admin,
        (tx) =>
          tx`UPDATE farm.library_versions SET deleted_at = 1 WHERE id = ${legacy.id}::uuid`,
      )

      const removed: string[] = []
      const blobs = {
        list: async () => [],
        remove: async (sha256: string) => (removed.push(sha256), true),
      } as unknown as BlobStore
      const now = 10 * DAY
      const run = () =>
        runLibraryRetention(
          { sql: admin, blobs, clock: () => now },
          { batchSize: 1000, graceMs: 0 },
        )
      const deletedAt = async (id: string) =>
        (
          await admin<{ d: string | null }[]>`
          SELECT deleted_at AS d FROM farm.library_versions WHERE id = ${id}::uuid`
        )[0]!.d
      const purged = async (sha256: string) =>
        (
          await admin<{ p: string | null }[]>`
          SELECT purged_at AS p FROM farm.library_blobs WHERE farm_id = ${f.farm}::uuid AND sha256 = ${sha256}`
        )[0]!.p

      const first = await run()
      expect(first.failed).toBe(0)
      expect(await deletedAt(older.id)).toBeNull()
      expect(await purged(legacy.sha256)).toBeNull()
      expect(removed).not.toContain(legacy.sha256)

      await addEnvelope(admin, f, job.id, { status: 'completed' })
      await addEnvelope(admin, f, legacyJob.id, { status: 'cancelled' })
      const second = await run()
      expect(second.failed).toBe(0)
      expect(await deletedAt(older.id)).not.toBeNull()
      expect(await purged(legacy.sha256)).not.toBeNull()
      expect(removed).toContain(legacy.sha256)
    })

    it('down removes only 0134 objects and keeps rows and earlier guards', async () => {
      const f = await seedFarm(admin)
      const v = await seedVersion(admin, f)
      const job = await insertJob(admin, f, v)
      const catalog = await loadMigrationCatalog()
      for (const id of [
        '0136_library_replay_envelope_kind',
        '0135_library_version_client_references',
      ]) {
        await runMigrations(admin, catalog, {
          kind: 'down',
          expectedLastId: id,
        })
      }
      await runMigrations(admin, catalog, {
        kind: 'down',
        expectedLastId: LAST,
      })
      try {
        const objects = await admin`
        SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'farm' AND p.proname IN ('library_job_unresolved', 'library_version_in_use',
          'library_sha256_in_use', 'library_version_use_guard', 'integration_job_library_ref_guard')
        UNION ALL SELECT tgname FROM pg_trigger WHERE tgname IN ('library_version_use_guard', 'integration_job_library_ref_guard')`
        expect(objects).toEqual([])
        const kept = await admin`
        SELECT tgname FROM pg_trigger WHERE tgname IN ('library_version_guard', 'integration_library_version_created') ORDER BY tgname`
        expect(kept.map((row) => row.tgname)).toEqual([
          'integration_library_version_created',
          'library_version_guard',
        ])
        expect(
          await admin`SELECT 1 FROM farm.integration_jobs WHERE id = ${job.id}::uuid`,
        ).toHaveLength(1)
        const [grant] = await admin<{ allowed: boolean }[]>`
        SELECT has_column_privilege('farm_integration_jobs', 'farm.library_versions', 'deleted_at', 'UPDATE') AS allowed`
        expect(grant!.allowed).toBe(false)
      } finally {
        await runMigrations(admin, catalog, { kind: 'up' })
      }
      expect(await inUse(admin, v, f)).toBe(true)
    })
  },
)
