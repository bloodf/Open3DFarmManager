import type { IntegrationPrincipal } from '../utils/integration-auth.ts'
import { uuidPattern } from '../utils/integration-auth.ts'

export type LibraryDeletionProblem =
  | 'invalid-request'
  | 'insufficient-scope'
  | 'not-found'
  | 'library-version-in-use'
  | 'service-unavailable'

export type LibraryDeletionResult =
  { ok: true } | { ok: false; problem: LibraryDeletionProblem }

/** What one soft delete did. Storage failures are thrown, never returned. */
export type LibraryVersionDeletion = 'deleted' | 'not-found' | 'in-use'

export interface LibraryVersionDeletionStore {
  /** Farm of a version that is not deleted, or null. */
  farmOf(versionId: string): Promise<string | null>
  /**
   * Soft-deletes the live version of the farm and writes the app audit entry in
   * the same transaction. `in-use` only after that transaction rolled back on
   * the database guard's exact refusal.
   */
  softDelete(input: {
    farmId: string
    itemId: string
    versionId: string
    appId: string
    now: number
  }): Promise<LibraryVersionDeletion>
}

const fail = (problem: LibraryDeletionProblem): LibraryDeletionResult => ({
  ok: false,
  problem,
})

/** A grant of the farm itself, not limited to one printer, carrying `library:write`. */
function farmWideWrite(principal: IntegrationPrincipal, farmId: string) {
  return principal.grants.some(
    (grant) =>
      grant.farmId === farmId &&
      grant.printerAssignmentId === null &&
      grant.scopes.includes('library:write'),
  )
}

/**
 * DELETE /library/items/{itemId}/versions/{versionId}: a soft delete of one version under a
 * farm-wide `library:write` grant. No file, copy, print or Connector command:
 * retention purges the bytes after the farm's retention window. A version an
 * unresolved print job uses is refused by the database guard (migration 0134).
 * A version of another farm, behind a printer-only grant, unknown or already
 * deleted is not found.
 */
export class IntegrationLibraryDeletionService {
  private readonly store: LibraryVersionDeletionStore
  private readonly now: () => number

  constructor(
    store: LibraryVersionDeletionStore,
    now: () => number = Date.now,
  ) {
    this.store = store
    this.now = now
  }

  async delete(
    principal: IntegrationPrincipal,
    itemId: string,
    versionId: string,
  ): Promise<LibraryDeletionResult> {
    if (!principal.scopes.includes('library:write'))
      return fail('insufficient-scope')
    if (!uuidPattern.test(itemId) || !uuidPattern.test(versionId))
      return fail('invalid-request')
    try {
      const farmId = await this.store.farmOf(versionId)
      if (!farmId || !farmWideWrite(principal, farmId)) return fail('not-found')
      const outcome = await this.store.softDelete({
        farmId,
        itemId,
        versionId,
        appId: principal.appId,
        now: this.now(),
      })
      if (outcome === 'deleted') return { ok: true }
      return fail(outcome === 'in-use' ? 'library-version-in-use' : 'not-found')
    } catch {
      return fail('service-unavailable')
    }
  }
}
