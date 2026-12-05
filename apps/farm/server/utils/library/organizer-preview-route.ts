import { createError } from 'nuxt/server'
import { z } from 'zod'
import { createLogger } from '@open3dfarmmanager/shared'
import type {
  ArrangePlanResult,
  ArrangeRefusal,
  ArrangementProposal,
} from '../../../../../packages/shared/src/print-file/3mf-arrange.ts'
import { MAX_ARRANGEMENT_SPACING_MM } from '../../../../../packages/shared/src/print-file/plate-arrangement.ts'
import { readPrinterAssignmentBody } from '../../services/printer-assignments.ts'
import type { BlobStore } from './blob-store.ts'
import { planArrangement } from './organizer.ts'
import {
  ORGANIZER_SOURCE_MAX_BYTES,
  OrganizerSourceError,
  disposeVerifiedSource,
  openVerifiedLibrarySource,
  type LiveServerVersion,
  type SourceRefusal,
  type SourceRefusalCode,
} from './organizer-source.ts'

/**
 * Read-only organizer preview of one authorized library version.
 *
 * Library analysis only: the route selects the live server 3MF version the
 * store already scoped to the caller's farm, opens the configured private
 * verified snapshot and returns the facade's domain proposal or a typed pt-BR
 * refusal. It is not a printer command, a result write or journal authority,
 * and the separately pending RTC permissions stay unimplemented. Nothing is
 * persisted, no version is added and no source is rewritten.
 *
 * The plan digest is a review aid and never authorizes a save: a later writer
 * must reverify the original, recompute the plan and refuse apply profiles it
 * does not support.
 *
 * Application resource bounds, not machine settings: one preview in flight per
 * process (another one fails fast with 429; the slot is released in finally),
 * the 512 MiB snapshot ceiling, a bounded JSON request and a 64 KiB serialized
 * response. No tenant map, cache, worker service or automatic retry.
 *
 * The request signal reaches the snapshot copy, every range read and the
 * checks around placement. Placement is synchronous, so an abort delivered by
 * the event loop takes effect at the check after it; no latency is promised.
 */

const log = createLogger('farm-library')

/** Same plate ceiling as the facade. */
const MAX_PREVIEW_PLATE = 256
/** Tiny request: the reviewed digest and three normalized choices. */
export const ORGANIZER_PREVIEW_BODY_MAX_BYTES = 1024
/** Serialized success body ceiling. */
export const ORGANIZER_PREVIEW_MAX_RESPONSE_BYTES = 64 * 1024
const SHA256 = /^[0-9a-f]{64}$/

/** Nothing else is accepted: no row, path, bytes, source token or hasher. */
const previewBody = z.strictObject({
  sha256: z.string().regex(SHA256),
  choices: z.strictObject({
    plate: z.number().int().min(1).max(MAX_PREVIEW_PLATE),
    spacingMm: z.number().min(0).max(MAX_ARRANGEMENT_SPACING_MM),
    quarterTurns: z.boolean(),
  }),
})
export type OrganizerPreviewBody = z.infer<typeof previewBody>

const unavailable = () =>
  createError({
    status: 503,
    message: 'Biblioteca indisponível. Tente novamente.',
  })

/** Per-process admission: the planner is synchronous and heavy. */
let previewInFlight = false

const sourceRefusal = (code: SourceRefusalCode): SourceRefusal =>
  Object.freeze({
    ok: false,
    code,
    reason: new OrganizerSourceError(code).message,
  })

/**
 * Safe HTTP mapping: only the fixed pt-BR reason of a domain code leaves the
 * server; never a transform, span, handle, path or snapshot identifier.
 */
function refuse(refusal: ArrangeRefusal | SourceRefusal): never {
  switch (refusal.code) {
    case 'storage-unavailable':
      throw unavailable()
    case 'source-changed':
      throw createError({ status: 409, message: refusal.reason })
    case 'cancelled':
      throw createError({ status: 408, message: refusal.reason })
    default:
      throw createError({ status: 422, message: refusal.reason })
  }
}

/**
 * The constructor's own preconditions, checked first so an unsupported or
 * untrusted row never reaches admission or a blob read. The constructor still
 * repeats them; no row field is trusted on its own.
 */
function precheck(
  version: LiveServerVersion,
  requestSha256: string,
): SourceRefusal | null {
  if (version.kind !== '3mf' || version.storageLocation !== 'server')
    return sourceRefusal('unsupported-for-apply')
  if (version.deletedAt !== null || version.purgedAt !== null)
    return sourceRefusal('source-changed')
  if (!SHA256.test(version.sha256) || version.sha256 !== requestSha256)
    return sourceRefusal('source-changed')
  if (
    !Number.isSafeInteger(version.sizeBytes) ||
    version.sizeBytes <= 0 ||
    version.sizeBytes > ORGANIZER_SOURCE_MAX_BYTES
  )
    return sourceRefusal('unsupported-for-apply')
  return null
}

/** Strict tiny JSON body; fails before any store or blob work. */
export async function readOrganizerPreviewBody(
  request: Request,
): Promise<OrganizerPreviewBody> {
  if (
    request.headers.get('content-type')?.split(';')[0]?.trim() !==
    'application/json'
  )
    throw createError({ status: 415, message: 'Envie os dados em JSON.' })
  const length = request.headers.get('content-length')
  if (
    length !== null &&
    (!/^\d{1,6}$/.test(length) ||
      Number(length) > ORGANIZER_PREVIEW_BODY_MAX_BYTES)
  )
    throw createError({ status: 413, message: 'Solicitação muito grande.' })
  const parsed = previewBody.safeParse(
    await readPrinterAssignmentBody(request, {
      maxBytes: ORGANIZER_PREVIEW_BODY_MAX_BYTES,
      maxValues: 8,
      maxDepth: 3,
    }),
  )
  if (!parsed.success)
    throw createError({ status: 400, message: 'Solicitação inválida.' })
  return parsed.data
}

export interface OrganizerPreviewInput {
  readonly signal: AbortSignal
  readonly blobs: Pick<BlobStore, 'read'> | undefined
  /** Selected by the route from the farm-scoped store; never a request DTO. */
  readonly version: LiveServerVersion
  readonly body: OrganizerPreviewBody
}

/**
 * Opens the private verified snapshot, plans one plate and disposes the
 * snapshot after success, refusal, abort and error alike. A failed disposal
 * replaces any outcome with 503: a proposal is never returned when its
 * snapshot could not be cleaned up (the source module keeps the paths owned
 * for its explicit recovery).
 */
export async function organizerPreview(
  input: OrganizerPreviewInput,
): Promise<{ ok: true; proposal: ArrangementProposal }> {
  const { signal, blobs, version, body } = input
  const rejected = precheck(version, body.sha256)
  if (rejected) refuse(rejected)
  if (!blobs)
    throw createError({
      status: 503,
      message: 'Armazenamento do servidor não configurado.',
    })
  if (previewInFlight)
    throw createError({
      status: 429,
      message:
        'Já existe uma prévia de organização em andamento. Aguarde ela terminar.',
    })
  previewInFlight = true
  try {
    const opened = await openVerifiedLibrarySource(
      blobs,
      version,
      body.sha256,
      { signal, maxBytes: ORGANIZER_SOURCE_MAX_BYTES },
    )
    if (!opened.ok) refuse(opened)
    let planned: ArrangePlanResult
    try {
      planned = await planArrangement(opened.source, body.choices, signal)
    } finally {
      await disposeVerifiedSource(opened.source)
    }
    if (!planned.ok) refuse(planned)
    const response = { ok: true as const, proposal: planned.proposal }
    if (
      Buffer.byteLength(JSON.stringify(response), 'utf8') >
      ORGANIZER_PREVIEW_MAX_RESPONSE_BYTES
    )
      throw createError({
        status: 422,
        message: 'A prévia da organização excede o limite de 64 KiB.',
      })
    return response
  } catch (error) {
    if (error instanceof Error && 'status' in error) throw error
    log.error('organizer preview failed')
    throw unavailable()
  } finally {
    previewInFlight = false
  }
}
