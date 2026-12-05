// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  LIBRARY_MESH_PROFILE,
  readLibraryMeshModel,
  type LibraryMeshGeometry,
  type LibraryMeshInstance,
  type LibraryMeshModel,
  type LibraryMeshRefusalCode,
} from '../../../../../packages/shared/src/print-file/3mf-mesh-read-model.ts'
import {
  DEFAULT_PLATE_MODEL_LIMITS,
  PLATE_MODEL_PROFILE,
  type PlateMeshLimits,
  type RectMm,
} from '../../../../../packages/shared/src/print-file/3mf-plate-model.ts'
import type { ZipSource } from '../../../../../packages/shared/src/print-file/zip.ts'
import {
  ORGANIZER_SOURCE_MAX_READ_BYTES,
  OrganizerSourceError,
  readVerifiedRange,
  rehashVerifiedSource,
  verifiedSourceFacts,
  type SourceRefusalCode,
  type VerifiedSource,
} from './organizer-source.ts'

/**
 * Server-only source-bound mesh read (library-mesh-v1 over plate-model-v1).
 *
 * readVerifiedLibraryMesh runs the shared strict mesh reader against the
 * private snapshot behind a VerifiedSource issued by organizer-source.ts and
 * binds the result to that token's registered version ID and SHA-256. It
 * accepts no caller ZIP source, digest, version row or path; a token that the
 * source module did not register refuses through the existing source API.
 *
 * Ownership: the caller opens the token and disposes it in `finally` on every
 * outcome (success, refusal, cancellation or exception). This function never
 * disposes, reopens or retains the token, and the result holds no source
 * handle, snapshot path, XML span or archive handle.
 *
 * Order: registered facts, bounded range reads (each at most
 * ORGANIZER_SOURCE_MAX_READ_BYTES), strict read, facts recheck, then a full
 * rehash of the snapshot. Geometry is published only after that rehash
 * matches; any failure publishes no partial result.
 *
 * This is a read model only. It writes nothing, grants no apply, save or
 * print authority and does not compute embeddings.
 */

export const LIBRARY_MESH_BINDING = 'verified-source'

export type LibraryMeshBindingRefusalCode =
  LibraryMeshRefusalCode | SourceRefusalCode

export interface BoundLibraryMesh {
  readonly profile: typeof LIBRARY_MESH_PROFILE
  readonly baseProfile: typeof PLATE_MODEL_PROFILE
  readonly units: 'mm'
  readonly binding: typeof LIBRARY_MESH_BINDING
  /** Registered lowercase SHA-256 of the verified snapshot bytes. */
  readonly sourceSHA: string
  /** Registered library version of the verified snapshot. */
  readonly versionId: string
  readonly plate: number
  readonly bedMm: RectMm
  readonly plateOriginMm: readonly [number, number]
  readonly geometries: readonly LibraryMeshGeometry[]
  readonly instances: readonly LibraryMeshInstance[]
}

export type LibraryMeshBindingResult =
  | { readonly ok: true; readonly mesh: BoundLibraryMesh }
  | {
      readonly ok: false
      readonly code: LibraryMeshBindingRefusalCode
      readonly reason: string
    }

export interface LibraryMeshBindingOptions {
  /** Lower-only reader limits; the shared reader refuses higher values. */
  readonly limits?: Partial<PlateMeshLimits>
  readonly signal?: AbortSignal
}

/** Largest single ZIP read assembled from bounded snapshot ranges. */
const MAX_ADAPTER_READ_BYTES = DEFAULT_PLATE_MODEL_LIMITS.maxPartBytes

const sourceRefusal = (error: unknown): LibraryMeshBindingResult => {
  const known =
    error instanceof OrganizerSourceError
      ? error
      : new OrganizerSourceError('storage-unavailable')
  return Object.freeze({ ok: false, code: known.code, reason: known.message })
}

const cancelled = (): LibraryMeshBindingResult =>
  sourceRefusal(new OrganizerSourceError('cancelled'))

interface SnapshotReader {
  readonly zip: ZipSource
  /** First source failure; the archive reader would otherwise collapse it. */
  failure(): unknown
}

/** Bounded ZipSource over the registered snapshot; never leaves this module. */
function snapshotReader(
  source: VerifiedSource,
  size: number,
  signal: AbortSignal | undefined,
): SnapshotReader {
  let failure: unknown = null
  const record = (error: unknown): never => {
    failure ??= error
    throw error
  }
  const zip: ZipSource = {
    size,
    read: async (offset, length) => {
      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(length) ||
        offset < 0 ||
        length < 0 ||
        length > MAX_ADAPTER_READ_BYTES
      )
        throw new RangeError('Range outside the mesh read bounds')
      const available = Math.max(0, Math.min(length, size - offset))
      const out = new Uint8Array(available)
      for (let filled = 0; filled < available;) {
        if (signal?.aborted) record(new OrganizerSourceError('cancelled'))
        const step = Math.min(
          ORGANIZER_SOURCE_MAX_READ_BYTES,
          available - filled,
        )
        const part = await readVerifiedRange(
          source,
          offset + filled,
          step,
          signal,
        ).catch(record)
        out.set(part, filled)
        filled += step
      }
      return out
    },
  }
  return { zip, failure: () => failure }
}

function factsOf(
  source: VerifiedSource,
): ReturnType<typeof verifiedSourceFacts> | LibraryMeshBindingResult {
  try {
    return verifiedSourceFacts(source)
  } catch (error) {
    return sourceRefusal(error)
  }
}

function bind(
  model: LibraryMeshModel,
  facts: ReturnType<typeof verifiedSourceFacts>,
): BoundLibraryMesh {
  // The shared reader already froze every nested record and array.
  return Object.freeze({
    profile: model.profile,
    baseProfile: model.baseProfile,
    units: model.units,
    binding: LIBRARY_MESH_BINDING,
    sourceSHA: facts.sha256,
    versionId: facts.versionId,
    plate: model.plate,
    bedMm: model.bedMm,
    plateOriginMm: model.plateOriginMm,
    geometries: model.geometries,
    instances: model.instances,
  })
}

/**
 * Reads one plate's printable meshes from a live verified source and binds
 * them to its registered version and digest. The caller keeps ownership of
 * `source` and must dispose it in `finally`.
 */
export async function readVerifiedLibraryMesh(
  source: VerifiedSource,
  request: { readonly plate: number },
  options: LibraryMeshBindingOptions = {},
): Promise<LibraryMeshBindingResult> {
  const { signal } = options
  if (signal?.aborted) return cancelled()
  const facts = factsOf(source)
  if ('ok' in facts) return facts

  const reader = snapshotReader(source, facts.size, signal)
  let read: Awaited<ReturnType<typeof readLibraryMeshModel>>
  try {
    read = await readLibraryMeshModel(
      reader.zip,
      { plate: request.plate },
      {
        ...(options.limits === undefined ? {} : { limits: options.limits }),
        ...(signal === undefined ? {} : { signal }),
      },
    )
  } catch (error) {
    const failed = reader.failure() ?? error
    if (failed instanceof OrganizerSourceError) return sourceRefusal(failed)
    if (signal?.aborted) return cancelled()
    return sourceRefusal(failed)
  }
  const failed = reader.failure()
  if (failed !== null) return sourceRefusal(failed)
  if (signal?.aborted) return cancelled()
  if (!read.ok)
    return Object.freeze({ ok: false, code: read.code, reason: read.reason })

  // The token must still be live and registered to the same original.
  const after = factsOf(source)
  if ('ok' in after) return after
  if (
    after.sha256 !== facts.sha256 ||
    after.size !== facts.size ||
    after.versionId !== facts.versionId
  )
    return sourceRefusal(new OrganizerSourceError('source-changed'))

  const rehash = await rehashVerifiedSource(source, signal)
  if (!rehash.ok) return rehash
  if (signal?.aborted) return cancelled()
  return Object.freeze({ ok: true, mesh: bind(read.model, facts) })
}
