// SPDX-License-Identifier: AGPL-3.0-or-later
import { createError } from 'nuxt/server'
import { z } from 'zod'
import { createLogger } from '@open3dfarmmanager/shared'
import {
  MESH_DISPLAY_LIMITS,
  type CompatibleMeshDisplayDTO,
  type MeshDisplayDTO,
  type MeshDisplayProfile,
  type MeshDisplayRefusalCode,
  type MeshDisplayResponse,
} from '../../../../../packages/shared/src/print-file/library-mesh-selection.ts'
import type { LibraryMeshInstanceKey } from '../../../../../packages/shared/src/print-file/3mf-mesh-read-model.ts'
import { readPrinterAssignmentBody } from '../../services/printer-assignments.ts'
import { selectedFaceAnalysisAvailability } from './selected-face-executor.ts'
import type { BlobStore } from './blob-store.ts'
import {
  readVerifiedLibraryMesh,
  type BoundLibraryMesh,
  type LibraryMeshBindingResult,
} from './organizer-mesh.ts'
import {
  ORGANIZER_SOURCE_MAX_BYTES,
  disposeVerifiedSource,
  openVerifiedLibrarySource,
  type LiveServerVersion,
} from './organizer-source.ts'

/**
 * Read-only original geometry of one plate of one authorized library version.
 *
 * The route selects the live server 3MF row the store already scoped to the
 * caller's farm, copies it through the verified-source constructor, reads it
 * with the registered source-bound mesh reader under lower-only display
 * budgets and defaults to the strict library-mesh-selection-v1 DTO. Positions are
 * the reader's plate-frame positions (world, component and plate origin
 * applied once by the reader, never again here); indices are the geometry's
 * original triangle triples. No matrix, local vertex, source byte, path or
 * snapshot handle leaves the server. Explicit v2 requests observe analysis
 * availability without reserving execution.
 *
 * Application resource bounds, not machine settings: one extraction per
 * process with no queue (429 on contention), released only after the snapshot
 * disposal settled; the 512 MiB source ceiling; a streamed 1 KiB request; and
 * a 1 MiB serialized response checked once before any response byte. Nothing
 * is written, saved or commanded.
 */

const log = createLogger('farm-library')

export const MESH_PREVIEW_BODY_MAX_BYTES = 1024
export const MESH_PREVIEW_MAX_RESPONSE_BYTES =
  MESH_DISPLAY_LIMITS.maxResponseBytes
const MAX_PLATE = 256
const SHA256 = /^[0-9a-f]{64}$/

/** Lower-only reader budgets; other parser and source limits are unchanged. */
export const MESH_PREVIEW_READER_LIMITS = Object.freeze({
  maxParsedVertices: MESH_DISPLAY_LIMITS.maxParsedVertices,
  maxTriangles: MESH_DISPLAY_LIMITS.maxTriangles,
  maxExpandedVertices: MESH_DISPLAY_LIMITS.maxExpandedVertices,
  maxExpandedTriangles: MESH_DISPLAY_LIMITS.maxExpandedTriangles,
  maxOccurrences: MESH_DISPLAY_LIMITS.maxOccurrences,
  maxComponents: MESH_DISPLAY_LIMITS.maxComponents,
  maxOutputBytes: MESH_DISPLAY_LIMITS.maxOutputBytes,
})

const previewBody = z.strictObject({
  sha256: z.string().regex(SHA256),
  plate: z.number().int().min(1).max(MAX_PLATE),
  parserProfile: z.literal('library-mesh-selection-v2').optional(),
})
export type MeshPreviewBody = z.infer<typeof previewBody>

const UNAVAILABLE =
  'A inspeção de geometria não está disponível para este arquivo.'
const TOO_LARGE = 'Este arquivo excede o limite de visualização.'
const UNSAFE = 'A geometria não pode ser exibida com segurança.'

/** Fixed pt-BR copy only; a reader or source detail never leaves the server. */
const REASONS: Partial<Record<MeshDisplayRefusalCode, string>> = {
  'limit-exceeded': TOO_LARGE,
  'response-too-large': TOO_LARGE,
  'degenerate-geometry': UNSAFE,
  'non-finite-number': UNSAFE,
  'duplicate-identity': UNSAFE,
  'source-changed': 'O arquivo mudou. Abra a versão novamente.',
  'empty-plate': 'Nenhum objeto imprimível nesta placa.',
  'plate-not-found': 'Esta placa não existe neste arquivo.',
  cancelled: 'A operação foi cancelada.',
  'storage-unavailable': 'Não foi possível carregar a geometria.',
}

const STATUS: Partial<Record<MeshDisplayRefusalCode, number>> = {
  'source-changed': 409,
  cancelled: 408,
  'storage-unavailable': 503,
}

export type MeshRefusal = Extract<
  MeshDisplayResponse<MeshDisplayProfile>,
  { ok: false }
>

export const meshRefusal = (code: MeshDisplayRefusalCode): MeshRefusal =>
  Object.freeze({ ok: false, code, reason: REASONS[code] ?? UNAVAILABLE })

/** One serialized body and its HTTP status, measured before sending. */
export interface MeshPreviewOutcome {
  readonly status: number
  readonly response: MeshDisplayResponse<MeshDisplayProfile>
  readonly json: string
}

const outcome = (
  response: MeshDisplayResponse<MeshDisplayProfile>,
  json?: string,
): MeshPreviewOutcome => ({
  status: response.ok ? 200 : (STATUS[response.code] ?? 422),
  response,
  json: json ?? JSON.stringify(response),
})

/** Per-process admission, separate from the organizer preview slot. */
let extractionInFlight = false

const unavailable = () =>
  createError({
    status: 503,
    message: 'Biblioteca indisponível. Tente novamente.',
  })

/** Strict tiny JSON body, streamed under 1 KiB; fails before store or blob work. */
export async function readMeshPreviewBody(
  request: Request,
): Promise<MeshPreviewBody> {
  if (
    request.headers.get('content-type')?.split(';')[0]?.trim() !==
    'application/json'
  )
    throw createError({ status: 415, message: 'Envie os dados em JSON.' })
  const length = request.headers.get('content-length')
  if (
    length !== null &&
    (!/^\d{1,6}$/.test(length) || Number(length) > MESH_PREVIEW_BODY_MAX_BYTES)
  )
    throw createError({ status: 413, message: 'Solicitação muito grande.' })
  const parsed = previewBody.safeParse(
    await readPrinterAssignmentBody(request, {
      maxBytes: MESH_PREVIEW_BODY_MAX_BYTES,
      maxValues: 4,
      maxDepth: 2,
    }),
  )
  if (!parsed.success)
    throw createError({ status: 400, message: 'Solicitação inválida.' })
  return parsed.data
}

/** Row preconditions, checked before admission and before any blob read. */
function precheck(
  version: LiveServerVersion,
  sha256: string,
): MeshRefusal | null {
  if (version.kind !== '3mf' || version.storageLocation !== 'server')
    return meshRefusal('unsupported-for-apply')
  if (version.deletedAt !== null || version.purgedAt !== null)
    return meshRefusal('source-changed')
  if (!SHA256.test(version.sha256) || version.sha256 !== sha256)
    return meshRefusal('source-changed')
  if (
    !Number.isSafeInteger(version.sizeBytes) ||
    version.sizeBytes <= 0 ||
    version.sizeBytes > ORGANIZER_SOURCE_MAX_BYTES
  )
    return meshRefusal('unsupported-for-apply')
  return null
}

/** The authorized row still names the same live server original. */
const sameLiveSource = (a: LiveServerVersion, b: LiveServerVersion) =>
  a.id === b.id &&
  a.sha256 === b.sha256 &&
  a.sizeBytes === b.sizeBytes &&
  a.kind === b.kind &&
  a.storageLocation === b.storageLocation &&
  b.deletedAt === null &&
  b.purgedAt === null

const encoder = new TextEncoder()
const identityFits = (value: string) =>
  value.length > 0 &&
  encoder.encode(value).length <= MESH_DISPLAY_LIMITS.maxIdentityBytes

/**
 * Builds the display DTO. Every count and identity string is charged before
 * any DTO array is allocated; repeated geometry is charged per displayed
 * instance. Positions and indices are copied unchanged.
 */
export function meshDisplayDTO(
  mesh: BoundLibraryMesh,
): { ok: true; mesh: MeshDisplayDTO } | MeshRefusal {
  const { instances, geometries } = mesh
  if (instances.length === 0) return meshRefusal('empty-plate')
  if (instances.length > MESH_DISPLAY_LIMITS.maxInstances)
    return meshRefusal('limit-exceeded')
  let vertices = 0
  let triangles = 0
  for (const instance of instances) {
    const geometry = Number.isSafeInteger(instance.geometryIndex)
      ? geometries[instance.geometryIndex]
      : undefined
    if (!geometry) return meshRefusal('degenerate-geometry')
    const { key } = instance
    const strings = [
      key.rootPartKey,
      key.root.objectId,
      geometry.partKey,
      geometry.objectId,
      ...(key.component.kind === 'component'
        ? [key.component.partKey, key.component.objectId]
        : []),
    ]
    if (!strings.every(identityFits)) return meshRefusal('limit-exceeded')
    const positions = instance.platePositionsMm
    if (
      positions.length === 0 ||
      positions.length % 3 !== 0 ||
      positions.length !== geometry.positionsMm.length ||
      geometry.indices.length === 0 ||
      geometry.indices.length % 3 !== 0
    )
      return meshRefusal('degenerate-geometry')
    vertices += positions.length / 3
    triangles += geometry.indices.length / 3
    if (
      vertices > MESH_DISPLAY_LIMITS.maxExpandedVertices ||
      triangles > MESH_DISPLAY_LIMITS.maxExpandedTriangles
    )
      return meshRefusal('limit-exceeded')
  }

  const seen = new Set<string>()
  for (const instance of instances) {
    const geometry = geometries[instance.geometryIndex]!
    const { key } = instance
    const target =
      key.component.kind === 'direct'
        ? { partKey: key.rootPartKey, objectId: key.root.objectId }
        : { partKey: key.component.partKey, objectId: key.component.objectId }
    if (
      target.partKey !== geometry.partKey ||
      target.objectId !== geometry.objectId
    )
      return meshRefusal('degenerate-geometry')
    const identity = JSON.stringify([
      key.root.buildIndex,
      key.root.objectId,
      key.root.occurrence,
      key.rootPartKey,
      key.component,
    ])
    if (seen.has(identity)) return meshRefusal('duplicate-identity')
    seen.add(identity)
    if (!instance.platePositionsMm.every(Number.isFinite))
      return meshRefusal('non-finite-number')
    const count = instance.platePositionsMm.length / 3
    if (
      !geometry.indices.every(
        (index) => Number.isSafeInteger(index) && index >= 0 && index < count,
      )
    )
      return meshRefusal('degenerate-geometry')
  }
  if (
    !mesh.plateOriginMm.every(Number.isFinite) ||
    ![mesh.bedMm.minX, mesh.bedMm.minY, mesh.bedMm.maxX, mesh.bedMm.maxY].every(
      Number.isFinite,
    )
  )
    return meshRefusal('non-finite-number')

  const keyOf = (key: LibraryMeshInstanceKey): LibraryMeshInstanceKey => ({
    root: {
      buildIndex: key.root.buildIndex,
      objectId: key.root.objectId,
      occurrence: key.root.occurrence,
    },
    rootPartKey: key.rootPartKey,
    component:
      key.component.kind === 'direct'
        ? { kind: 'direct' }
        : {
            kind: 'component',
            componentIndex: key.component.componentIndex,
            partKey: key.component.partKey,
            objectId: key.component.objectId,
          },
  })
  return {
    ok: true,
    mesh: {
      profile: 'library-mesh-selection-v1',
      units: 'mm',
      sourceSHA: mesh.sourceSHA,
      versionId: mesh.versionId,
      plate: mesh.plate,
      bedMm: {
        minX: mesh.bedMm.minX,
        minY: mesh.bedMm.minY,
        maxX: mesh.bedMm.maxX,
        maxY: mesh.bedMm.maxY,
      },
      plateOriginMm: [mesh.plateOriginMm[0], mesh.plateOriginMm[1]],
      analysis: 'unavailable',
      instances: instances.map((instance) => {
        const geometry = geometries[instance.geometryIndex]!
        return {
          key: keyOf(instance.key),
          geometry: { partKey: geometry.partKey, objectId: geometry.objectId },
          platePositionsMm: [...instance.platePositionsMm],
          indices: [...geometry.indices],
        }
      }),
    },
  }
}

/**
 * Serializes a success envelope once. Exactly 1,048,576 UTF-8 bytes is
 * accepted; one more refuses with `response-too-large`.
 */
export function serializeMeshDisplay(
  mesh: CompatibleMeshDisplayDTO,
): { ok: true; json: string } | MeshRefusal {
  const json = JSON.stringify({ ok: true, mesh })
  return Buffer.byteLength(json, 'utf8') <= MESH_PREVIEW_MAX_RESPONSE_BYTES
    ? { ok: true, json }
    : meshRefusal('response-too-large')
}

export interface MeshPreviewInput {
  readonly signal: AbortSignal
  readonly blobs: Pick<BlobStore, 'read'> | undefined
  /** Selected by the route from the farm-scoped store; never a request DTO. */
  readonly version: LiveServerVersion
  readonly body: MeshPreviewBody
  /** Same authorized store read; throws the existing access failure. */
  readonly currentVersion: () => Promise<LiveServerVersion>
}

/**
 * Opens the verified snapshot, reads the plate and always awaits disposal
 * before deciding. Disposal failure is 503 with no geometry. The live row is
 * re-read after disposal and must still name the same original; the reader
 * itself rehashes the snapshot before binding.
 */
export async function meshPreview(
  input: MeshPreviewInput,
): Promise<MeshPreviewOutcome> {
  // Validate even internal callers before admission, source checks or blob work.
  const body = previewBody.parse(input.body)
  const { signal, blobs, version } = input
  const rejected = precheck(version, body.sha256)
  if (rejected) return outcome(rejected)
  if (!blobs)
    throw createError({
      status: 503,
      message: 'Armazenamento do servidor não configurado.',
    })
  if (extractionInFlight)
    throw createError({
      status: 429,
      message:
        'Já existe uma leitura de geometria em andamento. Aguarde ela terminar.',
    })
  extractionInFlight = true
  try {
    const opened = await openVerifiedLibrarySource(
      blobs,
      version,
      body.sha256,
      {
        signal,
        maxBytes: ORGANIZER_SOURCE_MAX_BYTES,
      },
    )
    if (!opened.ok) return outcome(meshRefusal(opened.code))
    let read: LibraryMeshBindingResult
    try {
      read = await readVerifiedLibraryMesh(
        opened.source,
        { plate: body.plate },
        { limits: MESH_PREVIEW_READER_LIMITS, signal },
      )
    } finally {
      await disposeVerifiedSource(opened.source)
    }
    if (!read.ok) return outcome(meshRefusal(read.code))
    if (
      read.mesh.sourceSHA !== body.sha256 ||
      read.mesh.versionId !== version.id ||
      read.mesh.plate !== body.plate
    )
      return outcome(meshRefusal('source-changed'))
    const live = await input.currentVersion()
    if (!sameLiveSource(version, live))
      return outcome(meshRefusal('source-changed'))
    const built = meshDisplayDTO(read.mesh)
    if (!built.ok) return outcome(built)
    const mesh: CompatibleMeshDisplayDTO =
      body.parserProfile === 'library-mesh-selection-v2'
        ? {
            ...built.mesh,
            profile: 'library-mesh-selection-v2',
            analysis: selectedFaceAnalysisAvailability(),
          }
        : built.mesh
    const serialized = serializeMeshDisplay(mesh)
    if (!serialized.ok) return outcome(serialized)
    if (signal.aborted) return outcome(meshRefusal('cancelled'))
    return outcome({ ok: true, mesh }, serialized.json)
  } catch (error) {
    if (error instanceof Error && 'status' in error) throw error
    log.error('mesh preview failed')
    throw unavailable()
  } finally {
    extractionInFlight = false
  }
}
