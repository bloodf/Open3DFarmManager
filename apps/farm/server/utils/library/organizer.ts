import { createHash } from 'node:crypto'
import type {
  ArrangeChoices,
  ArrangePlanResult,
  ArrangeRefusal,
  ArrangeRefusalCode,
  ArrangementProposal,
  RectMm,
} from '../../../../../packages/shared/src/print-file/3mf-arrange.ts'
import {
  DEFAULT_PLATE_MODEL_LIMITS,
  readPlateModel,
  type Matrix4,
} from '../../../../../packages/shared/src/print-file/3mf-plate-model.ts'
import {
  MAX_ARRANGEMENT_SPACING_MM,
  PLATE_ARRANGEMENT_ALGORITHM,
  planPlateArrangement,
  type PlateArrangementPlan,
} from '../../../../../packages/shared/src/print-file/plate-arrangement.ts'
import type { ZipSource } from '../../../../../packages/shared/src/print-file/zip.ts'
import {
  ORGANIZER_SOURCE_MAX_READ_BYTES,
  OrganizerSourceError,
  readVerifiedRange,
  verifiedSourceFacts,
  type SourceRefusalCode,
  type VerifiedSource,
} from './organizer-source.ts'

/**
 * Server-only organizer preview facade (first apply profile).
 *
 * planArrangement composes the existing strict reader (readPlateModel) and the
 * pure placement stage (planPlateArrangement) over a VerifiedSource issued by
 * organizer-source.ts. It never accepts caller ZIP sources, hashes, transform
 * text or edits, never registers or forges a token, and never writes. The
 * caller owns the source: it opens it, and disposes it in try/finally.
 *
 * A proposal and its digest are a review aid only. They grant no save or print
 * authority; a later writer must reverify the original, recompute this plan
 * and refuse profiles it does not support.
 *
 * Cancellation boundary: the signal is checked before composition, by the
 * reader around every snapshot range read, at placement entry, and again
 * after placement. Placement is synchronous and bounded by its search budget;
 * its periodic signal polls cannot observe an abort that is only delivered by
 * the event loop, so such an abort takes effect at the check after placement.
 * No responsiveness or timing guarantee is made.
 */

export const ORGANIZER_APPLY_PROFILE = 'organizer-apply-v1'
const PLAN_DIGEST_DOMAIN = 'o3dfm-organizer-plan/v1\n'
const MAX_PLATES = 256
/** Largest single range the reader may request (its bounded part size). */
const MAX_ADAPTER_READ_BYTES = DEFAULT_PLATE_MODEL_LIMITS.maxPartBytes

const LOCAL_REASONS = {
  'invalid-request': 'O pedido de organização é inválido.',
  'invalid-choices': 'As opções de organização são inválidas.',
  'invalid-model': 'Os dados da placa são inválidos.',
  cancelled: 'A organização foi cancelada.',
} as const satisfies Partial<Record<ArrangeRefusalCode, string>>

function refuse(code: ArrangeRefusalCode, reason: string): ArrangeRefusal {
  return Object.freeze({ ok: false, code, reason })
}

function localRefusal(code: keyof typeof LOCAL_REASONS): ArrangeRefusal {
  return refuse(code, LOCAL_REASONS[code])
}

function sourceRefusal(code: SourceRefusalCode): ArrangeRefusal {
  return refuse(code, new OrganizerSourceError(code).message)
}

// ------------------------------------------------------------ canonical JSON

type Schema =
  | { readonly t: 'string' }
  | { readonly t: 'number' }
  | { readonly t: 'integer' }
  | { readonly t: 'boolean' }
  | { readonly t: 'array'; readonly of: Schema }
  | { readonly t: 'object'; readonly fields: Readonly<Record<string, Schema>> }

const STR = { t: 'string' } as const
const NUM = { t: 'number' } as const
const INT = { t: 'integer' } as const
const BOOL = { t: 'boolean' } as const
const array = (of: Schema): Schema => ({ t: 'array', of })
const object = (fields: Record<string, Schema>): Schema => ({
  t: 'object',
  fields,
})
const RECT = object({ minX: NUM, minY: NUM, maxX: NUM, maxY: NUM })

/** Fixed schema of the canonical plan; unexpected or missing keys refuse. */
const PLAN_SCHEMA = object({
  sourceSha256: STR,
  profile: STR,
  algorithm: STR,
  plate: INT,
  plateCount: INT,
  choices: object({ plate: INT, spacingMm: NUM, quarterTurns: BOOL }),
  bedMm: RECT,
  plateOriginMm: array(NUM),
  gridResolutionMm: NUM,
  effectiveSpacingMm: NUM,
  spacingSource: STR,
  blockedMm: array(RECT),
  items: array(
    object({ buildIndex: INT, quarterTurns: INT, transformText: STR }),
  ),
})

class CanonicalError extends Error {
  constructor(detail: string) {
    super(`non-canonical plan data: ${detail}`)
    this.name = 'CanonicalError'
  }
}

function numberText(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new CanonicalError('number must be finite')
  // ECMAScript shortest round-trip text; negative zero becomes 0.
  return Object.is(value, -0) ? '0' : String(value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const proto = Object.getPrototypeOf(value) as unknown
  return proto === Object.prototype || proto === null
}

function emit(value: unknown, schema: Schema): string {
  switch (schema.t) {
    case 'string':
      if (typeof value !== 'string') throw new CanonicalError('string')
      return JSON.stringify(value)
    case 'number':
      return numberText(value)
    case 'integer':
      if (!Number.isSafeInteger(value)) throw new CanonicalError('integer')
      return numberText(value)
    case 'boolean':
      if (typeof value !== 'boolean') throw new CanonicalError('boolean')
      return value ? 'true' : 'false'
    case 'array': {
      if (!Array.isArray(value)) throw new CanonicalError('array')
      if (Reflect.ownKeys(value).length !== value.length + 1)
        throw new CanonicalError('sparse or decorated array')
      const out: string[] = []
      for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) throw new CanonicalError('sparse array')
        out.push(emit(value[i], schema.of))
      }
      return `[${out.join(',')}]`
    }
    case 'object': {
      if (!isPlainObject(value)) throw new CanonicalError('object')
      const keys = Reflect.ownKeys(value)
      const expected = Object.keys(schema.fields).sort()
      if (
        keys.length !== expected.length ||
        keys.some(
          (k) => typeof k !== 'string' || !Object.hasOwn(schema.fields, k),
        )
      )
        throw new CanonicalError('unexpected or missing key')
      return `{${expected
        .map((key) => {
          const inner = value[key]
          if (inner === undefined) throw new CanonicalError(`undefined ${key}`)
          return `${JSON.stringify(key)}:${emit(inner, schema.fields[key] as Schema)}`
        })
        .join(',')}}`
    }
  }
}

/**
 * Canonical text of the fixed-schema plan object: sorted keys, preserved array
 * order, no whitespace, shortest finite number text and negative zero as 0.
 * Throws on nonfinite numbers, undefined fields, sparse arrays, non-plain
 * objects and unexpected or missing keys. Exposed for exact unit tests; it
 * grants no authority.
 */
export function canonicalPlanJson(value: unknown): string {
  return emit(value, PLAN_SCHEMA)
}

/** 3MF transform text a0…a11 for row-major M (p' = M·p); private to digests. */
function transformText(m: Matrix4): string {
  return [0, 4, 8, 1, 5, 9, 2, 6, 10, 3, 7, 11]
    .map((i) => numberText(m[i]))
    .join(' ')
}

function planDigest(
  sourceSha256: string,
  choices: ArrangeChoices,
  plan: PlateArrangementPlan,
): string {
  const canonical = canonicalPlanJson({
    sourceSha256,
    profile: ORGANIZER_APPLY_PROFILE,
    algorithm: plan.algorithm,
    plate: plan.plate,
    plateCount: plan.plateCount,
    choices: {
      plate: choices.plate,
      spacingMm: choices.spacingMm,
      quarterTurns: choices.quarterTurns,
    },
    bedMm: rectCopy(plan.bedMm),
    plateOriginMm: [plan.plateOriginMm[0], plan.plateOriginMm[1]],
    gridResolutionMm: plan.gridResolutionMm,
    effectiveSpacingMm: plan.effectiveSpacingMm,
    spacingSource: plan.spacingSource,
    blockedMm: plan.blockedMm.map(rectCopy),
    items: plan.items.map((item) => ({
      buildIndex: item.key.buildIndex,
      quarterTurns: item.quarterTurns,
      transformText: transformText(item.transform),
    })),
  })
  return createHash('sha256')
    .update(PLAN_DIGEST_DOMAIN + canonical, 'utf8')
    .digest('hex')
}

// ------------------------------------------------------------ helpers

function rectCopy(r: RectMm): RectMm {
  return {
    minX: r.minX + 0,
    minY: r.minY + 0,
    maxX: r.maxX + 0,
    maxY: r.maxY + 0,
  }
}

function toPlateFrame(r: RectMm, origin: readonly [number, number]): RectMm {
  return Object.freeze({
    minX: r.minX - origin[0] + 0,
    minY: r.minY - origin[1] + 0,
    maxX: r.maxX - origin[0] + 0,
    maxY: r.maxY - origin[1] + 0,
  })
}

const CHOICE_KEYS = ['plate', 'quarterTurns', 'spacingMm']

function normalizeChoices(value: unknown): ArrangeChoices | null {
  if (!isPlainObject(value)) return null
  const keys = Reflect.ownKeys(value)
  if (
    keys.length !== CHOICE_KEYS.length ||
    keys.some((k) => typeof k !== 'string' || !CHOICE_KEYS.includes(k))
  )
    return null
  const { plate, spacingMm, quarterTurns } = value
  if (
    typeof plate !== 'number' ||
    !Number.isSafeInteger(plate) ||
    plate < 1 ||
    plate > MAX_PLATES ||
    typeof spacingMm !== 'number' ||
    !Number.isFinite(spacingMm) ||
    spacingMm < 0 ||
    spacingMm > MAX_ARRANGEMENT_SPACING_MM ||
    typeof quarterTurns !== 'boolean'
  )
    return null
  return Object.freeze({ plate, spacingMm: spacingMm + 0, quarterTurns })
}

interface SnapshotReader {
  readonly zip: ZipSource
  /** First source failure seen; the reader collapses it otherwise. */
  failure(): SourceRefusalCode | null
}

/**
 * Bounded ZipSource over the registered snapshot. Reads up to the source's
 * own range limit go straight through; a larger permitted entry read is
 * assembled from bounded ranges into one buffer of the requested length.
 * Never exposed outside this module.
 */
function snapshotReader(
  source: VerifiedSource,
  size: number,
  signal: AbortSignal | undefined,
): SnapshotReader {
  let failure: SourceRefusalCode | null = null
  const record = (error: unknown): never => {
    failure ??=
      error instanceof OrganizerSourceError ? error.code : 'storage-unavailable'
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
        throw new RangeError('Range outside the organizer read bounds')
      const available = Math.max(0, Math.min(length, size - offset))
      if (available <= ORGANIZER_SOURCE_MAX_READ_BYTES)
        return readVerifiedRange(source, offset, available, signal).catch(
          record,
        )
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
): ReturnType<typeof verifiedSourceFacts> | ArrangeRefusal {
  try {
    return verifiedSourceFacts(source)
  } catch (error) {
    if (error instanceof OrganizerSourceError) return sourceRefusal(error.code)
    throw error
  }
}

function proposalOf(
  digest: string,
  plan: PlateArrangementPlan,
): ArrangementProposal {
  const origin = plan.plateOriginMm
  return Object.freeze({
    planDigest: digest,
    plate: plan.plate,
    plateCount: plan.plateCount,
    bedMm: Object.freeze(rectCopy(plan.bedMm)),
    effectiveSpacingMm: plan.effectiveSpacingMm + 0,
    items: Object.freeze(
      plan.items.map((item) =>
        Object.freeze({
          key: Object.freeze({
            buildIndex: item.key.buildIndex,
            objectId: item.key.objectId,
            occurrence: item.key.occurrence,
            name: item.key.name,
          }),
          quarterTurns: item.quarterTurns,
          beforeMm: toPlateFrame(item.beforeWorldMm, origin),
          afterMm: toPlateFrame(item.afterWorldMm, origin),
        }),
      ),
    ),
  })
}

// ------------------------------------------------------------ entry point

/**
 * Plans one plate of a verified original and returns a domain-only proposal
 * with its canonical plan digest, or a typed pt-BR refusal. Never returns a
 * partial proposal and never opens, registers or disposes a source.
 */
export async function planArrangement(
  source: VerifiedSource,
  choices: ArrangeChoices,
  signal?: AbortSignal,
): Promise<ArrangePlanResult> {
  if (signal !== undefined && !(signal instanceof AbortSignal))
    return localRefusal('invalid-request')
  if (signal?.aborted) return localRefusal('cancelled')
  const facts = factsOf(source)
  if ('ok' in facts) return facts
  const normalized = normalizeChoices(choices)
  if (normalized === null) return localRefusal('invalid-choices')

  const reader = snapshotReader(source, facts.size, signal)
  const read = await readPlateModel(
    reader.zip,
    { plate: normalized.plate },
    signal === undefined ? {} : { signal },
  )
  const failed = reader.failure()
  if (failed !== null) return sourceRefusal(failed)
  if (signal?.aborted) return localRefusal('cancelled')
  if (!read.ok) return refuse(read.code, read.reason)

  // The token must still be live and bound to the same original.
  const after = factsOf(source)
  if ('ok' in after) return after
  if (after.sha256 !== facts.sha256 || after.size !== facts.size)
    return sourceRefusal('source-changed')

  const planned = planPlateArrangement(
    read.model,
    normalized,
    signal === undefined ? {} : { signal },
  )
  if (signal?.aborted) return localRefusal('cancelled')
  if (!planned.ok) return refuse(planned.code, planned.reason)
  if (planned.plan.algorithm !== PLATE_ARRANGEMENT_ALGORITHM)
    return localRefusal('invalid-model')

  let digest: string
  try {
    digest = planDigest(facts.sha256, normalized, planned.plan)
  } catch (error) {
    if (error instanceof CanonicalError) return localRefusal('invalid-model')
    throw error
  }
  return Object.freeze({
    ok: true,
    proposal: proposalOf(digest, planned.plan),
  })
}
