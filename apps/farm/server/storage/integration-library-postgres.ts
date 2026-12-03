import { Readable } from 'node:stream'
import type { Sql } from 'postgres'
import {
  LibraryBusy,
  LibraryQuotaExceeded,
  libraryContentIdentity,
  type IntegrationItemMetadataStore,
  type IntegrationLibraryStore,
  type IntegrationLibraryUploads,
  type LibraryAudit,
  type LibraryContentIdentity,
  type LibraryContentMatch,
  type LibraryItemView,
  type LibraryVersionView,
  type NewLibraryVersion,
  type LibraryFile,
  type LibraryThumbnailRecord,
  type LibraryVersionPageQuery,
  type ResolvedLibraryVersion,
} from '../services/integration-library.ts'
import { MAX_THUMBNAIL_BASE64_CHARS } from '../../../../packages/shared/src/print-file/schema.ts'
import {
  checkQuota,
  defaultQuotaBytes,
  quotaBasis,
  type StorageMode,
} from '../utils/library/quota.ts'
import {
  readItemMetadata,
  updateItemMetadata,
} from '../utils/library/item-metadata.ts'
import { lockLibraryBlob } from '../utils/library/retention.ts'
import { LIBRARY_RELAY_MAX_READ } from '../../../../packages/farm-protocol/src/library-relay.ts'

const versionColumns = (sql: Sql) =>
  sql`v.id::text AS "id", v.item_id::text AS "itemId", v.version_number AS "versionNumber", v.sha256, v.size_bytes::float8 AS "sizeBytes", v.storage_location AS "storageLocation", v.original_name AS "originalName", v.kind, v.metadata->>'resinProfile' AS "resinProfile", v.plate_count AS "plateCount", v.created_at::float8 AS "createdAt"`

/** A value as jsonb stores it: no undefined, functions or dates. */
type StoredJson =
  | null
  | string
  | number
  | boolean
  | StoredJson[]
  | { [key: string]: StoredJson }

/**
 * Version metadata as stored: the validated ingest metadata projected to plain
 * JSON (optional fields left out), with the resin profile under its existing
 * key.
 */
function storedMetadata(version: NewLibraryVersion): {
  [key: string]: StoredJson
} {
  const metadata: { [key: string]: StoredJson } =
    version.metadata === undefined
      ? {}
      : JSON.parse(JSON.stringify(version.metadata))
  return version.resinProfile === undefined
    ? metadata
    : { ...metadata, resinProfile: version.resinProfile }
}

interface VersionRow extends LibraryVersionView {
  farmId: string
  title: string
}

function asMode(value: string): StorageMode {
  return value === 'server' ? 'server' : 'connector'
}

/** The public version view of a row selected with `versionColumns`. */
function versionView(row: LibraryVersionView): LibraryVersionView {
  return {
    id: row.id,
    itemId: row.itemId,
    versionNumber: row.versionNumber,
    sha256: row.sha256,
    sizeBytes: row.sizeBytes,
    storageLocation: asMode(row.storageLocation),
    originalName: row.originalName,
    kind: row.resinProfile == null ? row.kind : 'resin',
    ...(row.resinProfile == null ? {} : { resinProfile: row.resinProfile }),
    plateCount: row.plateCount,
    createdAt: row.createdAt,
  }
}

/**
 * The same quota the farm library applies. Bytes already kept at that location
 * never count again; a purged record does, because its file comes back.
 */
async function fitsQuota(sql: Sql, file: LibraryFile) {
  const kept = await sql`
    SELECT 1 FROM farm.library_blobs
    WHERE farm_id = ${file.farmId}::uuid AND sha256 = ${file.sha256} AND storage_location = ${file.mode}
      AND agent_id IS NOT DISTINCT FROM ${file.agentId}::uuid AND purged_at IS NULL`
  if (kept.length > 0) return true
  const settings = await sql<{ quotaBytes: number }[]>`
    SELECT quota_bytes::float8 AS "quotaBytes" FROM farm.library_settings WHERE farm_id = ${file.farmId}::uuid`
  const basis = await quotaBasis(
    sql,
    file.farmId,
    file.mode,
    file.agentId ?? undefined,
    settings[0]?.quotaBytes ?? defaultQuotaBytes(),
  )
  return !basis || checkQuota(file.mode, basis, file.sizeBytes).ok
}

/** Transaction lock: the one every upload of a farm takes before its quota check. */
function lockLibraryFarm(tx: Sql, farmId: string) {
  return tx`SELECT pg_advisory_xact_lock(hashtextextended(${'library:' + farmId}, 0))`
}

/** Files recorded on one Connector. */
function keptOn(tx: Sql, farmId: string, agentId: string) {
  return tx<{ sha256: string; sizeBytes: number }[]>`
    SELECT sha256, size_bytes::float8 AS "sizeBytes" FROM farm.library_blobs
    WHERE farm_id = ${farmId}::uuid AND storage_location = 'connector'
      AND agent_id = ${agentId}::uuid AND purged_at IS NULL`
}

/** Records a stored file, or revives the record retention marked purged. */
function keepBlob(sql: Sql, file: LibraryFile, createdAt: number) {
  return sql`
    INSERT INTO farm.library_blobs (farm_id, sha256, size_bytes, storage_location, agent_id, created_at)
    VALUES (${file.farmId}::uuid, ${file.sha256}, ${file.sizeBytes}, ${file.mode}, ${file.agentId}, ${createdAt})
    ON CONFLICT (farm_id, sha256, storage_location, location_agent_id) DO UPDATE SET purged_at = NULL`
}

interface ContentRow extends VersionRow {
  agentId: string | null
}

/**
 * The oldest live version of an unarchived item in the farm with this
 * content identity, whatever its item's latest version is and whether or not
 * its file was purged. One indexed row: never a page or a scan of hashes.
 */
async function findContent(
  sql: Sql,
  identity: LibraryContentIdentity,
): Promise<ContentRow | null> {
  const { format } = identity
  // Resin versions are stored as 3MF; the immutable profile in version
  // metadata and the original name's format identify them.
  const formatMatches =
    format.kind === 'resin'
      ? sql`v.metadata->>'resinProfile' = ${format.resinProfile}
          AND length(v.original_name) > ${format.extension.length}::int
          AND lower(right(v.original_name, ${format.extension.length}::int)) = ${format.extension}`
      : sql`v.kind = ${format.kind} AND v.metadata->>'resinProfile' IS NULL`
  const rows = await sql<ContentRow[]>`
    SELECT i.farm_id::text AS "farmId", i.title, v.agent_id::text AS "agentId", ${versionColumns(sql)}
    FROM farm.library_versions v
    JOIN farm.library_items i ON i.id = v.item_id AND i.farm_id = v.farm_id
    WHERE v.farm_id = ${identity.farmId}::uuid AND i.archived = false AND v.deleted_at IS NULL
      AND v.sha256 = ${identity.sha256} AND v.storage_location = ${identity.storageLocation}
      AND ${formatMatches}
    ORDER BY v.created_at, v.version_number, v.id
    LIMIT 1`
  return rows[0] ?? null
}

/** Where a matched version keeps its file: its own location and Connector. */
function fileOfRow(row: ContentRow): LibraryFile {
  return {
    farmId: row.farmId,
    sha256: row.sha256,
    sizeBytes: row.sizeBytes,
    mode: asMode(row.storageLocation),
    agentId: row.agentId,
  }
}

/** A matched row as the service sees it. */
function contentMatch(row: ContentRow, mode: StorageMode): LibraryContentMatch {
  return {
    item: {
      id: row.itemId,
      farmId: row.farmId,
      title: row.title,
      storageMode: mode,
    },
    version: versionView(row),
    file: fileOfRow(row),
  }
}

function fileOf(version: NewLibraryVersion): LibraryFile {
  return {
    farmId: version.farmId,
    sha256: version.sha256,
    sizeBytes: version.sizeBytes,
    mode: version.storageLocation,
    agentId: version.agentId,
  }
}

type UploadClient = { appId: string; reference?: string } | undefined

/**
 * Inside the upload's locked transaction: attaches the app's first reference
 * to the resolved version (an existing reference is kept) and returns the
 * app's reference after that. Private rows, separate from version metadata
 * and content identity. For a new version this runs before the version row
 * is inserted, so its creation event sees the reference; the version key is
 * checked at commit. A new version has no earlier reference to read.
 */
async function associateReference(
  tx: Sql,
  client: UploadClient,
  farmId: string,
  versionId: string,
  fresh: boolean,
): Promise<{ clientReference?: string }> {
  if (!client) return {}
  const { appId, reference } = client
  if (reference !== undefined)
    await tx`
      INSERT INTO farm.library_version_client_references (farm_id, app_id, version_id, client_reference)
      VALUES (${farmId}::uuid, ${appId}::uuid, ${versionId}::uuid, ${reference})
      ON CONFLICT (farm_id, app_id, version_id) DO NOTHING`
  if (fresh)
    return reference === undefined ? {} : { clientReference: reference }
  const rows = await tx<{ clientReference: string }[]>`
    SELECT client_reference AS "clientReference" FROM farm.library_version_client_references
    WHERE farm_id = ${farmId}::uuid AND app_id = ${appId}::uuid AND version_id = ${versionId}::uuid`
  const kept = rows[0]?.clientReference
  return kept === undefined ? {} : { clientReference: kept }
}

/** One app audit row, on the pool or inside a transaction. */
async function insertAuditRow(sql: Sql, entry: LibraryAudit, now: number) {
  await sql`
      INSERT INTO farm.integration_audit (farm_id, app_id, printer_assignment_id, actor_kind, actor_id, action, resource_type, resource_id, outcome, occurred_at, details)
      VALUES (${entry.farmId}::uuid, ${entry.appId}::uuid, NULL, 'app', ${entry.appId}, ${entry.action}, ${entry.resourceType}, ${entry.resourceId}, ${entry.outcome}, ${now}, ${sql.json(entry.details)})`
}

/**
 * Library rows for the integration role. `retain` writes the bytes through the
 * farm library runtime (blob store or Connector relay) before `addVersion`.
 */
export class PostgresIntegrationLibrary implements IntegrationLibraryStore {
  private readonly sql: Sql
  constructor(sql: Sql) {
    this.sql = sql
  }

  async getMode(farmId: string): Promise<StorageMode> {
    const rows = await this.sql<{ storageMode: string }[]>`
      SELECT storage_mode AS "storageMode" FROM farm.library_settings WHERE farm_id = ${farmId}::uuid`
    return asMode(rows[0]?.storageMode ?? 'connector')
  }

  async setMode(farmId: string, mode: StorageMode, now: number) {
    await this.sql.begin(async (tx) => {
      await lockLibraryFarm(tx as unknown as Sql, farmId)
      await tx`
        INSERT INTO farm.library_settings (farm_id, storage_mode, quota_bytes, retention_days, updated_by, updated_at)
        VALUES (${farmId}::uuid, ${mode}, ${defaultQuotaBytes()}, 30, 'integration', ${now})
        ON CONFLICT (farm_id) DO UPDATE SET storage_mode = EXCLUDED.storage_mode, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`
    })
  }

  async agentFor(farmId: string) {
    const rows = await this.sql<{ agentId: string }[]>`
      SELECT agent_id::text AS "agentId" FROM farm.printer_assignments
      WHERE farm_id = ${farmId}::uuid AND revoked_at IS NULL
      ORDER BY id LIMIT 1`
    return rows[0]?.agentId ?? null
  }

  private async modeOf(farmId: string) {
    return this.getMode(farmId)
  }

  private item(row: VersionRow, mode: StorageMode): LibraryItemView {
    return {
      id: row.itemId,
      farmId: row.farmId,
      title: row.title,
      storageMode: mode,
      latest: versionView(row),
    }
  }

  async list(
    farmId: string,
    after: { createdAt: number; id: string } | null,
    limit: number,
  ) {
    const mode = await this.modeOf(farmId)
    const rows = await this.sql<VersionRow[]>`
      SELECT i.farm_id::text AS "farmId", i.title, ${versionColumns(this.sql)}
      FROM farm.library_items i
      JOIN farm.library_versions v ON v.id = (
        SELECT id FROM farm.library_versions
        WHERE item_id = i.id AND deleted_at IS NULL
        ORDER BY version_number DESC LIMIT 1
      )
      WHERE i.farm_id = ${farmId}::uuid AND i.archived = false
        AND (${after?.createdAt ?? null}::float8 IS NULL OR v.created_at < ${after?.createdAt ?? null}
          OR (v.created_at = ${after?.createdAt ?? null} AND i.id::text < ${after?.id ?? null}))
      ORDER BY v.created_at DESC, i.id DESC
      LIMIT ${limit}`
    return rows.map((row) => this.item(row, mode))
  }

  async getItem(itemId: string) {
    const rows = await this.sql<VersionRow[]>`
      SELECT i.farm_id::text AS "farmId", i.title, ${versionColumns(this.sql)}
      FROM farm.library_items i
      JOIN farm.library_versions v ON v.id = (
        SELECT id FROM farm.library_versions
        WHERE item_id = i.id AND deleted_at IS NULL
        ORDER BY version_number DESC LIMIT 1
      )
      WHERE i.id = ${itemId}::uuid AND i.archived = false`
    const row = rows[0]
    if (!row) return null
    return this.item(row, await this.modeOf(row.farmId))
  }

  async version(versionId: string): Promise<ResolvedLibraryVersion | null> {
    const rows = await this.sql<
      {
        id: string
        farmId: string
        sha256: string
        sizeBytes: number
        originalName: string
        storageLocation: string
        plateCount: number
        resinProfile: string | null
        agentId: string | null
      }[]
    >`
      SELECT v.id::text AS "id", v.farm_id::text AS "farmId", v.sha256, v.size_bytes::float8 AS "sizeBytes",
        v.original_name AS "originalName", v.storage_location AS "storageLocation", v.plate_count AS "plateCount",
        v.metadata->>'resinProfile' AS "resinProfile", v.agent_id::text AS "agentId"
      FROM farm.library_versions v
      JOIN farm.library_blobs b ON b.farm_id = v.farm_id AND b.sha256 = v.sha256
        AND b.storage_location = v.storage_location AND b.location_agent_id = v.location_agent_id
      WHERE v.id = ${versionId}::uuid AND v.deleted_at IS NULL AND b.purged_at IS NULL`
    const row = rows[0]
    if (!row) return null
    return {
      id: row.id,
      farmId: row.farmId,
      sha256: row.sha256,
      sizeBytes: row.sizeBytes,
      displayName: row.originalName,
      ...(row.resinProfile === null ? {} : { resinProfile: row.resinProfile }),
      storageMode: asMode(row.storageLocation),
      ...(row.agentId === null ? {} : { agentId: row.agentId }),
      plateCount: row.plateCount,
    }
  }

  fits(file: LibraryFile) {
    return fitsQuota(this.sql, file)
  }

  /**
   * Copies a Connector-mode file to the Connector of the printer that will
   * print it, relayed from the Connector that holds the version. The server
   * keeps no bytes.
   */
  async placeOn(versionId: string, agentId: string) {
    const rows = await this.sql<
      {
        farmId: string
        sha256: string
        sizeBytes: number
        sourceAgentId: string | null
      }[]
    >`
      SELECT farm_id::text AS "farmId", sha256, size_bytes::float8 AS "sizeBytes", agent_id::text AS "sourceAgentId"
      FROM farm.library_versions WHERE id = ${versionId}::uuid AND deleted_at IS NULL`
    const row = rows[0]
    if (!row?.sourceAgentId || row.sourceAgentId === agentId) return 'ready'
    const { farmId, sha256, sizeBytes, sourceAgentId } = row
    const copy: LibraryFile = {
      farmId,
      sha256,
      sizeBytes,
      mode: 'connector',
      agentId,
    }
    // The Connector's last report and what was recorded on it at that moment.
    const before = await this.sql.begin(async (tx) => {
      await lockLibraryFarm(tx as unknown as Sql, farmId)
      return {
        basis: await quotaBasis(
          tx as unknown as Sql,
          farmId,
          'connector',
          agentId,
          0,
        ),
        kept: new Set(
          (await keptOn(tx as unknown as Sql, farmId, agentId)).map(
            (file) => file.sha256,
          ),
        ),
      }
    })
    if (before.kept.has(sha256)) return 'ready'
    const fits = (extraBytes: number) =>
      !before.basis ||
      checkQuota(
        'connector',
        {
          usedBytes: before.basis.usedBytes + extraBytes,
          quotaBytes: before.basis.quotaBytes,
        },
        sizeBytes,
      ).ok
    if (!fits(0)) return 'quota-exceeded'

    const { libraryRuntime } = await import('../utils/library/runtime.ts')
    const { relay } = await libraryRuntime()
    if (!relay) throw new Error('Library storage unavailable')
    async function* source() {
      for (let offset = 0; offset < sizeBytes;) {
        const part = await relay!.read({
          farmId,
          agentId: sourceAgentId,
          sha256,
          offset,
          length: Math.min(LIBRARY_RELAY_MAX_READ, sizeBytes - offset),
        })
        if (part.length === 0) throw new Error('Library file is truncated')
        offset += part.length
        yield part
      }
    }
    const write = async () => {
      const stored = await relay.put({
        farmId,
        agentId,
        body: source(),
        maxBytes: sizeBytes,
      })
      if (stored.sha256 !== sha256 || stored.size !== sizeBytes)
        throw new Error('Library storage unavailable')
      return stored
    }
    const stored = await write()
    // Checked again under the farm lock: files recorded while these bytes moved
    // are not in the report yet, so concurrent copies are added to it here. The
    // earlier report is used because a newer one may already count this file.
    return this.sql.begin(async (tx) => {
      await lockLibraryFarm(tx as unknown as Sql, farmId)
      await lockLibraryBlob(tx as unknown as Sql, sha256)
      const kept = await keptOn(tx as unknown as Sql, farmId, agentId)
      if (kept.some((file) => file.sha256 === sha256)) return 'ready' as const
      const added = kept
        .filter((file) => !before.kept.has(file.sha256))
        .reduce((sum, file) => sum + file.sizeBytes, 0)
      if (!fits(added)) {
        if (stored.created)
          await relay.discard({ farmId, agentId, sha256 }).catch(() => {})
        return 'quota-exceeded' as const
      }
      // Another copy of this file refused for quota, or a failed farm upload,
      // may have removed it since `put`. Neither can while these locks are held.
      if (!(await this.holds(copy))) await write()
      await keepBlob(tx as unknown as Sql, copy, Date.now())
      return 'ready' as const
    })
  }

  async retain(
    sha256: string,
    bytes: Uint8Array,
    mode: StorageMode,
    target: { farmId: string; agentId: string | null },
  ) {
    const { libraryRuntime } = await import('../utils/library/runtime.ts')
    const { blobs, relay } = await libraryRuntime()
    const body = Readable.from([bytes])
    const options = { maxBytes: bytes.length }
    const stored =
      mode === 'server'
        ? await blobs?.put(body, options)
        : target.agentId &&
          (await relay?.put({
            ...options,
            body,
            farmId: target.farmId,
            agentId: target.agentId,
          }))
    if (!stored || stored.sha256 !== sha256 || stored.size !== bytes.length)
      throw new Error('Library storage unavailable')
  }

  /** Whether the file is still where it was written. */
  private async holds({ farmId, sha256, mode, agentId }: LibraryFile) {
    const { libraryRuntime } = await import('../utils/library/runtime.ts')
    const { blobs, relay } = await libraryRuntime()
    try {
      // Reading a missing file throws.
      if (mode === 'server') {
        ;(await blobs!.read(sha256)).stream.destroy()
        return true
      }
      await relay!.read({
        farmId,
        agentId: agentId!,
        sha256,
        offset: 0,
        length: 1,
      })
      return true
    } catch {
      return false
    }
  }

  /**
   * Runs `work` under the farm and blob locks that the farm library and
   * retention take: quota stays exact and a purge cannot run between reviving
   * a record and using its version.
   */
  private async locked<T>(
    farmId: string,
    sha256: string,
    work: (tx: Sql) => Promise<T>,
  ): Promise<T> {
    const result: { done?: { value: T } } = {}
    try {
      await this.sql.begin(async (tx) => {
        // A busy farm is a retryable refusal, never an open-ended wait.
        await tx`SET LOCAL lock_timeout = '1000ms'`
        await lockLibraryFarm(tx as unknown as Sql, farmId)
        await lockLibraryBlob(tx as unknown as Sql, sha256)
        result.done = { value: await work(tx as unknown as Sql) }
      })
    } catch (error) {
      // 55P03: lock_not_available.
      if ((error as { code?: unknown }).code === '55P03')
        throw new LibraryBusy()
      throw error
    }
    if (!result.done) throw new Error('library transaction did not complete')
    return result.done.value
  }

  /**
   * Inside `locked`: checks quota for the file, records it or revives its
   * purged record, and writes the bytes again when they are gone.
   */
  private async keep(
    tx: Sql,
    file: LibraryFile,
    createdAt: number,
    rewrite?: (file: LibraryFile) => Promise<void>,
  ) {
    if (!(await fitsQuota(tx, file))) throw new LibraryQuotaExceeded()
    const live = await tx`
      SELECT 1 FROM farm.library_blobs
      WHERE farm_id = ${file.farmId}::uuid AND sha256 = ${file.sha256} AND storage_location = ${file.mode}
        AND agent_id IS NOT DISTINCT FROM ${file.agentId}::uuid AND purged_at IS NULL`
    await keepBlob(tx, file, createdAt)
    // Retention or a refused copy may have removed the file after `retain` and
    // before these locks. A server file is shared across farms, so it is
    // always checked. Only a missing file is written again: other uploads of
    // the farm wait on these locks.
    if (
      rewrite &&
      (file.mode === 'server' || live.length === 0) &&
      !(await this.holds(file))
    )
      await rewrite(file)
  }

  /** Inside `locked`: the new item and its first version. */
  private async insertVersion(tx: Sql, version: NewLibraryVersion) {
    await tx`
      INSERT INTO farm.library_items (id, farm_id, title, tags, created_by, created_at)
      VALUES (${version.itemId}::uuid, ${version.farmId}::uuid, ${version.title}, '{}', 'integration', ${version.createdAt})`
    // The existing kind constraint only permits G-code and 3MF. The
    // immutable profile in version metadata identifies the resin artifact.
    const storedKind = version.kind === 'resin' ? '3mf' : version.kind
    const metadata = storedMetadata(version)
    await tx`
      INSERT INTO farm.library_versions (id, farm_id, item_id, version_number, sha256, size_bytes, storage_location, agent_id, original_name, kind, plate_count, metadata, notes, uploaded_by, created_at)
      VALUES (${version.id}::uuid, ${version.farmId}::uuid, ${version.itemId}::uuid, ${version.versionNumber}, ${version.sha256}, ${version.sizeBytes}, ${version.storageLocation}, ${version.agentId}, ${version.originalName}, ${storedKind}, ${version.plateCount}, ${tx.json(metadata)}, '', 'integration', ${version.createdAt})`
  }

  /** Create-only: always adds a new item. Uploads use `uploads`. */
  async addVersion(version: NewLibraryVersion, rewrite?: () => Promise<void>) {
    await this.locked(version.farmId, version.sha256, async (tx) => {
      await this.keep(
        tx,
        fileOf(version),
        version.createdAt,
        rewrite && (() => rewrite()),
      )
      await this.insertVersion(tx, version)
    })
    const item = await this.getItem(version.itemId)
    if (!item) throw new Error('library version was not stored')
    return item
  }

  /**
   * Content-idempotent uploads. The lookup is repeated under the farm and blob
   * locks before any insert, so concurrent uploads of one file add exactly one
   * version; the others return it. A matched version keeps its own location
   * and Connector: its record is revived there, never moved.
   */
  readonly uploads: IntegrationLibraryUploads = {
    find: async (identity) => {
      const row = await findContent(this.sql, identity)
      return row && contentMatch(row, await this.getMode(identity.farmId))
    },
    findOrCreate: async ({ candidate, rewrite, client }) => {
      const identity = libraryContentIdentity(candidate)
      const decided = await this.locked(
        candidate.farmId,
        candidate.sha256,
        async (tx) => {
          const row = await findContent(tx, identity)
          if (row) {
            await this.keep(tx, fileOfRow(row), candidate.createdAt, rewrite)
            const reference = await associateReference(
              tx,
              client,
              row.farmId,
              row.id,
              false,
            )
            return { row, deduplicated: true, reference }
          }
          const [settings] = await tx<{ storageMode: string }[]>`
            SELECT storage_mode AS "storageMode" FROM farm.library_settings
            WHERE farm_id=${candidate.farmId}::uuid`
          if (
            (settings?.storageMode ?? 'connector') !== candidate.storageLocation
          )
            throw new Error('library storage mode changed')
          await this.keep(tx, fileOf(candidate), candidate.createdAt, rewrite)
          // Before the version row: its AFTER INSERT capture reads it.
          const reference = await associateReference(
            tx,
            client,
            candidate.farmId,
            candidate.id,
            true,
          )
          await this.insertVersion(tx, candidate)
          const created = await findContent(tx, identity)
          if (created?.id !== candidate.id)
            throw new Error('library version was not stored')
          return { row: created, deduplicated: false, reference }
        },
      )
      const { item, version } = contentMatch(
        decided.row,
        await this.getMode(candidate.farmId),
      )
      return {
        item,
        version,
        deduplicated: decided.deduplicated,
        ...decided.reference,
      }
    },
    /**
     * One indexed lookup for a page of versions, scoped to the app and farm;
     * a row is returned only with its version in that same farm.
     */
    clientReferences: async ({ farmId, appId, versionIds }) => {
      if (versionIds.length === 0) return new Map()
      const rows = await this.sql<
        { versionId: string; clientReference: string }[]
      >`
        SELECT r.version_id::text AS "versionId", r.client_reference AS "clientReference"
        FROM farm.library_version_client_references r
        JOIN farm.library_versions v ON v.id = r.version_id AND v.farm_id = r.farm_id
        WHERE r.farm_id = ${farmId}::uuid AND r.app_id = ${appId}::uuid
          AND r.version_id = ANY(${versionIds}::uuid[])`
      return new Map(rows.map((row) => [row.versionId, row.clientReference]))
    },
  }

  /**
   * A non-deleted version's thumbnail from its stored metadata. The file may be
   * purged: no blob, Connector or relay is read. A payload longer than the
   * shared base64 bound is not selected and reads as malformed.
   */
  async thumbnail(versionId: string): Promise<LibraryThumbnailRecord | null> {
    const rows = await this.sql<
      {
        farmId: string
        sha256: string
        mimeType: string | null
        data: string | null
        dataLength: number | null
      }[]
    >`
      SELECT v.farm_id::text AS "farmId", v.sha256,
        v.metadata->'thumbnail'->>'mimeType' AS "mimeType",
        CASE WHEN length(v.metadata->'thumbnail'->>'data') <= ${MAX_THUMBNAIL_BASE64_CHARS}
          THEN v.metadata->'thumbnail'->>'data' END AS "data",
        length(v.metadata->'thumbnail'->>'data') AS "dataLength"
      FROM farm.library_versions v
      WHERE v.id = ${versionId}::uuid AND v.deleted_at IS NULL`
    const row = rows[0]
    if (!row) return null
    if (row.mimeType === null && row.dataLength === null)
      return { farmId: row.farmId, sha256: row.sha256, thumbnail: null }
    return {
      farmId: row.farmId,
      sha256: row.sha256,
      // Oversized or partial records keep a value the service refuses.
      thumbnail: { mimeType: row.mimeType ?? '', data: row.data ?? '' },
    }
  }

  /**
   * One bounded keyset page of an unarchived item's non-deleted versions in
   * the authorized farm, `version_number DESC, id DESC`. Version metadata
   * only: no blob, Connector or relay is read, so a version whose file was
   * purged is still listed. Thumbnails and other stored metadata are not
   * selected.
   */
  async versions({ farmId, itemId, after, limit }: LibraryVersionPageQuery) {
    const rows = await this.sql<LibraryVersionView[]>`
      SELECT ${versionColumns(this.sql)}
      FROM farm.library_versions v
      JOIN farm.library_items i ON i.id = v.item_id AND i.farm_id = v.farm_id
      WHERE v.farm_id = ${farmId}::uuid AND v.item_id = ${itemId}::uuid
        AND v.deleted_at IS NULL AND i.archived = false
        AND (${after?.versionNumber ?? null}::int IS NULL
          OR v.version_number < ${after?.versionNumber ?? null}::int
          OR (v.version_number = ${after?.versionNumber ?? null}::int
            AND v.id < ${after?.id ?? null}::uuid))
      ORDER BY v.version_number DESC, v.id DESC
      LIMIT ${limit}`
    return rows.map(versionView)
  }

  async insertAudit(entry: LibraryAudit, now: number) {
    await insertAuditRow(this.sql, entry, now)
  }

  /**
   * Mutable item metadata through the shared library item functions. Archived
   * items are concealed. The change and its app audit row commit in one
   * transaction; an audit failure rejects it and nothing is kept.
   */
  readonly itemMetadata: IntegrationItemMetadataStore = {
    farmOf: async (itemId) => {
      const rows = await this.sql<{ farmId: string }[]>`
        SELECT farm_id::text AS "farmId" FROM farm.library_items
        WHERE id = ${itemId}::uuid AND archived = false`
      return rows[0]?.farmId ?? null
    },
    read: ({ farmId, itemId }) =>
      readItemMetadata(this.sql, {
        farmId,
        itemId,
        visibility: 'unarchived',
      }),
    update: ({ farmId, itemId, patch, audit, now }) =>
      this.sql.begin((tx) =>
        updateItemMetadata(tx as unknown as Sql, {
          target: { farmId, itemId, visibility: 'unarchived' },
          patch,
          audit: (scoped, receipt) =>
            insertAuditRow(scoped, audit(receipt), now),
        }),
      ),
  }
}
