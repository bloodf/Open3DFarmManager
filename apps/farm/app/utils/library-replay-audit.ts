import { z } from 'zod'
import { LibraryPrintArgs } from '../../../../packages/farm-protocol/src/control-actions.ts'
import type { ReplayResult } from './replay-view.ts'

const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const sourceResponse = z.object({
  version: z.object({
    id: uuid,
    sha256: hash,
    plateCount: z.number().int().min(1).max(1000),
    deletedAt: z.null(),
    purgedAt: z.null(),
  }),
})
const receiptResponse = z.strictObject({
  requestId: uuid,
  versionId: uuid,
  sha256: hash,
  printerAssignmentId: uuid,
  plate: z.number().int().min(1).max(1000),
  outcome: z.literal('requested'),
})
export type ReplayAuditFetch = (
  url: string,
  options: {
    method: 'GET' | 'POST'
    retry: 0
    timeout: number
    cache: 'no-store'
    body?: {
      versionId: string
      sha256: string
      printerAssignmentId: string
      plate: number
    }
  },
) => Promise<unknown>

const stale = (): ReplayResult => ({
  outcome: 'not-sent',
  code: 'stale-selection',
})
const unavailable = (): ReplayResult => ({
  outcome: 'not-sent',
  code: 'library-unavailable',
  message:
    'Não foi possível confirmar o registro da solicitação. Nenhum comando foi enviado. O registro pode ter sido salvo; tente novamente apenas por sua decisão.',
})

/** One intent per user send. The receipt is evidence only, never command authority. */
export async function replayWithRequestedAudit(input: {
  farmId: string
  printerAssignmentId: string
  versionId?: string
  args: LibraryPrintArgs
  current: () => boolean
  fetch: ReplayAuditFetch
  run: (args: LibraryPrintArgs) => Promise<ReplayResult>
}): Promise<ReplayResult> {
  const { farmId, printerAssignmentId, versionId, current, fetch, run } = input
  // Parse creates an independent snapshot, including optional material mapping.
  const parsedArgs = LibraryPrintArgs.safeParse(input.args)
  if (
    !parsedArgs.success ||
    !uuid.safeParse(farmId).success ||
    !uuid.safeParse(printerAssignmentId).success ||
    (versionId !== undefined && !uuid.safeParse(versionId).success) ||
    !current()
  )
    return stale()
  const args = parsedArgs.data
  const plate = args.plate ?? 1
  const base = `/api/farms/${farmId}/library`
  const options = { retry: 0, timeout: 5_000, cache: 'no-store' } as const
  let source: z.infer<typeof sourceResponse>
  try {
    const response = await fetch(
      versionId !== undefined
        ? `${base}/versions/${versionId}`
        : `${base}/replay-source?sha256=${args.sha256}`,
      { ...options, method: 'GET' },
    )
    if (!current()) return stale()
    const parsed = sourceResponse.safeParse(response)
    if (
      !parsed.success ||
      (versionId !== undefined && parsed.data.version.id !== versionId) ||
      parsed.data.version.sha256 !== args.sha256 ||
      parsed.data.version.plateCount < plate
    )
      return stale()
    source = parsed.data
  } catch (error) {
    if (!current()) return stale()
    return typeof error === 'object' &&
      error !== null &&
      (('statusCode' in error && error.statusCode === 404) ||
        ('status' in error && error.status === 404))
      ? stale()
      : unavailable()
  }
  const body = {
    versionId: source.version.id,
    sha256: args.sha256,
    printerAssignmentId,
    plate,
  }
  if (!current()) return stale()
  try {
    // No automatic retry: a lost response may still have persisted the intent.
    const response = await fetch(`${base}/replay-requests`, {
      ...options,
      method: 'POST',
      body,
    })
    if (!current()) return stale()
    const receipt = receiptResponse.safeParse(response)
    if (
      !receipt.success ||
      receipt.data.versionId !== body.versionId ||
      receipt.data.sha256 !== body.sha256 ||
      receipt.data.printerAssignmentId !== body.printerAssignmentId ||
      receipt.data.plate !== body.plate
    )
      return unavailable()
  } catch {
    return current() ? unavailable() : stale()
  }
  if (!current()) return stale()
  // Once dispatch starts its existing outcome, including unknown, passes through unchanged.
  return run(args)
}
