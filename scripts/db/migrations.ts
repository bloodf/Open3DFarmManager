import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import type { Sql } from 'postgres'
import {
  validateMigrationHistoryChecksum,
  validateMigrationSafety,
  type MigrationSource,
} from './migration-rules.ts'

export function migrationCatalog(
  sources: readonly { name: string; sql: string }[],
) {
  const pairs = new Map<string, { up?: string; down?: string }>()
  for (const source of sources) {
    const match = /^(\d{4}_[a-z][a-z0-9_]*)\.(up|down)\.sql$/.exec(source.name)
    const id = match?.[1]
    const direction = match?.[2]
    if (
      !id ||
      (direction !== 'up' && direction !== 'down') ||
      !source.sql.trim()
    )
      throw new Error('Invalid migration source')
    const pair = pairs.get(id) ?? {}
    if (pair[direction] !== undefined)
      throw new Error('Duplicate migration source')
    pair[direction] = source.sql
    pairs.set(id, pair)
  }
  return [...pairs]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, pair], index) => {
      if (
        Number(id.slice(0, 4)) !== index + 1 ||
        pair.up === undefined ||
        pair.down === undefined
      )
        throw new Error(
          'Migrations must be contiguous paired files starting at 0001',
        )
      return Object.freeze({
        id,
        up: pair.up,
        down: pair.down,
        checksum: createHash('sha256')
          .update(JSON.stringify([id, pair.up, pair.down]))
          .digest('hex'),
      })
    })
}

export async function loadMigrationCatalog(
  directory = new URL('../../infra/db/migrations/', import.meta.url),
) {
  const entries = await readdir(directory, { withFileTypes: true })
  if (entries.some((entry) => !entry.isFile()))
    throw new Error('Migration directory must contain regular SQL files only')
  const sources: MigrationSource[] = await Promise.all(
    entries.map(async (entry) => ({
      name: entry.name,
      sql: await readFile(new URL(entry.name, directory), 'utf8'),
    })),
  )
  validateMigrationSafety(sources)
  return migrationCatalog(sources)
}

/** Catalog prefix ending at one specific migration, so later migrations cannot change a pinned acceptance fixture. */
export function catalogThrough(
  catalog: ReturnType<typeof migrationCatalog>,
  lastId: string,
) {
  const index = catalog.findIndex((entry) => entry.id === lastId)
  if (index < 0)
    throw new Error('Migration ' + lastId + ' is not in the catalog')
  return catalog.slice(0, index + 1)
}

export function validateMigrationHistory(
  catalog: ReturnType<typeof migrationCatalog>,
  input: unknown,
) {
  if (!Array.isArray(input)) throw new Error('Invalid migration history')
  for (const [index, row] of input.entries()) {
    if (
      typeof row !== 'object' ||
      row === null ||
      Object.keys(row).sort().join(',') !== 'checksum,id,position'
    )
      throw new Error('Invalid migration history')
    const migration = catalog[index]
    if (row.position !== index + 1 || !migration || row.id !== migration.id)
      throw new Error('Migration history does not match the local catalog')
    validateMigrationHistoryChecksum(
      migration.id,
      row.checksum,
      migration.checksum,
    )
  }
  return input.length
}

export type MigrationAction =
  { kind: 'up' } | { kind: 'down'; expectedLastId: string }

const LIBRARY_UPGRADE_ID = '0080_integration_library_api'
const PRINT_LIBRARY_ID = '0056_print_library'
const SHIPPED_PRINT_LIBRARY_DOWN_SHA256 =
  '55c12de42594c5e9be6062c1905a430fefc84cbbbb167fb03c4e43e5e06877b0'
const RETENTION_ID = '0090_review_601_retention'
const SHIPPED_RETENTION_DOWN_SHA256 =
  '4718704b51280aee8d4312a136c7b376d5b4569ab1ae7b38de209cf97c3f95e1'
const RETENTION_CLOCK_DECLARATION =
  '  now_ms bigint := floor(extract(epoch FROM pg_catalog.clock_timestamp()) * 1000)::bigint;'

// Shipped 0080 matches pg_get_constraintdef text that contains IN.
// PostgreSQL stores that IN-list as "= ANY", so the drop misses the
// auto-named check and ADD of the same name fails. The catalog checksum
// stays the shipped file.
const SHIPPED_CONSTRAINT_LOOKUPS = [
  '%required_scope IN%',
  '%action IN%',
  '%resource_type IN%',
] as const

export function executableMigrationSql(
  migration: { id: string; up: string; down: string },
  direction: 'up' | 'down',
): string {
  const sql = direction === 'up' ? migration.up : migration.down
  if (migration.id === PRINT_LIBRARY_ID && direction === 'down') {
    if (
      createHash('sha256').update(sql).digest('hex') !==
      SHIPPED_PRINT_LIBRARY_DOWN_SHA256
    )
      throw new Error(`Shipped ${PRINT_LIBRARY_ID} down SQL changed`)
    // 0135 retains references on rollback. Only an empty retained table may
    // be removed before its 0056 parent; lock it against concurrent inserts.
    return `DO $$
BEGIN
  IF to_regclass('farm.library_version_client_references') IS NOT NULL THEN
    LOCK TABLE farm.library_version_client_references IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM farm.library_version_client_references) THEN
      RAISE EXCEPTION 'Print library rollback refused: client references retained';
    END IF;
    DROP TABLE farm.library_version_client_references;
  END IF;
END
$$;
${sql}`
  }
  if (migration.id === RETENTION_ID && direction === 'down') {
    if (
      createHash('sha256').update(sql).digest('hex') !==
      SHIPPED_RETENTION_DOWN_SHA256
    )
      throw new Error(`Shipped ${RETENTION_ID} down SQL changed`)
    // The shipped rollback uses network_deleted without declaring it.
    return sql.replace(
      RETENTION_CLOCK_DECLARATION,
      `${RETENTION_CLOCK_DECLARATION}\n  network_deleted integer;`,
    )
  }
  if (migration.id !== LIBRARY_UPGRADE_ID || direction !== 'up') return sql
  let next = sql
  for (const pattern of SHIPPED_CONSTRAINT_LOOKUPS) {
    const needle = `pg_get_constraintdef(c.oid) LIKE '${pattern}'`
    const anyPattern = pattern.replace(' IN%', ' = ANY%')
    const replacement = `pg_get_constraintdef(c.oid) LIKE ANY (ARRAY['${pattern}','${anyPattern}'])`
    if (!next.includes(needle))
      throw new Error(
        `Shipped ${LIBRARY_UPGRADE_ID} constraint lookup changed: ${pattern}`,
      )
    next = next.replaceAll(needle, replacement)
  }
  return next
}

/** Trusted, reviewed local SQL only; not a SQL sandbox or production startup hook. */
export async function runMigrations(
  sql: Sql,
  catalog: ReturnType<typeof migrationCatalog>,
  action: MigrationAction,
) {
  // Snapshot, validate safety, and recompute digests before waiting for a database lock.
  const rawSources: MigrationSource[] = catalog.flatMap((entry) => [
    { name: `${entry.id}.up.sql`, sql: entry.up },
    { name: `${entry.id}.down.sql`, sql: entry.down },
  ])
  validateMigrationSafety(rawSources)
  const checked = migrationCatalog(rawSources)
  return sql.begin(async (tx) => {
    // Concurrent runners queue on the advisory lock (bounded by statement_timeout);
    // DDL lock waits keep the short limit.
    await tx`SET LOCAL lock_timeout = 0`
    await tx`SET LOCAL statement_timeout = '30000ms'`
    await tx`SELECT pg_advisory_xact_lock(1870033, 1)`
    await tx`SET LOCAL lock_timeout = '5000ms'`
    await tx`CREATE TABLE IF NOT EXISTS public.open3dfarm_migrations (
      position integer PRIMARY KEY CHECK (position > 0),
      id text UNIQUE NOT NULL,
      checksum text NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$')
    )`
    const history =
      await tx`SELECT position, id, checksum FROM public.open3dfarm_migrations ORDER BY position`
    const applied = validateMigrationHistory(checked, [...history])
    const changed: string[] = []
    if (action.kind === 'down') {
      const last = checked[applied - 1]
      if (!last || last.id !== action.expectedLastId)
        throw new Error('Rollback requires the exact last applied migration ID')
      await tx.unsafe(executableMigrationSql(last, 'down')).simple()
      await tx`DELETE FROM public.open3dfarm_migrations WHERE position = ${applied}`
      changed.push(last.id)
    } else {
      for (let index = applied; index < checked.length; index++) {
        const migration = checked[index]
        if (!migration) throw new Error('Missing migration')
        await tx.unsafe(executableMigrationSql(migration, 'up')).simple()
        await tx`INSERT INTO public.open3dfarm_migrations (position, id, checksum) VALUES (${index + 1}, ${migration.id}, ${migration.checksum})`
        changed.push(migration.id)
      }
    }
    return changed
  })
}
