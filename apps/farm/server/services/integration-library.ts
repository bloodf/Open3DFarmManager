import {
  resinArtifactFormatFor,
  validateResinArtifactContract,
  type ResinArtifactExtension,
} from '../../../../packages/shared/src/print-file/resin-artifacts.ts'
import type { LibraryFileMetadata } from '../../../../packages/shared/src/print-file/metadata.ts'
import {
  MAX_THUMBNAIL_BASE64_CHARS,
  MAX_THUMBNAIL_BYTES,
} from '../../../../packages/shared/src/print-file/schema.ts'
import { createHash, randomUUID } from 'node:crypto'
import type { IntegrationPrincipal } from '../utils/integration-auth.ts'
import { uuidPattern } from '../utils/integration-auth.ts'
import { ingest, type RangeSource } from '../utils/library/ingest.ts'
import {
  normalizeItemMetadataPatch,
  type ItemMetadataPatch,
  type ItemMetadataReceipt,
  type ItemMetadataUpdate,
  type LibraryItemMetadata,
  type NormalizedItemMetadataPatch,
} from '../utils/library/item-metadata.ts'
import {
  checkQuota,
  defaultQuotaBytes,
  type StorageMode,
} from '../utils/library/quota.ts'

export type { StorageMode }

const NAME = /^[^\\/\x00-\x1f\x7f]{1,255}$/
const MAX_PAGE = 100

export interface LibraryVersionView {
  id: string
  itemId: string
  versionNumber: number
  sha256: string
  sizeBytes: number
  storageLocation: StorageMode
  originalName: string
  kind: 'gcode' | '3mf' | 'resin'
  resinProfile?: string
  plateCount: number
  createdAt: number
  /**
   * The caller app's own opaque reference for this version, when it attached
   * one. Never another app's, and absent when there is none.
   */
  clientReference?: string
}
export interface LibraryItemView {
  id: string
  farmId: string
  title: string
  storageMode: StorageMode
  latest: LibraryVersionView
}
export interface ResolvedLibraryVersion {
  id: string
  farmId: string
  sha256: string
  sizeBytes: number
  displayName: string
  resinProfile?: string
  storageMode: StorageMode
  /** Connector mode: the Connector that holds the uploaded file. */
  agentId?: string
  plateCount: number
}
/** One file at one storage location. */
export interface LibraryFile {
  farmId: string
  sha256: string
  sizeBytes: number
  mode: StorageMode
  agentId: string | null
}
export type LibraryPlacement = 'ready' | 'quota-exceeded'
export class LibraryQuotaExceeded extends Error {
  constructor() {
    super('Library quota exceeded')
  }
}
/** Another change holds the farm's library locks: the same upload can retry. */
export class LibraryBusy extends Error {
  constructor() {
    super('Library busy')
  }
}
export interface LibraryAudit {
  farmId: string
  appId: string
  action: 'library.changed'
  resourceType: 'library'
  resourceId: string
  outcome: 'created' | 'accepted' | 'held' | 'succeeded'
  details: Record<string, string | number | boolean | null>
}
export interface LibraryVersionEvent {
  type: 'library.version.created'
  farmId: string
  itemId: string
  versionId: string
  storageMode: StorageMode
  sha256: string
}
export type LibraryProblem =
  | 'invalid-request'
  | 'not-found'
  | 'validation-failed'
  | 'payload-too-large'
  | 'unsupported-media-type'
  | 'service-unavailable'
  | 'insufficient-scope'
  | 'metadata-revision-stale'

export type LibraryResult<T> =
  | { ok: true; value: T }
  | { ok: false; problem: LibraryProblem; reason?: string }

export interface NewLibraryVersion {
  farmId: string
  title: string
  originalName: string
  kind: 'gcode' | '3mf' | 'resin'
  resinProfile?: string
  sha256: string
  sizeBytes: number
  plateCount: number
  storageLocation: StorageMode
  agentId: string | null
  createdAt: number
  id: string
  itemId: string
  versionNumber: number
  /**
   * Validated ingest metadata of a new upload, thumbnail included. Stored with
   * the version; never part of a public JSON view.
   */
  metadata?: LibraryFileMetadata
}

/**
 * What makes an upload the same library file as an existing version: the
 * farm, the immutable hash, the storage location and the file format. A hash
 * alone never matches across farms, locations, kinds, profiles or formats.
 */
export interface LibraryContentIdentity {
  farmId: string
  sha256: string
  storageLocation: StorageMode
  format:
    | { kind: 'gcode' | '3mf' }
    | { kind: 'resin'; resinProfile: string; extension: ResinArtifactExtension }
}

/** The content identity a new version would have. */
export function libraryContentIdentity(
  version: NewLibraryVersion,
): LibraryContentIdentity {
  const base = {
    farmId: version.farmId,
    sha256: version.sha256,
    storageLocation: version.storageLocation,
  }
  if (version.kind !== 'resin')
    return { ...base, format: { kind: version.kind } }
  const extension = resinArtifactFormatFor(version.originalName)?.extension
  // The upload validates both first; an incomplete resin identity never
  // falls back to a hash-only or 3MF match.
  if (version.resinProfile === undefined || extension === undefined)
    throw new Error('Resin version without its profile or format')
  return {
    ...base,
    format: { kind: 'resin', resinProfile: version.resinProfile, extension },
  }
}

/**
 * The oldest live version of an unarchived item with the same content
 * identity, whatever its item's latest version is and whether or not its file
 * is still kept.
 */
export interface LibraryContentMatch {
  item: Omit<LibraryItemView, 'latest'>
  version: LibraryVersionView
  /** Where this version keeps its file: its own immutable location. */
  file: LibraryFile
}

/** The version an upload resolved to, and whether it was already stored. */
export interface LibraryUploadOutcome {
  item: Omit<LibraryItemView, 'latest'>
  version: LibraryVersionView
  deduplicated: boolean
  /**
   * The uploading app's reference for the resolved version after this upload,
   * when the store keeps references and one exists.
   */
  clientReference?: string
}

/**
 * Largest client reference, in UTF-8 bytes. A technical input and storage
 * bound, not a plan limit.
 */
export const MAX_CLIENT_REFERENCE_BYTES = 2048

/**
 * An opaque client reference: any string, the empty string included, of at
 * most `MAX_CLIENT_REFERENCE_BYTES` UTF-8 bytes, without NUL or an unpaired
 * surrogate. Never trimmed, normalized, parsed or fetched.
 */
export function isClientReference(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !value.includes('\u0000') &&
    !/\p{Cs}/u.test(value) &&
    Buffer.byteLength(value, 'utf8') <= MAX_CLIENT_REFERENCE_BYTES
  )
}

/** One app's references to versions of one farm. */
export interface LibraryClientReferenceQuery {
  farmId: string
  appId: string
  /** At most one page of version IDs. */
  versionIds: string[]
}

/**
 * Content-idempotent integration uploads. Optional for stores that predate
 * it; the service answers `service-unavailable` before storing any bytes.
 */
export interface IntegrationLibraryUploads {
  /** Preflight lookup without locks; `findOrCreate` decides. */
  find(identity: LibraryContentIdentity): Promise<LibraryContentMatch | null>
  /**
   * Under the farm's library locks, returns the matching version, or adds
   * `candidate` as a new item when there is none. Quota is checked for the
   * file that is kept, and a record retention marked purged is revived at the
   * version's own location. `rewrite` stores the bytes again at exactly that
   * location when they are no longer there. Throws `LibraryQuotaExceeded` and
   * `LibraryBusy` as `addVersion` does.
   */
  findOrCreate(input: {
    candidate: NewLibraryVersion
    rewrite: (file: LibraryFile) => Promise<void>
    /**
     * The authenticated uploading app, given only to stores that keep client
     * references. In the same atomic decision, `reference` is attached to the
     * resolved version for this app and farm unless the app already has one
     * there: the first reference wins and is never replaced or erased. The
     * outcome carries the app's reference after the decision.
     */
    client?: { appId: string; reference?: string }
  }): Promise<LibraryUploadOutcome>
  /**
   * Client reference capability, optional for stores that predate it. The
   * caller app's references to these versions of the farm, by version ID;
   * versions without one are left out. A store that has this also honours
   * `findOrCreate`'s `client`. Without it, an upload that names a reference
   * answers `service-unavailable` before storing any bytes.
   */
  clientReferences?(
    query: LibraryClientReferenceQuery,
  ): Promise<ReadonlyMap<string, string>>
}

/** A live version's stored thumbnail, as kept in its metadata. */
export interface LibraryThumbnailRecord {
  farmId: string
  /** The version's immutable file hash. */
  sha256: string
  /** Null when the version has no thumbnail. */
  thumbnail: { mimeType: string; data: string } | null
}

/** A thumbnail ready to serve: checked MIME type and decoded bytes. */
export interface LibraryThumbnailView {
  versionId: string
  sha256: string
  mimeType: 'image/png' | 'image/jpeg'
  bytes: Uint8Array<ArrayBuffer>
}

/** Public view of an item's mutable metadata. */
export interface LibraryItemMetadataView {
  id: string
  farmId: string
  title: string
  tags: string[]
  notes: string
  metadataRevision: number
}

/** The farm and item a metadata read or change addresses, already authorized. */
export interface ItemMetadataLocation {
  farmId: string
  itemId: string
}

/**
 * Item metadata for integration apps. Archived items are concealed. Nothing
 * here reads file bytes, changes versions or contacts a Connector.
 */
export interface IntegrationItemMetadataStore {
  /** Farm of an unarchived item, or null when there is none. */
  farmOf(itemId: string): Promise<string | null>
  read(location: ItemMetadataLocation): Promise<LibraryItemMetadata | null>
  /**
   * Compare-and-set change. `audit` names the app audit entry; the store keeps
   * the change only when that entry is stored in the same transaction.
   */
  update(
    input: ItemMetadataLocation & {
      patch: NormalizedItemMetadataPatch
      audit: (receipt: ItemMetadataReceipt) => LibraryAudit
      now: number
    },
  ): Promise<ItemMetadataUpdate>
}

export interface IntegrationLibraryStore {
  getMode(farmId: string): Promise<StorageMode>
  setMode(farmId: string, mode: StorageMode, now: number): Promise<void>
  list(
    farmId: string,
    after: { createdAt: number; id: string } | null,
    limit: number,
  ): Promise<LibraryItemView[]>
  getItem(itemId: string): Promise<LibraryItemView | null>
  version(versionId: string): Promise<ResolvedLibraryVersion | null>
  /** Where a connector-mode upload is stored. Null when the farm has no Connector. */
  agentFor(farmId: string): Promise<string | null>
  /** Stores a version's bytes: server disk, or the target Connector. */
  retain(
    sha256: string,
    bytes: Uint8Array,
    mode: StorageMode,
    target: { farmId: string; agentId: string | null },
  ): Promise<void>
  /** Whether the library quota has room to keep this file there. */
  fits(file: LibraryFile): Promise<boolean>
  /** Makes a version's file available on the Connector that will print it. */
  placeOn(versionId: string, agentId: string): Promise<LibraryPlacement>
  /**
   * Throws `LibraryQuotaExceeded` when the file no longer fits and `LibraryBusy`
   * when the farm's locks are not free in time. `rewrite` stores the bytes again
   * under the retention locks when the file is no longer there.
   */
  addVersion(
    version: NewLibraryVersion,
    rewrite?: () => Promise<void>,
  ): Promise<LibraryItemView>
  insertAudit(entry: LibraryAudit, now: number): Promise<void>
  /**
   * A non-deleted version's stored thumbnail, whether or not its file is still
   * kept. Optional for stores that predate it; the service answers
   * `service-unavailable` when absent.
   */
  thumbnail?(versionId: string): Promise<LibraryThumbnailRecord | null>
  /**
   * Mutable item metadata. Optional for stores that predate it; the service
   * answers `service-unavailable` when absent.
   */
  readonly itemMetadata?: IntegrationItemMetadataStore
  /**
   * One page of an item's non-deleted versions, newest `versionNumber` first
   * (`id` breaks ties), strictly after `after` when given. The caller has
   * already authorized the farm. Reads version metadata only: no file bytes,
   * Connector or relay. Optional for stores that predate it; the service
   * answers `service-unavailable` when absent.
   */
  versions?(input: LibraryVersionPageQuery): Promise<LibraryVersionView[]>
  /** Content-idempotent uploads; see `IntegrationLibraryUploads`. */
  readonly uploads?: IntegrationLibraryUploads
}

/** Position of the last version of a page, in `versionNumber DESC, id DESC` order. */
export interface LibraryVersionCursor {
  versionNumber: number
  id: string
}

/** A bounded version page request for one authorized item. */
export interface LibraryVersionPageQuery {
  farmId: string
  itemId: string
  after: LibraryVersionCursor | null
  limit: number
}

export interface LibraryVersionPage {
  data: LibraryVersionView[]
  nextCursor: string | null
}

export interface LibraryPage {
  data: LibraryItemView[]
  nextCursor: string | null
  storageMode: StorageMode
}
export interface LibrarySettingsView {
  farmId: string
  storageMode: StorageMode
}
export interface LibraryUploadView {
  item: Omit<LibraryItemView, 'latest'>
  version: LibraryVersionView
  storageMode: StorageMode
  deduplicated: boolean
}

const fail = (problem: LibraryProblem): LibraryResult<never> => ({
  ok: false,
  problem,
})
const quotaExceeded: LibraryResult<never> = {
  ok: false,
  problem: 'payload-too-large',
  reason: 'quota-exceeded',
}

function farmWide(
  principal: IntegrationPrincipal,
  scope: 'library:read' | 'library:write',
  farmId: string,
) {
  return principal.grants.some(
    (grant) =>
      grant.farmId === farmId &&
      grant.printerAssignmentId === null &&
      grant.scopes.includes(scope),
  )
}

export function encodeLibraryCursor(createdAt: number, id: string) {
  return Buffer.from(JSON.stringify([createdAt, id])).toString('base64url')
}

export function decodeLibraryCursor(
  cursor: string | null,
): { createdAt: number; id: string } | null | undefined {
  if (cursor === null) return undefined
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) return null
  try {
    const bytes = Buffer.from(cursor, 'base64url')
    if (bytes.toString('base64url') !== cursor) return null
    const value: unknown = JSON.parse(bytes.toString())
    if (
      !Array.isArray(value) ||
      value.length !== 2 ||
      !Number.isSafeInteger(value[0]) ||
      Number(value[0]) < 0 ||
      typeof value[1] !== 'string' ||
      !uuidPattern.test(value[1])
    )
      return null
    return { createdAt: value[0], id: value[1] }
  } catch {
    return null
  }
}

/**
 * Largest `farm.library_versions.version_number`: the column is a PostgreSQL
 * `integer` (signed 32-bit), and the version SQL casts cursor values `::int`.
 * A storage representation bound, not a quota.
 */
const MAX_VERSION_NUMBER = 2_147_483_647

/**
 * Version page cursor: base64url of the canonical JSON `[itemId,
 * versionNumber, versionId]`. The item ID binds it to one item's list.
 */
export function encodeLibraryVersionCursor(
  itemId: string,
  after: LibraryVersionCursor,
) {
  return Buffer.from(
    JSON.stringify([itemId, after.versionNumber, after.id]),
  ).toString('base64url')
}

/**
 * Undefined without a cursor; null for anything other than a canonical cursor
 * of `itemId` (bad encoding, other JSON shape, version number outside
 * 1..2147483647, other item).
 */
export function decodeLibraryVersionCursor(
  cursor: string | null,
  itemId: string,
): LibraryVersionCursor | null | undefined {
  if (cursor === null) return undefined
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) return null
  try {
    const bytes = Buffer.from(cursor, 'base64url')
    if (bytes.toString('base64url') !== cursor) return null
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    const value: unknown = JSON.parse(text)
    if (
      !Array.isArray(value) ||
      value.length !== 3 ||
      JSON.stringify(value) !== text
    )
      return null
    const [owner, versionNumber, id]: unknown[] = value
    if (
      owner !== itemId ||
      typeof versionNumber !== 'number' ||
      !Number.isSafeInteger(versionNumber) ||
      versionNumber < 1 ||
      versionNumber > MAX_VERSION_NUMBER ||
      typeof id !== 'string' ||
      id !== id.toLowerCase() ||
      !uuidPattern.test(id)
    )
      return null
    return { versionNumber, id }
  } catch {
    return null
  }
}

function kindOf(name: string): 'gcode' | '3mf' | undefined {
  const ext = /\.(gcode|3mf)$/i.exec(name)?.[1]?.toLowerCase()
  return ext === 'gcode' || ext === '3mf' ? ext : undefined
}

function sourceOf(bytes: Uint8Array): RangeSource {
  return {
    size: bytes.length,
    async read(offset, length) {
      if (length <= 0 || offset >= bytes.length) return new Uint8Array()
      return bytes.subarray(offset, Math.min(bytes.length, offset + length))
    },
  }
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff]

/**
 * Decodes a stored thumbnail within the shared PNG/JPEG bounds. Returns null for
 * any other MIME type, non-canonical base64, an oversized payload or bytes that
 * do not start with the declared image signature.
 */
export function decodeLibraryThumbnail(thumbnail: {
  mimeType: string
  data: string
}): {
  mimeType: 'image/png' | 'image/jpeg'
  bytes: Uint8Array<ArrayBuffer>
} | null {
  const { mimeType, data } = thumbnail
  if (mimeType !== 'image/png' && mimeType !== 'image/jpeg') return null
  if (
    data.length > MAX_THUMBNAIL_BASE64_CHARS ||
    data.length % 4 === 1 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
  )
    return null
  const bytes = Buffer.from(data, 'base64')
  if (
    bytes.length === 0 ||
    bytes.length > MAX_THUMBNAIL_BYTES ||
    bytes.toString('base64').replace(/=+$/u, '') !== data.replace(/=+$/u, '')
  )
    return null
  const signature = mimeType === 'image/png' ? PNG_SIGNATURE : JPEG_SIGNATURE
  if (signature.some((byte, index) => bytes[index] !== byte)) return null
  return { mimeType, bytes: new Uint8Array(bytes) }
}

function metadataViewOf(
  farmId: string,
  item: LibraryItemMetadata,
): LibraryItemMetadataView {
  return {
    id: item.id,
    farmId,
    title: item.title,
    tags: item.tags,
    notes: item.notes,
    metadataRevision: item.metadataRevision,
  }
}

/** App audit entry of an applied metadata change: field names, never contents. */
function metadataAuditOf(
  appId: string,
  receipt: ItemMetadataReceipt,
): LibraryAudit {
  return {
    farmId: receipt.farmId,
    appId,
    action: 'library.changed',
    resourceType: 'library',
    resourceId: receipt.itemId,
    outcome: 'succeeded',
    details: {
      status: 'item.metadata',
      priorRevision: receipt.priorRevision,
      newRevision: receipt.newRevision,
      fields: receipt.fields.join(','),
    },
  }
}

function metadataProblemOf(
  reason: Extract<ItemMetadataUpdate, { ok: false }>['reason'],
): LibraryProblem {
  switch (reason) {
    case 'not-found':
      return 'not-found'
    case 'stale-revision':
      return 'metadata-revision-stale'
    // The revision cannot grow past the safe-integer limit; nothing changed.
    case 'revision-exhausted':
      return 'service-unavailable'
    default: {
      const exhaustive: never = reason
      return exhaustive
    }
  }
}

/**
 * The public version view only, whatever else a store row carries. A client
 * reference comes only from the caller's own lookup, never from the row.
 */
function versionOf(
  row: LibraryVersionView,
  clientReference?: string,
): LibraryVersionView {
  return {
    id: row.id,
    itemId: row.itemId,
    versionNumber: row.versionNumber,
    sha256: row.sha256,
    sizeBytes: row.sizeBytes,
    storageLocation: row.storageLocation,
    originalName: row.originalName,
    kind: row.kind,
    ...(row.resinProfile === undefined
      ? {}
      : { resinProfile: row.resinProfile }),
    plateCount: row.plateCount,
    createdAt: row.createdAt,
    ...(clientReference === undefined ? {} : { clientReference }),
  }
}

function itemOf(
  row: LibraryItemView,
  references?: ReadonlyMap<string, string>,
): LibraryItemView {
  return {
    id: row.id,
    farmId: row.farmId,
    title: row.title,
    storageMode: row.storageMode,
    latest: versionOf(row.latest, references?.get(row.latest.id)),
  }
}

/**
 * Farm library for integration apps. Reads return the farm's storage mode.
 * Uploads are stored in that mode: on the server's disk, or on the Connector
 * while the server keeps only the hash and metadata. Nothing here is tied to
 * one consumer app.
 */
export class IntegrationLibraryService {
  readonly audits: LibraryAudit[] = []
  readonly events: LibraryVersionEvent[] = []
  private readonly store: IntegrationLibraryStore
  private readonly now: () => number
  constructor(store: IntegrationLibraryStore, now: () => number = Date.now) {
    this.store = store
    this.now = now
  }

  /**
   * The caller app's references to one page of already authorized versions:
   * one bounded lookup, scoped to the authenticated app and the farm. None
   * when the store does not keep references.
   */
  private async referencesOf(
    principal: IntegrationPrincipal,
    farmId: string,
    versionIds: string[],
  ): Promise<ReadonlyMap<string, string>> {
    const uploads = this.store.uploads
    if (!uploads?.clientReferences || versionIds.length === 0) return new Map()
    return uploads.clientReferences({
      farmId,
      appId: principal.appId,
      versionIds: versionIds.slice(0, MAX_PAGE),
    })
  }

  async list(
    principal: IntegrationPrincipal,
    farmId: string,
    cursor: string | null,
    limit: number,
  ): Promise<LibraryResult<LibraryPage>> {
    if (!principal.scopes.includes('library:read'))
      return fail('insufficient-scope')
    if (
      !uuidPattern.test(farmId) ||
      !farmWide(principal, 'library:read', farmId)
    )
      return fail('not-found')
    const after = decodeLibraryCursor(cursor)
    if (after === null || limit < 1 || limit > MAX_PAGE)
      return fail('invalid-request')
    try {
      const storageMode = await this.store.getMode(farmId)
      const rows = await this.store.list(farmId, after ?? null, limit + 1)
      const kept = rows.slice(0, limit)
      const references = await this.referencesOf(
        principal,
        farmId,
        kept.map((row) => row.latest.id),
      )
      const page = kept.map((row) => itemOf(row, references))
      const last = page.at(-1)
      return {
        ok: true,
        value: {
          data: page,
          storageMode,
          nextCursor:
            rows.length > limit && last
              ? encodeLibraryCursor(last.latest.createdAt, last.id)
              : null,
        },
      }
    } catch {
      return fail('service-unavailable')
    }
  }

  async get(
    principal: IntegrationPrincipal,
    itemId: string,
  ): Promise<LibraryResult<LibraryItemView>> {
    if (!principal.scopes.includes('library:read'))
      return fail('insufficient-scope')
    if (!uuidPattern.test(itemId)) return fail('invalid-request')
    try {
      const item = await this.store.getItem(itemId)
      if (!item || !farmWide(principal, 'library:read', item.farmId))
        return fail('not-found')
      const references = await this.referencesOf(principal, item.farmId, [
        item.latest.id,
      ])
      return { ok: true, value: itemOf(item, references) }
    } catch {
      return fail('service-unavailable')
    }
  }

  /**
   * An item's non-deleted versions, newest first, under the same farm-wide
   * `library:read` grant as `get`. The query and cursor are checked first and
   * the item's farm is authorized before any version is read. Metadata only: a
   * listed version's file may have been purged, and no file, Connector or
   * relay is read, in either storage mode.
   */
  async versions(
    principal: IntegrationPrincipal,
    itemId: string,
    cursor: string | null,
    limit: number,
  ): Promise<LibraryResult<LibraryVersionPage>> {
    if (!principal.scopes.includes('library:read'))
      return fail('insufficient-scope')
    if (!uuidPattern.test(itemId)) return fail('invalid-request')
    const after = decodeLibraryVersionCursor(cursor, itemId)
    if (
      after === null ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > MAX_PAGE
    )
      return fail('invalid-request')
    if (!this.store.versions) return fail('service-unavailable')
    try {
      const item = await this.store.getItem(itemId)
      if (!item || !farmWide(principal, 'library:read', item.farmId))
        return fail('not-found')
      const rows = await this.store.versions({
        farmId: item.farmId,
        itemId,
        after: after ?? null,
        limit: limit + 1,
      })
      const kept = rows.slice(0, limit)
      const references = await this.referencesOf(
        principal,
        item.farmId,
        kept.map((row) => row.id),
      )
      const page = kept.map((row) => versionOf(row, references.get(row.id)))
      const last = page.at(-1)
      return {
        ok: true,
        value: {
          data: page,
          nextCursor:
            rows.length > limit && last
              ? encodeLibraryVersionCursor(itemId, last)
              : null,
        },
      }
    } catch {
      return fail('service-unavailable')
    }
  }

  /**
   * A version's stored thumbnail, under the same farm-wide `library:read`
   * grant as `get`. Reads metadata only: no file, Connector or relay access,
   * so it works in both storage modes and after the file is purged.
   */
  async thumbnail(
    principal: IntegrationPrincipal,
    versionId: string,
  ): Promise<LibraryResult<LibraryThumbnailView>> {
    if (!principal.scopes.includes('library:read'))
      return fail('insufficient-scope')
    if (!uuidPattern.test(versionId)) return fail('invalid-request')
    if (!this.store.thumbnail) return fail('service-unavailable')
    try {
      const record = await this.store.thumbnail(versionId)
      if (!record || !farmWide(principal, 'library:read', record.farmId))
        return fail('not-found')
      const decoded = record.thumbnail
        ? decodeLibraryThumbnail(record.thumbnail)
        : null
      if (!decoded) return fail('not-found')
      return {
        ok: true,
        value: { versionId, sha256: record.sha256, ...decoded },
      }
    } catch {
      return fail('service-unavailable')
    }
  }

  /**
   * An item's current mutable metadata under a farm-wide `library:read` grant.
   * The grant is checked before the metadata is read.
   */
  async itemMetadata(
    principal: IntegrationPrincipal,
    itemId: string,
  ): Promise<LibraryResult<LibraryItemMetadataView>> {
    if (!principal.scopes.includes('library:read'))
      return fail('insufficient-scope')
    if (!uuidPattern.test(itemId)) return fail('invalid-request')
    const store = this.store.itemMetadata
    if (!store) return fail('service-unavailable')
    try {
      const farmId = await store.farmOf(itemId)
      if (!farmId || !farmWide(principal, 'library:read', farmId))
        return fail('not-found')
      const item = await store.read({ farmId, itemId })
      if (!item) return fail('not-found')
      return { ok: true, value: metadataViewOf(farmId, item) }
    } catch {
      return fail('service-unavailable')
    }
  }

  /**
   * Compare-and-set change of title, tags or notes under a farm-wide
   * `library:write` grant. The change and its app audit entry commit together;
   * versions, hashes, sizes and file bytes are never touched. Not retried: after
   * a lost response the caller reads the item again.
   */
  async updateItemMetadata(
    principal: IntegrationPrincipal,
    itemId: string,
    change: ItemMetadataPatch,
  ): Promise<LibraryResult<LibraryItemMetadataView>> {
    if (!principal.scopes.includes('library:write'))
      return fail('insufficient-scope')
    if (!uuidPattern.test(itemId)) return fail('invalid-request')
    const patch = normalizeItemMetadataPatch(change)
    if (!patch) return fail('invalid-request')
    const store = this.store.itemMetadata
    if (!store) return fail('service-unavailable')
    try {
      const farmId = await store.farmOf(itemId)
      if (!farmId || !farmWide(principal, 'library:write', farmId))
        return fail('not-found')
      const audit = (receipt: ItemMetadataReceipt) =>
        metadataAuditOf(principal.appId, receipt)
      const result = await store.update({
        farmId,
        itemId,
        patch,
        audit,
        now: this.now(),
      })
      if (!result.ok) return fail(metadataProblemOf(result.reason))
      this.audits.push(
        audit({
          farmId,
          itemId,
          priorRevision: patch.expectedMetadataRevision,
          newRevision: result.item.metadataRevision,
          fields: patch.fields,
        }),
      )
      return { ok: true, value: metadataViewOf(farmId, result.item) }
    } catch {
      return fail('service-unavailable')
    }
  }

  async settings(
    principal: IntegrationPrincipal,
    farmId: string,
  ): Promise<LibraryResult<LibrarySettingsView>> {
    if (!principal.scopes.includes('library:read'))
      return fail('insufficient-scope')
    if (
      !uuidPattern.test(farmId) ||
      !farmWide(principal, 'library:read', farmId)
    )
      return fail('not-found')
    try {
      return {
        ok: true,
        value: { farmId, storageMode: await this.store.getMode(farmId) },
      }
    } catch {
      return fail('service-unavailable')
    }
  }

  async setSettings(
    principal: IntegrationPrincipal,
    farmId: string,
    storageMode: unknown,
  ): Promise<LibraryResult<LibrarySettingsView>> {
    if (!principal.scopes.includes('library:write'))
      return fail('insufficient-scope')
    if (
      !uuidPattern.test(farmId) ||
      !farmWide(principal, 'library:write', farmId)
    )
      return fail('not-found')
    if (storageMode !== 'server' && storageMode !== 'connector')
      return fail('validation-failed')
    try {
      const now = this.now()
      await this.store.setMode(farmId, storageMode, now)
      await this.audit(principal, farmId, farmId, 'accepted', {
        storageMode,
        status: 'settings',
      })
      return { ok: true, value: { farmId, storageMode } }
    } catch {
      return fail('service-unavailable')
    }
  }

  async upload(
    principal: IntegrationPrincipal,
    input: {
      farmId: string
      name: string
      bytes: Uint8Array
      resinProfile?: string
      /** Opaque; see `isClientReference`. */
      clientReference?: unknown
    },
    maxBytes: number,
  ): Promise<LibraryResult<LibraryUploadView>> {
    if (!principal.scopes.includes('library:write'))
      return fail('insufficient-scope')
    if (
      !uuidPattern.test(input.farmId) ||
      !farmWide(principal, 'library:write', input.farmId)
    )
      return fail('not-found')
    if (!NAME.test(input.name)) return fail('invalid-request')
    const reference = input.clientReference
    const named = reference !== undefined
    if (named && !isClientReference(reference)) return fail('invalid-request')
    const resin = resinArtifactFormatFor(input.name)
    const kind = resin ? 'resin' : kindOf(input.name)
    if (resin || input.resinProfile !== undefined) {
      const contract = validateResinArtifactContract(
        input.name,
        input.resinProfile ?? '',
      )
      if (!contract.ok)
        return {
          ok: false,
          problem: 'validation-failed',
          reason: contract.reason,
        }
    }
    if (!kind) return fail('unsupported-media-type')
    if (input.bytes.length < 1) return fail('invalid-request')
    if (input.bytes.length > maxBytes) return fail('payload-too-large')
    // No list-page fallback: without the atomic lookup nothing is stored.
    const uploads = this.store.uploads
    if (!uploads) return fail('service-unavailable')
    // A reference is never accepted where it cannot be kept atomically.
    const keepsReferences = typeof uploads.clientReferences === 'function'
    if (named && !keepsReferences) return fail('service-unavailable')
    try {
      const mode = await this.store.getMode(input.farmId)
      const agentId =
        mode === 'connector' ? await this.store.agentFor(input.farmId) : null
      if (mode === 'connector' && !agentId) return fail('service-unavailable')
      const parsed =
        kind === 'resin'
          ? { ok: true as const, plateCount: 1, metadata: undefined }
          : await ingest(kind, sourceOf(input.bytes))
      if (!parsed.ok) return fail('validation-failed')
      const sha256 = createHash('sha256').update(input.bytes).digest('hex')
      const candidate: NewLibraryVersion = {
        id: randomUUID(),
        itemId: randomUUID(),
        farmId: input.farmId,
        title:
          input.name.slice(0, input.name.lastIndexOf('.')).trim() || input.name,
        originalName: input.name,
        kind,
        ...(input.resinProfile === undefined
          ? {}
          : { resinProfile: input.resinProfile }),
        sha256,
        sizeBytes: input.bytes.length,
        plateCount: parsed.plateCount,
        ...(parsed.metadata === undefined ? {} : { metadata: parsed.metadata }),
        storageLocation: mode,
        agentId,
        createdAt: this.now(),
        versionNumber: 1,
      }
      const match = await uploads.find(libraryContentIdentity(candidate))
      // A repeated upload restores the file where its version keeps it, even
      // when that file was purged; a missing holder is never replaced.
      const file: LibraryFile = match?.file ?? {
        farmId: input.farmId,
        sha256,
        sizeBytes: input.bytes.length,
        mode,
        agentId,
      }
      if (file.mode === 'connector' && !file.agentId)
        return fail('service-unavailable')
      if (!(await this.store.fits(file))) return quotaExceeded
      const retain = (target: LibraryFile) =>
        this.store.retain(sha256, input.bytes, target.mode, {
          farmId: target.farmId,
          agentId: target.agentId,
        })
      await retain(file)

      // Decided again under the locks: a concurrent upload of the same file
      // may have added it since the lookup.
      const outcome = await uploads.findOrCreate({
        candidate,
        rewrite: retain,
        ...(keepsReferences
          ? {
              client: {
                appId: principal.appId,
                ...(named ? { reference: reference as string } : {}),
              },
            }
          : {}),
      })
      if (!outcome.deduplicated) {
        this.events.push({
          type: 'library.version.created',
          farmId: input.farmId,
          itemId: outcome.item.id,
          versionId: outcome.version.id,
          storageMode: mode,
          sha256,
        })
        await this.audit(
          principal,
          input.farmId,
          outcome.version.id,
          'created',
          {
            storageMode: mode,
            status: 'library.version.created',
          },
        )
      }
      return {
        ok: true,
        value: {
          item: outcome.item,
          version: versionOf(
            outcome.version,
            keepsReferences ? outcome.clientReference : undefined,
          ),
          storageMode: mode,
          deduplicated: outcome.deduplicated,
        },
      }
    } catch (error) {
      if (error instanceof LibraryQuotaExceeded) return quotaExceeded
      if (error instanceof LibraryBusy)
        return {
          ok: false,
          problem: 'service-unavailable',
          reason: 'library-busy',
        }
      return fail('service-unavailable')
    }
  }

  placeOn(versionId: string, agentId: string) {
    return this.store.placeOn(versionId, agentId)
  }

  async version(versionId: string): Promise<ResolvedLibraryVersion | null> {
    if (!uuidPattern.test(versionId)) return null
    return this.store.version(versionId)
  }

  async recordReplay(entry: {
    farmId: string
    appId: string
    printerId: string
    versionId: string
    storageMode: StorageMode
    plate?: number
    outcome: 'accepted' | 'held'
  }) {
    await this.audit(
      { appId: entry.appId },
      entry.farmId,
      entry.versionId,
      entry.outcome,
      {
        storageMode: entry.storageMode,
        status: 'replay',
        ...(entry.plate === undefined ? {} : { count: entry.plate }),
      },
    )
  }

  private async audit(
    principal: { appId: string },
    farmId: string,
    resourceId: string,
    outcome: LibraryAudit['outcome'],
    details: LibraryAudit['details'],
  ) {
    const entry: LibraryAudit = {
      farmId,
      appId: principal.appId,
      action: 'library.changed',
      resourceType: 'library',
      resourceId,
      outcome,
      details,
    }
    this.audits.push(entry)
    await this.store.insertAudit(entry, this.now())
  }
}

interface MemoryRow extends NewLibraryVersion {
  title: string
  /** Set by `softDeleteVersion`; such a version is no longer listed. */
  deletedAt?: number
}

/** In-process library. Server mode keeps the bytes; connector mode keeps none. */
export class MemoryLibraryStore implements IntegrationLibraryStore {
  readonly modes = new Map<string, StorageMode>()
  readonly agents = new Map<string, string>()
  readonly bytes = new Map<string, Uint8Array>()
  quotaBytes = defaultQuotaBytes()
  private readonly rows: MemoryRow[] = []

  async getMode(farmId: string) {
    return this.modes.get(farmId) ?? 'connector'
  }
  async setMode(farmId: string, mode: StorageMode) {
    await this.serialized(farmId, async () => {
      this.modes.set(farmId, mode)
    })
  }
  async agentFor(farmId: string) {
    return this.agents.get(farmId) ?? null
  }
  private view(row: MemoryRow, mode: StorageMode): LibraryItemView {
    return {
      id: row.itemId,
      farmId: row.farmId,
      title: row.title,
      storageMode: mode,
      latest: {
        id: row.id,
        itemId: row.itemId,
        versionNumber: row.versionNumber,
        sha256: row.sha256,
        sizeBytes: row.sizeBytes,
        storageLocation: row.storageLocation,
        originalName: row.originalName,
        kind: row.kind,
        ...(row.resinProfile === undefined
          ? {}
          : { resinProfile: row.resinProfile }),
        plateCount: row.plateCount,
        createdAt: row.createdAt,
      },
    }
  }
  async list(
    farmId: string,
    after: { createdAt: number; id: string } | null,
    limit: number,
  ) {
    const mode = await this.getMode(farmId)
    return this.rows
      .filter((row) => row.farmId === farmId)
      .sort(
        (a, b) => b.createdAt - a.createdAt || b.itemId.localeCompare(a.itemId),
      )
      .filter(
        (row) =>
          !after ||
          row.createdAt < after.createdAt ||
          (row.createdAt === after.createdAt && row.itemId < after.id),
      )
      .slice(0, limit)
      .map((row) => this.view(row, mode))
  }
  async getItem(itemId: string) {
    const row = this.rows.find((entry) => entry.itemId === itemId)
    if (!row) return null
    return this.view(row, await this.getMode(row.farmId))
  }
  async version(versionId: string) {
    const row = this.rows.find((entry) => entry.id === versionId)
    if (!row) return null
    return {
      id: row.id,
      farmId: row.farmId,
      sha256: row.sha256,
      sizeBytes: row.sizeBytes,
      displayName: row.originalName,
      ...(row.resinProfile === undefined
        ? {}
        : { resinProfile: row.resinProfile }),
      storageMode: row.storageLocation,
      ...(row.agentId === null ? {} : { agentId: row.agentId }),
      plateCount: row.plateCount,
    }
  }
  async fits(file: LibraryFile) {
    const here = this.rows.filter(
      (row) =>
        row.farmId === file.farmId &&
        row.storageLocation === file.mode &&
        row.agentId === file.agentId,
    )
    if (here.some((row) => row.sha256 === file.sha256)) return true
    const used = new Map(here.map((row) => [row.sha256, row.sizeBytes]))
    return checkQuota(
      file.mode,
      {
        usedBytes: [...used.values()].reduce((sum, size) => sum + size, 0),
        quotaBytes: this.quotaBytes,
      },
      file.sizeBytes,
    ).ok
  }
  /** Connector mode keeps no bytes here, so there is nothing to copy. */
  async placeOn(): Promise<LibraryPlacement> {
    return 'ready'
  }
  async retain(sha256: string, bytes: Uint8Array, mode: StorageMode) {
    if (mode === 'server') this.bytes.set(sha256, bytes)
    else this.bytes.delete(sha256)
  }
  async addVersion(version: NewLibraryVersion) {
    this.rows.push(version)
    if (version.storageLocation === 'connector')
      this.bytes.delete(version.sha256)
    return this.view(version, await this.getMode(version.farmId))
  }
  async insertAudit() {}

  /** Whether a row has this content identity, as Postgres decides it. */
  private matches(row: MemoryRow, identity: LibraryContentIdentity) {
    if (
      row.farmId !== identity.farmId ||
      row.deletedAt !== undefined ||
      row.sha256 !== identity.sha256 ||
      row.storageLocation !== identity.storageLocation
    )
      return false
    const { format } = identity
    return format.kind === 'resin'
      ? row.resinProfile === format.resinProfile &&
          resinArtifactFormatFor(row.originalName)?.extension ===
            format.extension
      : row.kind === format.kind && row.resinProfile === undefined
  }
  private async match(
    identity: LibraryContentIdentity,
  ): Promise<LibraryContentMatch | null> {
    const row = this.rows
      .filter((entry) => this.matches(entry, identity))
      .sort(
        (a, b) =>
          a.createdAt - b.createdAt ||
          a.versionNumber - b.versionNumber ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )[0]
    if (!row) return null
    const { latest: version, ...item } = this.view(
      row,
      await this.getMode(row.farmId),
    )
    return {
      item,
      version,
      file: {
        farmId: row.farmId,
        sha256: row.sha256,
        sizeBytes: row.sizeBytes,
        mode: row.storageLocation,
        agentId: row.agentId,
      },
    }
  }
  /** The tail of each farm's uploads, standing in for the farm lock. */
  private readonly uploading = new Map<string, Promise<void>>()
  private serialized<T>(farmId: string, work: () => Promise<T>): Promise<T> {
    const run = (this.uploading.get(farmId) ?? Promise.resolve()).then(work)
    const tail = run.then(
      () => {},
      () => {},
    )
    this.uploading.set(farmId, tail)
    void tail.then(() => {
      if (this.uploading.get(farmId) === tail) this.uploading.delete(farmId)
    })
    return run
  }
  /**
   * Client references by app, farm and version, apart from the version rows
   * and their content identity.
   */
  private readonly references = new Map<string, string>()
  private static referenceKey(
    appId: string,
    farmId: string,
    versionId: string,
  ) {
    return JSON.stringify([appId, farmId, versionId])
  }
  /**
   * Inside `serialized`: attaches the first reference of an app to a version
   * and returns the app's reference after that.
   */
  private associate(
    client: { appId: string; reference?: string } | undefined,
    farmId: string,
    versionId: string,
  ) {
    if (!client) return {}
    const key = MemoryLibraryStore.referenceKey(client.appId, farmId, versionId)
    if (client.reference !== undefined && !this.references.has(key))
      this.references.set(key, client.reference)
    const kept = this.references.get(key)
    return kept === undefined ? {} : { clientReference: kept }
  }
  readonly uploads: IntegrationLibraryUploads = {
    find: (identity) => this.match(identity),
    clientReferences: async ({ farmId, appId, versionIds }) => {
      const found = new Map<string, string>()
      for (const versionId of versionIds) {
        const kept = this.references.get(
          MemoryLibraryStore.referenceKey(appId, farmId, versionId),
        )
        const live = this.rows.some(
          (row) => row.id === versionId && row.farmId === farmId,
        )
        if (kept !== undefined && live) found.set(versionId, kept)
      }
      return found
    },
    findOrCreate: ({ candidate, rewrite, client }) =>
      this.serialized(candidate.farmId, async () => {
        const match = await this.match(libraryContentIdentity(candidate))
        if (
          !match &&
          (await this.getMode(candidate.farmId)) !== candidate.storageLocation
        )
          throw new Error('library storage mode changed')
        const file: LibraryFile = match?.file ?? {
          farmId: candidate.farmId,
          sha256: candidate.sha256,
          sizeBytes: candidate.sizeBytes,
          mode: candidate.storageLocation,
          agentId: candidate.agentId,
        }
        if (!(await this.fits(file))) throw new LibraryQuotaExceeded()
        // Server mode keeps the bytes here; a missing file is written again.
        if (file.mode === 'server' && !this.bytes.has(file.sha256))
          await rewrite(file)
        if (match)
          return {
            item: match.item,
            version: match.version,
            deduplicated: true,
            ...this.associate(client, candidate.farmId, match.version.id),
          }
        // Nothing is recorded until the file is kept.
        this.rows.push(candidate)
        const { latest: version, ...item } = this.view(
          candidate,
          await this.getMode(candidate.farmId),
        )
        return {
          item,
          version,
          deduplicated: false,
          ...this.associate(client, candidate.farmId, candidate.id),
        }
      }),
  }

  async versions({
    farmId,
    itemId,
    after,
    limit,
  }: LibraryVersionPageQuery): Promise<LibraryVersionView[]> {
    const mode = await this.getMode(farmId)
    return this.rows
      .filter(
        (row) =>
          row.farmId === farmId &&
          row.itemId === itemId &&
          row.deletedAt === undefined,
      )
      .sort(
        (a, b) =>
          b.versionNumber - a.versionNumber ||
          (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      )
      .filter(
        (row) =>
          !after ||
          row.versionNumber < after.versionNumber ||
          (row.versionNumber === after.versionNumber && row.id < after.id),
      )
      .slice(0, limit)
      .map((row) => this.view(row, mode).latest)
  }
  async thumbnail(versionId: string): Promise<LibraryThumbnailRecord | null> {
    const row = this.rows.find(
      (entry) => entry.id === versionId && entry.deletedAt === undefined,
    )
    if (!row) return null
    const thumbnail = row.metadata?.thumbnail
    return {
      farmId: row.farmId,
      sha256: row.sha256,
      thumbnail: thumbnail
        ? { mimeType: thumbnail.mimeType, data: thumbnail.data }
        : null,
    }
  }

  /** Item metadata beside the version rows; a title change is applied to them. */
  readonly metadata = new Map<
    string,
    { tags: string[]; notes: string; metadataRevision: number }
  >()
  /** Audit entries kept with an applied metadata change. */
  readonly metadataAudits: LibraryAudit[] = []
  /** Refuses the metadata audit, which must leave the item unchanged. */
  failMetadataAudit = false

  private metadataOf(
    farmId: string,
    itemId: string,
  ): LibraryItemMetadata | null {
    const row = this.rows.find(
      (entry) => entry.itemId === itemId && entry.farmId === farmId,
    )
    if (!row) return null
    const kept = this.metadata.get(itemId) ?? {
      tags: [],
      notes: '',
      metadataRevision: 0,
    }
    return {
      id: itemId,
      title: row.title,
      tags: kept.tags,
      archived: false,
      createdAt: row.createdAt,
      notes: kept.notes,
      metadataRevision: kept.metadataRevision,
    }
  }

  readonly itemMetadata: IntegrationItemMetadataStore = {
    farmOf: async (itemId) =>
      this.rows.find((entry) => entry.itemId === itemId)?.farmId ?? null,
    read: async ({ farmId, itemId }) => this.metadataOf(farmId, itemId),
    update: async ({ farmId, itemId, patch, audit }) => {
      const current = this.metadataOf(farmId, itemId)
      if (!current) return { ok: false, reason: 'not-found' }
      if (current.metadataRevision !== patch.expectedMetadataRevision)
        return { ok: false, reason: 'stale-revision' }
      if (current.metadataRevision >= Number.MAX_SAFE_INTEGER)
        return { ok: false, reason: 'revision-exhausted' }
      const item: LibraryItemMetadata = {
        ...current,
        title: patch.title ?? current.title,
        tags: patch.tags ?? current.tags,
        notes: patch.notes ?? current.notes,
        metadataRevision: current.metadataRevision + 1,
      }
      // The audit is stored first: a refused audit leaves the item unchanged.
      const entry = audit({
        farmId,
        itemId,
        priorRevision: current.metadataRevision,
        newRevision: item.metadataRevision,
        fields: patch.fields,
      })
      if (this.failMetadataAudit) throw new Error('audit storage unavailable')
      this.metadataAudits.push(entry)
      this.metadata.set(itemId, {
        tags: item.tags,
        notes: item.notes,
        metadataRevision: item.metadataRevision,
      })
      this.rows.forEach((row, index) => {
        if (row.itemId === itemId)
          this.rows[index] = { ...row, title: item.title }
      })
      return { ok: true, item }
    },
  }

  /** Test seed: soft-deletes a version, as the farm library does. */
  softDeleteVersion(versionId: string, deletedAt: number) {
    this.rows.forEach((row, index) => {
      if (row.id === versionId && row.deletedAt === undefined)
        this.rows[index] = { ...row, deletedAt }
    })
  }

  /** Test seed. `bytes` are kept only in server mode. */
  seed(version: NewLibraryVersion, bytes?: Uint8Array) {
    this.rows.push(version)
    if (bytes && version.storageLocation === 'server')
      this.bytes.set(version.sha256, bytes)
  }
}

export function libraryJobFileUrl(versionId: string) {
  return `https://library.openfarm.dev/versions/${versionId}`
}
