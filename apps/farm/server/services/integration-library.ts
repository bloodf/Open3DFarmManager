import {
  resinArtifactFormatFor,
  validateResinArtifactContract,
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
  outcome: 'created' | 'accepted' | 'held'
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
    bytes.toString('base64').replace(/=+$/u, '') !==
      data.replace(/=+$/u, '')
  )
    return null
  const signature = mimeType === 'image/png' ? PNG_SIGNATURE : JPEG_SIGNATURE
  if (signature.some((byte, index) => bytes[index] !== byte)) return null
  return { mimeType, bytes: new Uint8Array(bytes) }
}

function itemOf(row: LibraryItemView): LibraryItemView {
  return {
    id: row.id,
    farmId: row.farmId,
    title: row.title,
    storageMode: row.storageMode,
    latest: row.latest,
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
      const page = rows.slice(0, limit).map(itemOf)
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
      return { ok: true, value: itemOf(item) }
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
      const existing = (
        await this.store.list(input.farmId, null, MAX_PAGE)
      ).find(
        (item) =>
          item.latest.sha256 === sha256 &&
          item.latest.storageLocation === mode &&
          item.latest.kind === kind &&
          item.latest.resinProfile === input.resinProfile &&
          (!resin ||
            resinArtifactFormatFor(item.latest.originalName)?.extension ===
              resin.extension),
      )
      // A repeated upload restores the file where its version looks for it.
      const holder =
        existing && mode === 'connector'
          ? ((await this.store.version(existing.latest.id))?.agentId ?? agentId)
          : agentId
      if (
        !existing &&
        !(await this.store.fits({
          farmId: input.farmId,
          sha256,
          sizeBytes: input.bytes.length,
          mode,
          agentId,
        }))
      )
        return quotaExceeded
      const retain = () =>
        this.store.retain(sha256, input.bytes, mode, {
          farmId: input.farmId,
          agentId: holder,
        })
      await retain()

      const now = this.now()
      const saved =
        existing ??
        (await this.store.addVersion(
          {
            id: randomUUID(),
            itemId: randomUUID(),
            farmId: input.farmId,
            title:
              input.name.slice(0, input.name.lastIndexOf('.')).trim() ||
              input.name,
            originalName: input.name,
            kind,
            ...(input.resinProfile === undefined
              ? {}
              : { resinProfile: input.resinProfile }),
            sha256,
            sizeBytes: input.bytes.length,
            plateCount: parsed.plateCount,
            ...(parsed.metadata === undefined
              ? {}
              : { metadata: parsed.metadata }),
            storageLocation: mode,
            agentId,
            createdAt: now,
            versionNumber: 1,
          },
          retain,
        ))
      if (!existing) {
        this.events.push({
          type: 'library.version.created',
          farmId: input.farmId,
          itemId: saved.id,
          versionId: saved.latest.id,
          storageMode: mode,
          sha256,
        })
        await this.audit(principal, input.farmId, saved.latest.id, 'created', {
          storageMode: mode,
          status: 'library.version.created',
        })
      }
      const { latest, ...item } = saved
      return {
        ok: true,
        value: {
          item,
          version: latest,
          storageMode: mode,
          deduplicated: existing !== undefined,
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
    this.modes.set(farmId, mode)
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
  async thumbnail(versionId: string): Promise<LibraryThumbnailRecord | null> {
    const row = this.rows.find((entry) => entry.id === versionId)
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
