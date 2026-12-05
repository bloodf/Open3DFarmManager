// SPDX-License-Identifier: AGPL-3.0-or-later
import { createError } from 'nuxt/server'
import { z } from 'zod'
import {
  SELECTED_FACE_ANALYSIS_MAX_BYTES,
  SELECTED_FACE_ANALYSIS_PROFILE,
  isSelectedFaceAnalysisResponse,
  type SelectedFaceAnalysisCode,
  type SelectedFaceAnalysisResponse,
} from '../../../../../packages/shared/src/print-file/library-selected-face-analysis.ts'
import { readPrinterAssignmentBody } from '../../services/printer-assignments.ts'
import type { BlobStore } from './blob-store.ts'
import {
  MESH_PREVIEW_READER_LIMITS,
  meshRefusal,
} from './mesh-preview-route.ts'
import {
  readVerifiedLibraryMesh,
  type BoundLibraryMesh,
} from './organizer-mesh.ts'
import {
  ORGANIZER_SOURCE_MAX_BYTES,
  openVerifiedLibrarySource,
  disposeVerifiedSource,
  type LiveServerVersion,
} from './organizer-source.ts'
import { analyzeSelectedFace } from './selected-face-executor.ts'
import {
  SELECTED_FACE_PROTOCOL,
  SELECTED_FACE_REASONS,
  checkWorkerReply,
  sameInstanceKey,
  copySelection,
  type SelectedFaceSelection,
  type SelectedFaceBinding,
} from './selected-face-protocol.ts'

export const SELECTED_FACE_OPERATION_DEADLINE_MS = 5_000
const SHA256 = /^[0-9a-f]{64}$/
const identity = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => Buffer.byteLength(value, 'utf8') <= 1024)
const index = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const requestBody = z.strictObject({
  sha256: z.string().regex(SHA256),
  plate: z.number().int().min(1).max(256),
  instanceKey: z.strictObject({
    root: z.strictObject({
      buildIndex: index,
      objectId: identity,
      occurrence: index,
    }),
    rootPartKey: identity,
    component: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('direct') }),
      z.strictObject({
        kind: z.literal('component'),
        componentIndex: index,
        partKey: identity,
        objectId: identity,
      }),
    ]),
  }),
  triangleIndex: index,
})
export type SelectedFaceAnalysisBody = z.infer<typeof requestBody>

export async function readSelectedFaceAnalysisBody(
  request: Request,
): Promise<SelectedFaceAnalysisBody> {
  if (
    request.headers.get('content-type')?.split(';')[0]?.trim() !==
    'application/json'
  )
    throw createError({ status: 415, message: 'Envie os dados em JSON.' })
  const length = request.headers.get('content-length')
  if (
    length !== null &&
    (!/^\d{1,6}$/.test(length) ||
      Number(length) > SELECTED_FACE_ANALYSIS_MAX_BYTES)
  )
    throw createError({ status: 413, message: 'Solicitação muito grande.' })
  const body = requestBody.safeParse(
    await readPrinterAssignmentBody(request, {
      maxBytes: SELECTED_FACE_ANALYSIS_MAX_BYTES,
      maxValues: 32,
      maxDepth: 4,
    }),
  )
  if (!body.success)
    throw createError({ status: 400, message: 'Solicitação inválida.' })
  return body.data
}

type Refusal = Extract<SelectedFaceAnalysisResponse, { ok: false }>
export function selectedFaceAnalysisRefusal(
  code: SelectedFaceAnalysisCode,
): Refusal {
  const reason =
    code === 'stale-selection' ||
    code === 'analysis-unavailable' ||
    code === 'source-changed' ||
    code === 'cancelled' ||
    code === 'limit-exceeded' ||
    code === 'degenerate-geometry' ||
    code === 'non-finite-number'
      ? SELECTED_FACE_REASONS[code]
      : meshRefusal(code).reason
  return { ok: false, code, reason }
}
const STATUS: Partial<Record<SelectedFaceAnalysisCode, number>> = {
  'source-changed': 409,
  'stale-selection': 409,
  cancelled: 408,
  'analysis-unavailable': 503,
  'storage-unavailable': 503,
}
export interface SelectedFaceAnalysisOutcome {
  readonly status: number
  readonly response: SelectedFaceAnalysisResponse
  readonly json: string
}

/** Measure the complete envelope before any bytes can be sent. */
export function serializeSelectedFaceAnalysis(
  response: SelectedFaceAnalysisResponse,
): SelectedFaceAnalysisOutcome {
  const json = JSON.stringify(response)
  if (Buffer.byteLength(json, 'utf8') > SELECTED_FACE_ANALYSIS_MAX_BYTES)
    return serializeSelectedFaceAnalysis(
      selectedFaceAnalysisRefusal('response-too-large'),
    )
  if (!isSelectedFaceAnalysisResponse(response))
    return serializeSelectedFaceAnalysis(
      selectedFaceAnalysisRefusal('analysis-unavailable'),
    )
  return {
    status: response.ok ? 200 : (STATUS[response.code] ?? 422),
    response,
    json,
  }
}

const sameSource = (a: LiveServerVersion, b: LiveServerVersion) =>
  a.id === b.id &&
  a.sha256 === b.sha256 &&
  a.sizeBytes === b.sizeBytes &&
  a.kind === b.kind &&
  a.storageLocation === b.storageLocation &&
  b.deletedAt === null &&
  b.purgedAt === null

function precheck(
  version: LiveServerVersion,
  sha: string,
): SelectedFaceAnalysisCode | null {
  if (version.kind !== '3mf' || version.storageLocation !== 'server')
    return 'unsupported-for-apply'
  if (
    version.deletedAt !== null ||
    version.purgedAt !== null ||
    !SHA256.test(version.sha256) ||
    version.sha256 !== sha
  )
    return 'source-changed'
  if (
    !Number.isSafeInteger(version.sizeBytes) ||
    version.sizeBytes <= 0 ||
    version.sizeBytes > ORGANIZER_SOURCE_MAX_BYTES
  )
    return 'unsupported-for-apply'
  return null
}

export function resolveSelectedFace(
  mesh: BoundLibraryMesh,
  body: SelectedFaceAnalysisBody,
): SelectedFaceSelection | null {
  const matches = mesh.instances.filter((instance) =>
    sameInstanceKey(instance.key, body.instanceKey),
  )
  const instance = matches.length === 1 ? matches[0] : undefined
  const geometry = instance
    ? mesh.geometries[instance.geometryIndex]
    : undefined
  if (
    !instance ||
    !geometry ||
    body.sha256 !== mesh.sourceSHA ||
    body.plate !== mesh.plate ||
    body.triangleIndex >= geometry.indices.length / 3
  )
    return null
  return copySelection({
    sourceSHA: mesh.sourceSHA,
    versionId: mesh.versionId,
    plate: mesh.plate,
    instanceKey: instance.key,
    triangleIndex: body.triangleIndex,
  })
}

let inFlight = false
let nextGeneration = 0
export interface SelectedFaceAnalysisInput {
  readonly signal: AbortSignal
  readonly blobs: Pick<BlobStore, 'read'> | undefined
  readonly version: LiveServerVersion
  readonly body: SelectedFaceAnalysisBody
  readonly currentVersion: () => Promise<LiveServerVersion>
}

/**
 * The operation owns admission through cleanup, live authorization and serialization.
 * The executor promise settles only after worker termination; its broken slot is
 * never replaced. All geometry remains borrowed from the real bound mesh.
 */
export async function selectedFaceAnalysis(
  input: SelectedFaceAnalysisInput,
): Promise<SelectedFaceAnalysisOutcome> {
  const refused = (code: SelectedFaceAnalysisCode) =>
    serializeSelectedFaceAnalysis(selectedFaceAnalysisRefusal(code))
  const rejected = precheck(input.version, input.body.sha256)
  if (rejected) return refused(rejected)
  if (inFlight)
    throw createError({
      status: 429,
      message: 'Já existe uma análise em andamento. Aguarde ela terminar.',
    })
  inFlight = true
  const generation = ++nextGeneration
  let active = true
  const deadline = performance.now() + SELECTED_FACE_OPERATION_DEADLINE_MS
  const controller = new AbortController()
  const abort = () => controller.abort()
  input.signal.addEventListener('abort', abort, { once: true })
  if (input.signal.aborted) abort()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    abort()
  }, SELECTED_FACE_OPERATION_DEADLINE_MS)
  const stopped = (): SelectedFaceAnalysisCode | null =>
    timedOut || performance.now() >= deadline
      ? 'limit-exceeded'
      : input.signal.aborted
        ? 'cancelled'
        : !active
          ? 'stale-selection'
          : null
  let response: SelectedFaceAnalysisResponse = selectedFaceAnalysisRefusal(
    'analysis-unavailable',
  )
  let expected: SelectedFaceSelection | undefined
  try {
    const early = stopped()
    if (early) return refused(early)
    try {
      if (!input.blobs)
        response = selectedFaceAnalysisRefusal('storage-unavailable')
      else {
        const opened = await openVerifiedLibrarySource(
          input.blobs,
          input.version,
          input.body.sha256,
          {
            signal: controller.signal,
            maxBytes: ORGANIZER_SOURCE_MAX_BYTES,
          },
        )
        if (!opened.ok) response = selectedFaceAnalysisRefusal(opened.code)
        else {
          try {
            const beforeRead = stopped()
            if (beforeRead) response = selectedFaceAnalysisRefusal(beforeRead)
            else {
              const read = await readVerifiedLibraryMesh(
                opened.source,
                { plate: input.body.plate },
                {
                  limits: MESH_PREVIEW_READER_LIMITS,
                  signal: controller.signal,
                },
              )
              const afterRead = stopped()
              if (afterRead) response = selectedFaceAnalysisRefusal(afterRead)
              else if (!read.ok)
                response = selectedFaceAnalysisRefusal(read.code)
              else {
                const mesh = read.mesh
                if (
                  mesh.sourceSHA !== input.body.sha256 ||
                  mesh.versionId !== input.version.id ||
                  mesh.plate !== input.body.plate
                )
                  response = selectedFaceAnalysisRefusal('source-changed')
                else {
                  expected = resolveSelectedFace(mesh, input.body) ?? undefined
                  if (!expected)
                    response = selectedFaceAnalysisRefusal('stale-selection')
                  else {
                    const result = await analyzeSelectedFace(
                      {
                        mesh,
                        selection: expected,
                        source: opened.source,
                        contextGeneration: generation,
                        isCurrent: (g) =>
                          g === generation && stopped() === null,
                      },
                      controller.signal,
                    )
                    const stop = stopped()
                    if (stop) response = selectedFaceAnalysisRefusal(stop)
                    else if (result.kind === 'refused')
                      response = selectedFaceAnalysisRefusal(result.code)
                    else {
                      const binding: SelectedFaceBinding = {
                        ...result.binding,
                        protocol: SELECTED_FACE_PROTOCOL,
                        contextGeneration: generation,
                        selection: expected,
                      }
                      const reply = checkWorkerReply(
                        {
                          ...result.binding,
                          kind: 'ok',
                          normal: result.normal,
                          tilt: result.tilt,
                          centre: result.centre,
                        },
                        binding,
                      )
                      response =
                        reply?.kind === 'ok'
                          ? {
                              ok: true,
                              profile: SELECTED_FACE_ANALYSIS_PROFILE,
                              units: 'mm',
                              selection: expected,
                              normal: reply.normal,
                              tilt: reply.tilt,
                              centre: reply.centre,
                            }
                          : selectedFaceAnalysisRefusal('analysis-unavailable')
                    }
                  }
                }
              }
            }
          } finally {
            // Never release admission or reauthorize until disposal settles.
            await disposeVerifiedSource(opened.source)
          }
        }
      }
    } catch {
      response = selectedFaceAnalysisRefusal('storage-unavailable')
    }
    // Access errors deliberately propagate unchanged, including after disposal failure.
    const live = await input.currentVersion()
    const stop = stopped()
    if (!sameSource(input.version, live)) return refused('source-changed')
    if (stop) return refused(stop)
    if (response.ok && !isSelectedFaceAnalysisResponse(response, expected))
      return refused('analysis-unavailable')
    const serialized = serializeSelectedFaceAnalysis(response)
    const finalStop = stopped()
    return finalStop ? refused(finalStop) : serialized
  } finally {
    active = false
    expected = undefined
    response = selectedFaceAnalysisRefusal('analysis-unavailable')
    clearTimeout(timer)
    input.signal.removeEventListener('abort', abort)
    inFlight = false
  }
}
