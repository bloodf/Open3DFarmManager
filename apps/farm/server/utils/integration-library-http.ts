import { parseBoundedJson } from '@open3dfarmmanager/farm-protocol'
import { resinArtifactFormats } from '../../../../packages/shared/src/print-file/resin-artifacts.ts'
import { useRuntimeConfig } from 'nuxt/server'
import type { IntegrationPrincipal } from './integration-auth.ts'
import { uuidPattern } from './integration-auth.ts'
import { integrationBase, integrationProblem } from './integration-auth-http.ts'
import {
  isClientReference,
  type LibraryProblem,
} from '../services/integration-library.ts'
import { integrationLibraryRuntime } from './integration-jobs-runtime.ts'
import {
  ITEM_METADATA_JSON_LIMITS,
  itemMetadataPatchSchema,
  type ItemMetadataPatch,
} from './library/item-metadata.ts'

const DEFAULT_MAX = 512 * 1024 * 1024

class TooLarge extends Error {}

export function libraryUploadLimit(config: object) {
  const library = 'library' in config ? config.library : undefined
  const value =
    library && typeof library === 'object' && 'maxUploadBytes' in library
      ? library.maxUploadBytes
      : undefined
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : DEFAULT_MAX
}

function libraryEnabled(config: object) {
  const library = 'library' in config ? config.library : undefined
  return (
    !!library &&
    typeof library === 'object' &&
    'enabled' in library &&
    library.enabled === true
  )
}

function problem(code: LibraryProblem, headers?: HeadersInit) {
  return integrationProblem(code, headers)
}

async function readBounded(request: Request, max: number) {
  const reader = request.body?.getReader()
  if (!reader) throw new SyntaxError('empty')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.length
      if (size > max) throw new TooLarge()
      chunks.push(chunk.value)
    }
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}

function decodeBase64(value: string) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 === 1)
    return null
  const bytes = Buffer.from(value, 'base64')
  if (
    bytes.length === 0 ||
    bytes.toString('base64').replace(/=+$/u, '') !== value.replace(/=+$/u, '')
  )
    return null
  return new Uint8Array(bytes)
}

function queryOf(url: string) {
  const params = new URL(url).searchParams
  const keys = [...params.keys()]
  return { params, keys }
}

function runtimeService() {
  return integrationLibraryRuntime()
}

export async function listIntegrationLibrary(
  request: Request,
  principal: IntegrationPrincipal,
  headers?: HeadersInit,
) {
  const { params, keys } = queryOf(request.url)
  const farms = params.getAll('farmId')
  const limits = params.getAll('limit')
  const cursors = params.getAll('cursor')
  const farmId = farms[0]?.toLowerCase()
  const limit = limits[0] ?? '50'
  const cursor = cursors[0] ?? null
  if (
    keys.some((key) => !['farmId', 'limit', 'cursor'].includes(key)) ||
    farms.length !== 1 ||
    limits.length > 1 ||
    cursors.length > 1 ||
    !farmId ||
    !uuidPattern.test(farmId) ||
    !/^(?:[1-9]\d?|100)$/.test(limit) ||
    (cursor !== null && !/^[A-Za-z0-9_-]{1,512}$/.test(cursor))
  )
    return integrationProblem('invalid-request', headers)
  try {
    const { service } = await runtimeService()
    const result = await service.list(principal, farmId, cursor, Number(limit))
    if (!result.ok) return problem(result.problem, headers)
    return { ...result.value, resinArtifactFormats }
  } catch {
    return integrationProblem('service-unavailable', headers)
  }
}

export async function readIntegrationLibraryItem(
  principal: IntegrationPrincipal,
  itemId: string,
  headers?: HeadersInit,
) {
  try {
    const { service } = await runtimeService()
    const result = await service.get(principal, itemId.toLowerCase())
    if (!result.ok) return problem(result.problem, headers)
    return result.value
  } catch {
    return integrationProblem('service-unavailable', headers)
  }
}

/**
 * GET /library/{itemId}/versions. Only `limit` and `cursor`, each at most once.
 * The service checks the cursor and authorizes the item's farm before any
 * version is read.
 */
export async function listIntegrationLibraryVersions(
  request: Request,
  principal: IntegrationPrincipal,
  itemId: string,
  headers?: HeadersInit,
) {
  const { params, keys } = queryOf(request.url)
  const limits = params.getAll('limit')
  const cursors = params.getAll('cursor')
  const limit = limits[0] ?? '50'
  const cursor = cursors[0] ?? null
  if (
    keys.some((key) => !['limit', 'cursor'].includes(key)) ||
    limits.length > 1 ||
    cursors.length > 1 ||
    !/^(?:[1-9]\d?|100)$/.test(limit) ||
    (cursor !== null && !/^[A-Za-z0-9_-]{1,512}$/.test(cursor))
  )
    return integrationProblem('invalid-request', headers)
  try {
    const { service } = await runtimeService()
    const result = await service.versions(
      principal,
      itemId.toLowerCase(),
      cursor,
      Number(limit),
    )
    if (!result.ok) return problem(result.problem, headers)
    return result.value
  } catch {
    return integrationProblem('service-unavailable', headers)
  }
}

/** Metadata responses describe a mutable resource: never cached. */
function noStore(headers?: HeadersInit) {
  const responseHeaders = new Headers(headers)
  responseHeaders.set('cache-control', 'no-store')
  return responseHeaders
}

/** GET /library/{itemId}/metadata. The service checks the grant before reading. */
export async function readIntegrationLibraryItemMetadata(
  request: Request,
  principal: IntegrationPrincipal,
  itemId: string,
  headers?: HeadersInit,
) {
  if (new URL(request.url).search)
    return integrationProblem('invalid-request', headers)
  try {
    const { service } = await runtimeService()
    const result = await service.itemMetadata(principal, itemId.toLowerCase())
    if (!result.ok) return problem(result.problem, headers)
    return Response.json(result.value, { headers: noStore(headers) })
  } catch {
    return integrationProblem('service-unavailable', headers)
  }
}

/**
 * PATCH /library/{itemId}/metadata. The body is read within the same bounded
 * JSON limits and schema as the farm library's item editor. A compare-and-set
 * change: no Idempotency-Key, and a stale revision answers 409.
 */
export async function patchIntegrationLibraryItemMetadata(
  request: Request,
  principal: IntegrationPrincipal,
  itemId: string,
  headers?: HeadersInit,
) {
  if (new URL(request.url).search)
    return integrationProblem('invalid-request', headers)
  if (
    request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
      'application/json' ||
    request.headers.has('content-encoding')
  )
    return integrationProblem('unsupported-media-type', headers)
  let body: unknown
  try {
    const raw = await readBounded(request, ITEM_METADATA_JSON_LIMITS.maxBytes)
    body = parseBoundedJson(
      new TextDecoder('utf-8', { fatal: true }).decode(raw),
      ITEM_METADATA_JSON_LIMITS,
    )
  } catch (error) {
    return integrationProblem(
      error instanceof TooLarge ? 'payload-too-large' : 'invalid-request',
      headers,
    )
  }
  const parsed = itemMetadataPatchSchema.safeParse(body)
  if (!parsed.success) return integrationProblem('invalid-request', headers)
  const { expectedMetadataRevision, title, tags, notes } = parsed.data
  const change: ItemMetadataPatch = {
    expectedMetadataRevision,
    ...(title === undefined ? {} : { title }),
    ...(tags === undefined ? {} : { tags }),
    ...(notes === undefined ? {} : { notes }),
  }
  try {
    const { service } = await runtimeService()
    const result = await service.updateItemMetadata(
      principal,
      itemId.toLowerCase(),
      change,
    )
    if (!result.ok) return problem(result.problem, headers)
    return Response.json(result.value, { headers: noStore(headers) })
  } catch {
    return integrationProblem('service-unavailable', headers)
  }
}

/** True when an If-None-Match value names this ETag (weak comparison) or `*`. */
function matchesEtag(header: string | null, etag: string) {
  if (header === null) return false
  return header
    .split(',')
    .map((tag) => tag.trim())
    .some((tag) => tag === '*' || tag === etag || tag === `W/${etag}`)
}

/**
 * GET /library/versions/{versionId}/thumbnail. The service authorizes before
 * any image metadata, ETag or 304 is produced. The ETag is the version's
 * immutable file hash. Every use revalidates, so a revoked grant stops a
 * cached copy from being reused.
 */
export async function readIntegrationLibraryThumbnail(
  request: Request,
  principal: IntegrationPrincipal,
  versionId: string,
  headers?: HeadersInit,
) {
  if (new URL(request.url).search)
    return integrationProblem('invalid-request', headers)
  try {
    const { service } = await runtimeService()
    const result = await service.thumbnail(principal, versionId.toLowerCase())
    if (!result.ok) return problem(result.problem, headers)
    const etag = `"${result.value.sha256}"`
    const responseHeaders = new Headers(headers)
    responseHeaders.set('cache-control', 'private, no-cache')
    responseHeaders.set('etag', etag)
    responseHeaders.set('vary', 'Authorization')
    responseHeaders.set('x-content-type-options', 'nosniff')
    if (matchesEtag(request.headers.get('if-none-match'), etag))
      return new Response(null, { status: 304, headers: responseHeaders })
    responseHeaders.set('content-type', result.value.mimeType)
    responseHeaders.set('content-length', String(result.value.bytes.length))
    return new Response(result.value.bytes, {
      status: 200,
      headers: responseHeaders,
    })
  } catch {
    return integrationProblem('service-unavailable', headers)
  }
}

export async function readIntegrationLibrarySettings(
  request: Request,
  principal: IntegrationPrincipal,
  headers?: HeadersInit,
) {
  const { params, keys } = queryOf(request.url)
  const farms = params.getAll('farmId')
  const farmId = farms[0]?.toLowerCase()
  if (
    keys.some((key) => key !== 'farmId') ||
    farms.length !== 1 ||
    !farmId ||
    !uuidPattern.test(farmId)
  )
    return integrationProblem('invalid-request', headers)
  try {
    const { service } = await runtimeService()
    const result = await service.settings(principal, farmId)
    if (!result.ok) return problem(result.problem, headers)
    return result.value
  } catch {
    return integrationProblem('service-unavailable', headers)
  }
}

export async function patchIntegrationLibrarySettings(
  request: Request,
  principal: IntegrationPrincipal,
  headers?: HeadersInit,
) {
  if (new URL(request.url).search)
    return integrationProblem('invalid-request', headers)
  if (
    request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
      'application/json' ||
    request.headers.has('content-encoding')
  )
    return integrationProblem('unsupported-media-type', headers)
  let body: unknown
  try {
    const raw = await readBounded(request, 16 * 1024)
    body = JSON.parse(raw.toString('utf8'))
  } catch (error) {
    return integrationProblem(
      error instanceof TooLarge ? 'payload-too-large' : 'invalid-request',
      headers,
    )
  }
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return integrationProblem('invalid-request', headers)
  const record = body as Record<string, unknown>
  if (
    Object.keys(record).some(
      (key) => !['farmId', 'storageMode'].includes(key),
    ) ||
    typeof record.farmId !== 'string'
  )
    return integrationProblem('invalid-request', headers)
  try {
    const { service } = await runtimeService()
    const result = await service.setSettings(
      principal,
      record.farmId.toLowerCase(),
      record.storageMode,
    )
    if (!result.ok) return problem(result.problem, headers)
    return result.value
  } catch {
    return integrationProblem('service-unavailable', headers)
  }
}

export async function uploadIntegrationLibrary(
  request: Request,
  principal: IntegrationPrincipal,
  headers?: HeadersInit,
) {
  if (new URL(request.url).search)
    return integrationProblem('invalid-request', headers)
  if (
    request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
      'application/json' ||
    request.headers.has('content-encoding')
  )
    return integrationProblem('unsupported-media-type', headers)
  const maxBytes = libraryUploadLimit(useRuntimeConfig())
  let body: unknown
  try {
    const raw = await readBounded(
      request,
      Math.min(32 * 1024 * 1024, maxBytes * 2 + 65_536),
    )
    // Malformed UTF-8 is refused, never replaced: string fields such as
    // `clientReference` are kept exactly as sent. A leading BOM is kept, so
    // it is still refused as before.
    body = JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw),
    )
  } catch (error) {
    return integrationProblem(
      error instanceof TooLarge ? 'payload-too-large' : 'invalid-request',
      headers,
    )
  }
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return integrationProblem('invalid-request', headers)
  const record = body as Record<string, unknown>
  if (
    Object.keys(record).some(
      (key) =>
        ![
          'farmId',
          'name',
          'contentBase64',
          'resinProfile',
          'clientReference',
        ].includes(key),
    ) ||
    typeof record.farmId !== 'string' ||
    typeof record.name !== 'string' ||
    typeof record.contentBase64 !== 'string' ||
    ('resinProfile' in record && typeof record.resinProfile !== 'string') ||
    // Opaque and kept exactly as sent; null and non-strings are refused.
    ('clientReference' in record && !isClientReference(record.clientReference))
  )
    return integrationProblem('invalid-request', headers)
  const bytes = decodeBase64(record.contentBase64)
  if (!bytes) return integrationProblem('invalid-request', headers)
  try {
    const { service } = await runtimeService()
    const result = await service.upload(
      principal,
      {
        farmId: record.farmId.toLowerCase(),
        name: record.name,
        bytes,
        ...(typeof record.resinProfile === 'string'
          ? { resinProfile: record.resinProfile }
          : {}),
        ...('clientReference' in record
          ? { clientReference: record.clientReference }
          : {}),
      },
      maxBytes,
    )
    if (!result.ok)
      return integrationProblem(
        result.problem,
        headers,
        result.problem === 'service-unavailable' &&
          !libraryEnabled(useRuntimeConfig())
          ? [{ pointer: '', detail: 'Biblioteca desativada nesta instalação.' }]
          : result.reason
            ? [
                {
                  pointer:
                    result.reason === 'library-busy'
                      ? ''
                      : result.reason === 'profile-mismatch'
                        ? '/resinProfile'
                        : result.reason === 'quota-exceeded'
                          ? '/contentBase64'
                          : '/name',
                  detail: result.reason,
                },
              ]
            : undefined,
      )
    const responseHeaders = new Headers(headers)
    responseHeaders.set('cache-control', 'no-store')
    responseHeaders.set(
      'location',
      `${integrationBase}/library/${result.value.item.id}`,
    )
    return Response.json(result.value, {
      status: 201,
      headers: responseHeaders,
    })
  } catch {
    return integrationProblem('service-unavailable', headers)
  }
}
