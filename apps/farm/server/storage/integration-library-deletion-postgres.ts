import type { Sql } from 'postgres'
import type {
  LibraryVersionDeletion,
  LibraryVersionDeletionStore,
} from '../services/integration-library-deletion.ts'
import {
  isLibraryVersionInUse,
  softDeleteLibraryVersion,
} from '../utils/library/version-delete.ts'

/**
 * Version soft delete for the integration role, through the same SQL write as
 * the farm library. The audit entry is the app's (`farm.integration_audit`,
 * actor `app`) on the same transaction: an app is never recorded as an account.
 */
export class PostgresIntegrationLibraryDeletion implements LibraryVersionDeletionStore {
  private readonly sql: Sql
  constructor(sql: Sql) {
    this.sql = sql
  }

  async farmOf(versionId: string) {
    const rows = await this.sql<{ farmId: string }[]>`
      SELECT farm_id::text AS "farmId" FROM farm.library_versions
      WHERE id = ${versionId}::uuid AND deleted_at IS NULL`
    return rows[0]?.farmId ?? null
  }

  async softDelete(input: {
    farmId: string
    itemId: string
    versionId: string
    appId: string
    now: number
  }): Promise<LibraryVersionDeletion> {
    try {
      const deleted = await this.sql.begin(async (tx) => {
        await tx`SET LOCAL statement_timeout = '2000ms'`
        await tx`SET LOCAL lock_timeout = '1000ms'`
        return softDeleteLibraryVersion(tx as unknown as Sql, {
          farmId: input.farmId,
          expectedItemId: input.itemId,
          versionId: input.versionId,
          now: input.now,
          audit: (scoped, version) =>
            scoped`
              INSERT INTO farm.integration_audit (farm_id, app_id, printer_assignment_id, actor_kind, actor_id, action, resource_type, resource_id, outcome, occurred_at, details)
              VALUES (${input.farmId}::uuid, ${input.appId}::uuid, NULL, 'app', ${input.appId}, 'library.changed', 'library', ${version.id}, 'succeeded', ${input.now}, ${scoped.json(
                {
                  operation: 'version.deleted',
                  versionId: version.id,
                  itemId: version.itemId,
                },
              )})`,
        })
      })
      return deleted ? 'deleted' : 'not-found'
    } catch (error) {
      // The transaction rolled back; only the guard's exact refusal is a conflict.
      if (isLibraryVersionInUse(error)) return 'in-use'
      throw error
    }
  }
}
