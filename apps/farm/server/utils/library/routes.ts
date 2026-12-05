import { createError, type RequestEvent } from 'nuxt/server'
import { z } from 'zod'
import { parseBoundedJson } from '@open3dfarmmanager/farm-protocol'
import { createLogger } from '@open3dfarmmanager/shared'
import {
  authenticatedSession,
  authResponse,
  sealedSessionRecordId,
} from '../../services/authenticated-session.ts'
import { readPrinterAssignmentBody } from '../../services/printer-assignments.ts'
import { checkMutationOrigin } from '../auth/boundary.ts'
import { authRuntime, type AuthRuntime } from '../auth/runtime.ts'
import { inventoryUuid } from '../../storage/postgres-connector-inventory.ts'
import { BlobStoreError, type BlobStore } from './blob-store.ts'
import { blobSource, defined, ingest, type RangeSource } from './ingest.ts'
import {
  ITEM_METADATA_JSON_LIMITS,
  itemMetadataPatchSchema,
} from './item-metadata.ts'
import {
  selectedFaceAnalysis,
  readSelectedFaceAnalysisBody,
} from './selected-face-analysis-route.ts'
import { meshPreview, readMeshPreviewBody } from './mesh-preview-route.ts'
import {
  organizerPreview,
  readOrganizerPreviewBody,
} from './organizer-preview-route.ts'
import { libraryRuntime } from './runtime.ts'
import {
  DEFAULT_TAG_SUGGESTION_LIMIT,
  MAX_TAG_LENGTH,
  MAX_TAG_SUGGESTION_LIMIT,
  type LibraryCursor,
  type LibraryFailure,
  type LibraryVersion,
  type PostgresLibrary,
} from './store.ts'

const log = createLogger('farm-library')

/** Hard cap of one uploaded file. */
export const LIBRARY_MAX_UPLOAD_BYTES = 512 * 1024 * 1024
const DEFAULT_PAGE = 50
const MAX_PAGE = 100

export type LibraryStore = Pick<
  PostgresLibrary,
  | 'requestReplay'
  | 'getItemMetadata'
  | 'updateItemMetadata'
  | 'getSettings'
  | 'getUsage'
  | 'setSettings'
  | 'uploadContext'
  | 'addVersion'
  | 'searchItems'
  | 'getTagSuggestions'
  | 'getVersion'
  | 'getVersionBySha256'
  | 'listVersions'
  | 'softDeleteVersion'
  | 'discardUnused'
>

/**
 * Connector-mode transport: the server streams the bytes through to the
 * Connector and keeps none of them. Parsing reads ranges back from the Connector.
 */
export interface ConnectorLibraryRelay {
  put(input: {
    farmId: string
    agentId: string
    body: AsyncIterable<Uint8Array>
    maxBytes: number
  }): Promise<{ sha256: string; size: number; created: boolean }>
  read(input: {
    farmId: string
    agentId: string
    sha256: string
    offset: number
    length: number
  }): Promise<Uint8Array>
  /** Drops a file this upload just created and no version references. */
  discard(input: {
    farmId: string
    agentId: string
    sha256: string
  }): Promise<void>
}

export interface LibraryRuntime {
  store: LibraryStore
  /** Server mode storage; absent when `OPENFARM_LIBRARY_DIR` is not configured. */
  blobs?: Pick<BlobStore, 'put' | 'read' | 'remove'>
  /** Connector mode transport; absent until a Connector link is wired. */
  relay?: ConnectorLibraryRelay
}

export type LibraryOperation =
  | 'item-metadata'
  | 'item-metadata-update'
  | 'list'
  | 'tags'
  | 'upload'
  | 'get'
  | 'replay-request'
  | 'replay-source'
  | 'thumbnail'
  | 'delete'
  | 'versions'
  | 'settings'
  | 'settings-update'
  | 'organize-preview'
  | 'mesh-preview'
  | 'selected-face-analysis'

const METHOD: Record<LibraryOperation, string> = {
  'item-metadata': 'GET',
  'item-metadata-update': 'PATCH',
  list: 'GET',
  tags: 'GET',
  upload: 'POST',
  get: 'GET',
  'replay-source': 'GET',
  'replay-request': 'POST',
  thumbnail: 'GET',
  delete: 'DELETE',
  versions: 'GET',
  settings: 'GET',
  'settings-update': 'PUT',
  'organize-preview': 'POST',
  'mesh-preview': 'POST',
  'selected-face-analysis': 'POST',
}
const MUTATIONS: LibraryOperation[] = [
  'replay-request',
  'upload',
  'delete',
  'settings-update',
  'item-metadata-update',
]
/**
 * The previews are reads, but POSTs that spend a bounded server resource:
 * they keep the mutation origin and encoding boundary.
 */
const ORIGIN_CHECKED: LibraryOperation[] = [
  ...MUTATIONS,
  'organize-preview',
  'mesh-preview',
  'selected-face-analysis',
]

const invalid = (message = 'Solicitação inválida.') =>
  createError({ status: 400, message })

/** E8.6: a farm the caller is not in is unknown for reads and forbidden for writes. */
function failure(
  reason: LibraryFailure['reason'] | 'conflict',
  mutation: boolean,
  message?: string,
): never {
  switch (reason) {
    case 'invalid-input':
      throw invalid()
    case 'unauthorized':
      throw createError({
        status: 401,
        message: 'Entre novamente para usar a biblioteca.',
      })
    case 'forbidden':
      throw mutation
        ? createError({
            status: 403,
            message: 'Esta conta não pode alterar a biblioteca desta farm.',
          })
        : createError({
            status: 404,
            message: 'Farm indisponível para esta conta.',
          })
    case 'denied':
      throw createError({
        status: 403,
        message: 'Seu papel nesta farm não permite esta ação.',
      })
    case 'not-found':
      throw createError({ status: 404, message: 'Item não encontrado.' })
    case 'stale-revision':
      throw createError({
        status: 409,
        message:
          'Os dados deste item mudaram. Recarregue o item antes de editar novamente.',
      })
    case 'mode-mismatch':
    case 'conflict':
      throw createError({
        status: 409,
        message:
          'O modo de armazenamento mudou durante o envio. Envie o arquivo novamente.',
      })
    case 'quota-exceeded':
      throw createError({
        status: 507,
        message: message ?? 'A cota da biblioteca desta farm foi atingida.',
      })
    case 'in-use':
      throw createError({
        status: 409,
        message:
          'Esta versão está em uso por um trabalho de impressão ativo ou com resultado incerto. Tente novamente quando o trabalho terminar.',
      })
    case 'storage-unavailable':
      throw createError({
        status: 503,
        message: 'Biblioteca indisponível. Tente novamente.',
      })
  }
}

const replayRequestBody = z.strictObject({
  versionId: z.string().regex(inventoryUuid),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  printerAssignmentId: z.string().regex(inventoryUuid),
  plate: z.number().int().min(1).max(1000),
})

const settingsBody = z.strictObject({
  storageMode: z.enum(['server', 'connector']).optional(),
  quotaBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  retentionDays: z.number().int().min(1).max(3650).optional(),
  keepVersions: z.number().int().min(1).max(1000).nullable().optional(),
})

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value))
/** Same bounded JSON boundary as assignment bodies, with the item notes limit. */
async function readItemMetadataBody(request: Request): Promise<unknown> {
  if (
    request.headers.get('content-type')?.split(';')[0]?.trim() !==
    'application/json'
  )
    throw createError({ status: 415, message: 'Envie os dados em JSON.' })
  const { maxBytes } = ITEM_METADATA_JSON_LIMITS
  const length = request.headers.get('content-length')
  if (
    length !== null &&
    (!/^\d{1,6}$/.test(length) || Number(length) > maxBytes)
  )
    throw createError({ status: 413, message: 'Solicitação muito grande.' })
  const reader = request.body?.getReader()
  if (!reader) throw invalid()
  const chunks: Uint8Array[] = []
  let bytes = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          createError({ status: 408, message: 'Tempo de envio esgotado.' }),
        )
        void reader.cancel().catch(() => {})
      }, 5000)
    })
    while (true) {
      const chunk = await Promise.race([reader.read(), timeout])
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > maxBytes)
        throw createError({ status: 413, message: 'Solicitação muito grande.' })
      chunks.push(chunk.value)
    }
    return parseBoundedJson(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
      ITEM_METADATA_JSON_LIMITS,
    )
  } catch (error) {
    if (error instanceof Error && 'status' in error) throw error
    throw invalid()
  } finally {
    clearTimeout(timer)
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

const searchQuery = z.strictObject({
  title: text(200).optional(),
  tag: text(64).optional(),
  printerModel: text(128).optional(),
  slicer: text(128).optional(),
  material: text(64).optional(),
  nozzle: z.coerce.number().positive().max(10).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE).optional(),
  cursor: z.string().max(256).optional(),
})
const uploadQuery = z.strictObject({
  name: text(255),
  title: text(200).optional(),
  itemId: z.string().regex(inventoryUuid).optional(),
  agentId: z.string().regex(inventoryUuid).optional(),
  notes: z.string().max(2000).optional(),
  tag: z.array(text(64)).max(32).optional(),
})
/** A suggestion prefix: trimmed, bounded like a tag, and empty is allowed. */
const tagPrefix = z.string().refine((value) => {
  const trimmed = value.trim()
  return trimmed.length <= MAX_TAG_LENGTH && !/[\p{Cc}\p{Cs}]/u.test(trimmed)
}, 'Prefixo de tag inválido.')
const tagSuggestionsQuery = z.strictObject({
  prefix: tagPrefix.optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_TAG_SUGGESTION_LIMIT)
    .optional(),
})

function query(url: string, multiple: string[] = []) {
  const out: Record<string, string | string[]> = {}
  for (const [key, value] of new URL(url).searchParams) {
    const current = out[key]
    if (!multiple.includes(key) && current !== undefined) throw invalid()
    out[key] = multiple.includes(key)
      ? [...((current as string[] | undefined) ?? []), value]
      : value
  }
  return out
}

const encodeCursor = (c: LibraryCursor) =>
  Buffer.from(JSON.stringify([c.createdAt, c.id])).toString('base64url')
function decodeCursor(value: string): LibraryCursor {
  try {
    const [createdAt, id] = JSON.parse(
      Buffer.from(value, 'base64url').toString('utf8'),
    ) as [unknown, unknown]
    if (
      typeof createdAt === 'number' &&
      Number.isSafeInteger(createdAt) &&
      typeof id === 'string' &&
      inventoryUuid.test(id)
    )
      return { createdAt, id }
  } catch {
    // fall through
  }
  throw invalid('Cursor inválido.')
}

/** A version as the API shows it: the thumbnail payload has its own route. */
function publicVersion(version: LibraryVersion) {
  const { thumbnail: _thumbnail, ...metadata } = version.metadata
  return { ...version, metadata }
}

function boundary(
  event: Pick<RequestEvent, 'req'>,
  origin: string,
  op: LibraryOperation,
) {
  if (event.req.method !== METHOD[op])
    throw createError({ status: 405, message: 'Método não permitido.' })
  if (!ORIGIN_CHECKED.includes(op)) return
  if (!checkMutationOrigin(event.req.headers.get('origin'), origin).ok)
    throw createError({
      status: 403,
      message: 'Origem da solicitação não permitida.',
    })
  if (event.req.headers.has('content-encoding'))
    throw createError({
      status: 415,
      message: 'Envie os dados sem compressão.',
    })
}

const kindOf = (name: string) => {
  const ext = /\.(gcode|3mf)$/i.exec(name)?.[1]?.toLowerCase()
  return ext === 'gcode' || ext === '3mf' ? ext : undefined
}

async function upload(
  event: Pick<RequestEvent, 'req' | 'res'>,
  runtime: LibraryRuntime,
  authority: Authority,
) {
  const { req } = event
  if (new URL(req.url).hash !== '') throw invalid()
  const parsed = uploadQuery.safeParse(query(req.url, ['tag']))
  if (!parsed.success)
    throw invalid('Informe o nome do arquivo e os dados do item.')
  const q = parsed.data
  const kind = kindOf(q.name)
  if (!kind)
    throw createError({
      status: 415,
      message: 'Envie um arquivo .gcode ou .3mf.',
    })
  if (
    req.headers.get('content-type')?.split(';')[0]?.trim() !==
    'application/octet-stream'
  )
    throw createError({
      status: 415,
      message: 'Envie o arquivo como application/octet-stream.',
    })
  const length = req.headers.get('content-length')
  if (
    length !== null &&
    (!/^\d{1,12}$/.test(length) || Number(length) > LIBRARY_MAX_UPLOAD_BYTES)
  )
    throw createError({
      status: 413,
      message: 'O arquivo excede o limite de 512 MiB.',
    })
  if (!req.body) throw invalid('Envie o conteúdo do arquivo.')

  // Refuse before any byte moves: role, mode and Connector enrolment.
  const context = await runtime.store.uploadContext({
    ...authority,
    ...(q.agentId ? { agentId: q.agentId } : {}),
  })
  if (!context.ok) return failure(context.reason, true)
  const mode = context.settings.storageMode
  const body = req.body as unknown as AsyncIterable<Uint8Array>
  const unavailable = () =>
    createError({
      status: 503,
      message:
        mode === 'server'
          ? 'Armazenamento do servidor não configurado.'
          : 'Conector indisponível para receber o arquivo.',
    })

  let stored: { sha256: string; size: number; created: boolean }
  let source: RangeSource
  let discard: () => Promise<void>
  let confirmFile: () => Promise<void>
  try {
    if (mode === 'server') {
      const blobs = runtime.blobs
      if (!blobs) throw unavailable()
      stored = await blobs.put(body, { maxBytes: LIBRARY_MAX_UPLOAD_BYTES })
      source = blobSource(blobs, stored.sha256, stored.size)
      const sha256 = stored.sha256
      discard = async () => {
        await blobs.remove(sha256)
      }
      // Opening a missing file throws.
      confirmFile = async () => {
        ;(await blobs.read(sha256)).stream.destroy()
      }
    } else {
      const relay = runtime.relay
      const agentId = q.agentId
      if (!relay || !agentId) throw unavailable()
      const common = { farmId: authority.farmId, agentId }
      stored = await relay.put({
        ...common,
        body,
        maxBytes: LIBRARY_MAX_UPLOAD_BYTES,
      })
      const { sha256, size } = stored
      source = {
        size,
        read: (offset, length) =>
          relay.read({ ...common, sha256, offset, length }),
      }
      discard = () => relay.discard({ ...common, sha256 })
      // Reading a missing file throws.
      confirmFile = async () => {
        await relay.read({ ...common, sha256, offset: 0, length: 1 })
      }
    }
  } catch (error) {
    if (error instanceof BlobStoreError && error.code === 'too-large')
      throw createError({
        status: 413,
        message: 'O arquivo excede o limite de 512 MiB.',
      })
    if (error instanceof Error && 'status' in error) throw error
    log.error('library upload failed before indexing')
    throw unavailable()
  }

  // From here a file this request created and no version references is removed.
  let keep = false
  try {
    const result = await ingest(kind, source)
    if (!result.ok) throw createError({ status: 422, message: result.reason })
    const added = await runtime.store.addVersion({
      ...authority,
      confirmFile,
      version: {
        ...(q.itemId
          ? { itemId: q.itemId }
          : {
              title:
                (q.title ?? q.name.replace(/\.(gcode|3mf)$/i, '').trim()) ||
                q.name,
            }),
        tags: q.tag ?? [],
        sha256: stored.sha256,
        sizeBytes: stored.size,
        location: mode,
        ...(mode === 'connector' ? { agentId: q.agentId! } : {}),
        originalName: q.name,
        kind,
        plateCount: result.plateCount,
        metadata: result.metadata,
        ...(q.notes ? { notes: q.notes } : {}),
      },
    })
    if (!added.ok)
      return failure(
        added.reason,
        true,
        'message' in added ? added.message : undefined,
      )
    // Keep the stored file only when the recorded version actually points to it.
    keep =
      !added.orphanedServerCopy &&
      added.version.storageLocation === mode &&
      (mode === 'server' || added.version.agentId === q.agentId)
    event.res.status = 201
    return {
      item: added.item,
      version: publicVersion(added.version),
      deduplicated: added.deduplicated,
    }
  } finally {
    // Another upload or copy of the same bytes may have recorded them by now.
    // When that cannot be checked the file stays for the retention sweep.
    if (stored.created && !keep)
      await runtime.store
        .discardUnused(
          {
            farmId: authority.farmId,
            sha256: stored.sha256,
            ...(mode === 'connector' ? { agentId: q.agentId! } : {}),
          },
          discard,
        )
        .catch(() => log.error('library cleanup failed'))
  }
}

type Authority = {
  sessionRecordId: string
  policy: { idleTimeoutMs: number }
  farmId: string
}

export async function libraryRoutes(
  event: Pick<RequestEvent, 'req' | 'res'>,
  operation: LibraryOperation,
  target: { farmId: string; versionId?: string; itemId?: string },
  dependencies?: { auth: AuthRuntime; runtime: LibraryRuntime },
) {
  authResponse(event)
  if (operation === 'selected-face-analysis')
    event.res.headers.set('Cache-Control', 'private, no-store')
  event.res.headers.set('Referrer-Policy', 'no-referrer')
  event.res.headers.set('X-Content-Type-Options', 'nosniff')
  event.res.headers.set('Vary', 'Cookie')
  const mutation = MUTATIONS.includes(operation)
  const needsVersion =
    operation === 'get' ||
    operation === 'thumbnail' ||
    operation === 'delete' ||
    operation === 'organize-preview' ||
    operation === 'mesh-preview' ||
    operation === 'selected-face-analysis'
  if (
    !inventoryUuid.test(target.farmId) ||
    (needsVersion &&
      !(target.versionId && inventoryUuid.test(target.versionId))) ||
    ((operation === 'versions' ||
      operation === 'item-metadata' ||
      operation === 'item-metadata-update') &&
      !(target.itemId && inventoryUuid.test(target.itemId)))
  )
    throw invalid()
  const auth = dependencies?.auth ?? authRuntime()
  boundary(event, auth.origin, operation)
  await authenticatedSession(event, auth)
  const sessionRecordId = await sealedSessionRecordId(event, auth)
  try {
    if (
      !(await auth.credentials.consumeLimit(
        's',
        `library:${operation}:${sessionRecordId}`,
      ))
    )
      throw createError({
        status: 429,
        message: 'Muitas tentativas. Aguarde antes de tentar novamente.',
      })
  } catch (error) {
    if (error instanceof Error && 'status' in error) throw error
    return failure('storage-unavailable', mutation)
  }
  const runtime = dependencies?.runtime ?? (await libraryRuntime())
  const authority: Authority = {
    sessionRecordId,
    policy: { idleTimeoutMs: auth.idleTimeoutMs },
    farmId: target.farmId,
  }

  if (operation === 'upload') return upload(event, runtime, authority)

  if (operation === 'replay-request') {
    if (
      event.req.headers.get('content-type')?.split(';')[0]?.trim() !==
      'application/json'
    )
      throw createError({ status: 415, message: 'Envie os dados em JSON.' })
    const length = event.req.headers.get('content-length')
    if (length !== null && (!/^\d{1,6}$/.test(length) || Number(length) > 4096))
      throw createError({ status: 413, message: 'Solicitação muito grande.' })
    const body = replayRequestBody.safeParse(
      await readPrinterAssignmentBody(event.req),
    )
    if (!body.success) throw invalid()
    const result = await runtime.store.requestReplay({
      ...authority,
      ...body.data,
    })
    if (!result.ok) return failure(result.reason, true)
    const { ok: _ok, ...receipt } = result
    return receipt
  }

  if (operation === 'item-metadata') {
    const result = await runtime.store.getItemMetadata({
      ...authority,
      itemId: target.itemId!,
    })
    if (!result.ok) return failure(result.reason, false)
    return { item: result.item }
  }

  if (operation === 'item-metadata-update') {
    const body = itemMetadataPatchSchema.safeParse(
      await readItemMetadataBody(event.req),
    )
    if (!body.success) throw invalid()
    const result = await runtime.store.updateItemMetadata({
      ...authority,
      itemId: target.itemId!,
      metadata: {
        ...defined(body.data),
        expectedMetadataRevision: body.data.expectedMetadataRevision,
      },
    })
    if (!result.ok) return failure(result.reason, true)
    return { item: result.item }
  }

  if (operation === 'settings') {
    const result = await runtime.store.getSettings(authority)
    if (!result.ok) return failure(result.reason, false)
    // Used and available space for the active mode, for the people who manage it.
    const usage = result.canManage
      ? await runtime.store.getUsage(authority)
      : undefined
    return {
      settings: result.settings,
      locations: result.locations,
      ...(usage?.ok ? { usage: usage.usage } : {}),
      canManage: result.canManage,
    }
  }

  if (operation === 'settings-update') {
    const body = settingsBody.safeParse(
      await readPrinterAssignmentBody(event.req),
    )
    if (!body.success) throw invalid()
    const result = await runtime.store.setSettings({
      ...authority,
      ...defined(body.data),
    })
    if (!result.ok) return failure(result.reason, true)
    // A switch only affects future uploads; this is where earlier files stay.
    return { settings: result.settings, locations: result.locations }
  }

  if (operation === 'list') {
    const parsed = searchQuery.safeParse(query(event.req.url))
    if (!parsed.success) throw invalid('Filtros inválidos.')
    const { limit, cursor, ...search } = parsed.data
    const result = await runtime.store.searchItems({
      ...authority,
      search: defined(search),
      limit: limit ?? DEFAULT_PAGE,
      ...(cursor ? { after: decodeCursor(cursor) } : {}),
    })
    if (!result.ok) return failure(result.reason, false)
    return {
      items: result.items.map((item) => ({
        ...item,
        latest: publicVersion(item.latest),
      })),
      nextCursor: result.next ? encodeCursor(result.next) : null,
    }
  }

  if (operation === 'tags') {
    const parsed = tagSuggestionsQuery.safeParse(query(event.req.url))
    if (!parsed.success) throw invalid('Filtros inválidos.')
    const result = await runtime.store.getTagSuggestions({
      ...authority,
      prefix: parsed.data.prefix?.trim() ?? '',
      limit: parsed.data.limit ?? DEFAULT_TAG_SUGGESTION_LIMIT,
    })
    if (!result.ok) return failure(result.reason, false)
    return { tags: result.tags }
  }

  if (operation === 'replay-source') {
    const parsed = z
      .object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) })
      .safeParse(query(event.req.url))
    if (!parsed.success) throw invalid()
    const result = await runtime.store.getVersionBySha256({
      ...authority,
      sha256: parsed.data.sha256,
    })
    if (!result.ok) return failure(result.reason, false)
    return { version: publicVersion(result.version) }
  }

  if (operation === 'versions') {
    const result = await runtime.store.listVersions({
      ...authority,
      itemId: target.itemId!,
    })
    if (!result.ok) return failure(result.reason, false)
    return { versions: result.versions.map(publicVersion) }
  }

  if (operation === 'delete') {
    const result = await runtime.store.softDeleteVersion({
      ...authority,
      versionId: target.versionId!,
    })
    if (!result.ok) return failure(result.reason, true)
    return { deleted: true, deletedAt: result.deletedAt }
  }

  if (operation === 'organize-preview') {
    // Untrusted input fails before the store and before any blob work.
    const body = await readOrganizerPreviewBody(event.req)
    const selected = await runtime.store.getVersion({
      ...authority,
      versionId: target.versionId!,
    })
    // A read: a farm this account is not in stays unknown.
    if (!selected.ok) return failure(selected.reason, false)
    return organizerPreview({
      signal: event.req.signal,
      blobs: runtime.blobs,
      version: selected.version,
      body,
    })
  }

  if (operation === 'mesh-preview' || operation === 'selected-face-analysis') {
    // Untrusted input fails before the store and before any blob work.
    const parsed =
      operation === 'mesh-preview'
        ? ({ operation, body: await readMeshPreviewBody(event.req) } as const)
        : ({
            operation,
            body: await readSelectedFaceAnalysisBody(event.req),
          } as const)
    // A read: a farm this account is not in stays unknown, and a foreign or
    // missing version is the same not-found.
    const readVersion = async () => {
      const selected = await runtime.store.getVersion({
        ...authority,
        versionId: target.versionId!,
      })
      if (!selected.ok) return failure(selected.reason, false)
      return selected.version
    }
    const version = await readVersion()
    const common = {
      signal: event.req.signal,
      blobs: runtime.blobs,
      version,
      currentVersion: readVersion,
    }
    const result =
      parsed.operation === 'mesh-preview'
        ? await meshPreview({ ...common, body: parsed.body })
        : await selectedFaceAnalysis({ ...common, body: parsed.body })
    // Geometry of one farm member's session: never stored by any cache.
    event.res.headers.set('Cache-Control', 'private, no-store')
    const headers = new Headers(event.res.headers)
    headers.set('Content-Type', 'application/json; charset=utf-8')
    return new Response(result.json, { status: result.status, headers })
  }

  const result = await runtime.store.getVersion({
    ...authority,
    versionId: target.versionId!,
  })
  if (!result.ok) return failure(result.reason, false)
  if (operation === 'get')
    return { item: result.item, version: publicVersion(result.version) }

  // Thumbnail: the hash fixes the content, so the browser may keep it.
  const thumbnail = result.version.metadata.thumbnail
  if (!thumbnail)
    throw createError({ status: 404, message: 'Miniatura indisponível.' })
  const etag = `"${result.version.sha256}"`
  const headers = new Headers({
    'Cache-Control': 'private, max-age=31536000, immutable',
    ETag: etag,
  })
  event.res.headers.delete('Pragma')
  for (const [k, v] of headers) event.res.headers.set(k, v)
  if (
    event.req.headers
      .get('if-none-match')
      ?.split(',')
      .some((t) => t.trim() === etag || t.trim() === '*')
  )
    return new Response(null, { status: 304, headers })
  headers.set('Content-Type', thumbnail.mimeType)
  return new Response(Buffer.from(thumbnail.data, 'base64'), { headers })
}
