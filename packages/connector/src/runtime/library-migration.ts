import {
  MAX_LIBRARY_LIST_ENTRIES,
  migrationDestination,
  planMigration,
  type LibraryMigrationDirectionValue,
  type LibraryMigrationOutcomeValue,
  type LibraryMigrationVersionValue,
  type MigrationStayReason,
} from '../../../farm-protocol/src/library-storage.ts'
import {
  LibraryStoreError,
  type LibraryStore,
  type VersionMeta,
} from './library-store.ts'

/**
 * Library mode switch (#446), run on the Connector over the existing session.
 * The result lists every version with where its file really is afterwards: a
 * version that could not move stays put and says why. Nothing is retried
 * automatically; a transfer that ends without confirmation leaves the source
 * copy in place.
 */
export interface LibraryTransferPort {
  /** Server to Connector: the file's bytes, fetched over the session. */
  pull(sha256: string, sizeBytes: number): Promise<AsyncIterable<Uint8Array>>
  /** Connector to server: resolves only once the server stored the bytes and verified the hash. */
  push(
    sha256: string,
    sizeBytes: number,
    source: AsyncIterable<Uint8Array>,
  ): Promise<void>
}

function toMeta(v: LibraryMigrationVersionValue): VersionMeta {
  return {
    version_id: v.version_id,
    item_id: v.item_id,
    version_number: v.version_number,
    name: v.name,
    kind: v.kind,
    created_at: v.created_at,
    ...(v.thumbnail === undefined ? {} : { thumbnail: v.thumbnail }),
  }
}

const STORE_REASON: Partial<Record<string, MigrationStayReason>> = {
  'disk-full': 'disk-full',
  'quota-exceeded': 'quota-exceeded',
  'hash-mismatch': 'hash-mismatch',
  'not-found': 'not-found',
}

function reasonOf(error: unknown, fallback: MigrationStayReason) {
  return error instanceof LibraryStoreError
    ? (STORE_REASON[error.code] ?? fallback)
    : fallback
}

/** A copy that fails early leaves its source unread: close the file or socket behind it. */
function close(source: AsyncIterable<Uint8Array>) {
  ;(source as { destroy?: () => void }).destroy?.()
}

/**
 * Releasing a hash drops its file and every row that names it, so it is done
 * only when one listing proves all those rows (removed and missing ones too)
 * belong to this move. A listing at the cap may be truncated and proves nothing.
 * When the proof or the cleanup fails, whatever is left stays: nothing else is
 * relied on to remove it, and the transfer is never repeated.
 *
 * List-then-release is not atomic: a version linked to the same hash in between
 * would be dropped with it. The production path is not wired yet (its push is a
 * placeholder that always fails); close that window before wiring it.
 */
async function releaseIfUnshared(
  store: LibraryStore,
  move: ReturnType<typeof planMigration>['moves'][number],
): Promise<void> {
  const rows = await store.list()
  if (rows.length >= MAX_LIBRARY_LIST_ENTRIES) return
  const moving = new Set(move.versions.map((v) => v.version_id))
  if (rows.some((r) => r.sha256 === move.sha256 && !moving.has(r.version_id)))
    return
  await store.release([move.sha256])
}

export async function migrateLibrary(input: {
  direction: LibraryMigrationDirectionValue
  versions: readonly LibraryMigrationVersionValue[]
  store: LibraryStore
  transfer: LibraryTransferPort
}): Promise<LibraryMigrationOutcomeValue[]> {
  const { direction, store, transfer } = input
  const destination = migrationDestination(direction)
  const source = destination === 'connector' ? 'server' : 'connector'
  const plan = planMigration(direction, input.versions)
  const outcomes: LibraryMigrationOutcomeValue[] = [...plan.settled]
  const settle = (
    versions: readonly LibraryMigrationVersionValue[],
    result: { moved: true } | { moved: false; reason: MigrationStayReason },
  ) => {
    for (const v of versions)
      outcomes.push(
        result.moved
          ? {
              version_id: v.version_id,
              sha256: v.sha256,
              location: destination,
              outcome: 'moved',
            }
          : {
              version_id: v.version_id,
              sha256: v.sha256,
              location: source,
              outcome: 'stays',
              reason: result.reason,
            },
      )
  }

  // Deduplicated by hash: one transfer however many versions share the bytes.
  for (const move of plan.moves) {
    try {
      if (destination === 'connector') {
        const bytes = await transfer.pull(move.sha256, move.sizeBytes)
        // Hash and size are verified on write; a mismatch leaves nothing behind.
        try {
          await store.put(bytes, {
            expectedSha256: move.sha256,
            expectedSize: move.sizeBytes,
          })
        } finally {
          close(bytes)
        }
        // One file, one row per version that uses it.
        let linked = 0
        try {
          for (const v of move.versions) {
            await store.link(v.sha256, toMeta(v), v.pinned)
            linked++
          }
        } catch (error) {
          // Versions already listed did move, unless the file itself is gone.
          const kept = await store.has(move.sha256).catch(() => false)
          const moved = kept ? linked : 0
          settle(move.versions.slice(0, moved), { moved: true })
          settle(move.versions.slice(moved), {
            moved: false,
            reason: reasonOf(error, 'refused'),
          })
          continue
        }
        settle(move.versions, { moved: true })
      } else {
        const file = await store.readVerified(move.sha256)
        try {
          await transfer.push(move.sha256, file.size, file.stream)
        } catch {
          // No confirmation: the file may or may not be on the server. Keep ours, never resend on its own.
          settle(move.versions, { moved: false, reason: 'transfer-uncertain' })
          continue
        } finally {
          close(file.stream)
        }
        // The server confirmed the copy: the outcome is `moved` whatever the cleanup below does.
        await releaseIfUnshared(store, move).catch(() => undefined)
        settle(move.versions, { moved: true })
      }
    } catch (error) {
      settle(move.versions, {
        moved: false,
        reason: reasonOf(error, 'refused'),
      })
    }
  }
  return outcomes
}
