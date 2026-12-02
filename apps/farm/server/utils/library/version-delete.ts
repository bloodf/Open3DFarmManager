import type { Sql } from 'postgres'

/** The version a soft delete marked, as the audit entry records it. */
export interface DeletedLibraryVersion {
  id: string
  itemId: string
  deletedAt: number
}

/**
 * The one soft-delete write of a library version, shared by the farm library
 * (session) and the integration API (app). Marks a live version of the farm
 * deleted and writes the caller's audit entry on the same transaction. File
 * bytes are never touched: retention purges them after the retention window.
 * Integration callers also bind the write to the expected item; session
 * callers omit that constraint.
 *
 * Migration 0134 refuses the mark while an unresolved job uses the version.
 * That refusal aborts the transaction, so it is never caught here: callers
 * classify it with `isLibraryVersionInUse` only after the transaction rolled
 * back.
 */
export async function softDeleteLibraryVersion(
  tx: Sql,
  input: {
    farmId: string
    versionId: string
    expectedItemId?: string
    now: number
    audit: (tx: Sql, version: DeletedLibraryVersion) => Promise<unknown>
  },
): Promise<DeletedLibraryVersion | null> {
  const rows = await tx<
    DeletedLibraryVersion[]
  >`UPDATE farm.library_versions SET deleted_at=${input.now} WHERE id=${input.versionId}::uuid AND farm_id=${input.farmId}::uuid AND (${input.expectedItemId ?? null}::uuid IS NULL OR item_id=${input.expectedItemId ?? null}::uuid) AND deleted_at IS NULL RETURNING id, item_id AS "itemId", deleted_at::float8 AS "deletedAt"`
  const version = rows[0]
  if (!version) return null
  await input.audit(tx, version)
  return version
}

/**
 * True only for the exact refusal of migration 0134's guard (SQLSTATE 23514 on
 * constraint library_version_in_use). Every other database error stays a
 * storage failure.
 */
export function isLibraryVersionInUse(error: unknown) {
  if (!error || typeof error !== 'object') return false
  const { code, constraint_name: constraint } = error as {
    code?: unknown
    constraint_name?: unknown
  }
  return code === '23514' && constraint === 'library_version_in_use'
}
