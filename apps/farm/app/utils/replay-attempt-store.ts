import { z } from 'zod'
import {
  authenticatedRecoveryEvidence,
  consumeAuthenticatedRecoveryRead,
  type AuthenticatedRecoveryRead,
} from './webrtc/pause-control-peer.ts'
import { canonicalize } from '../../../../packages/farm-protocol/src/canonical.ts'
import { SignedCommandV2 } from '../../../../packages/farm-protocol/src/command-v2.ts'
import { MAX_PAUSE_CHANNEL_SEQUENCE } from '../../../../packages/farm-protocol/src/pause-channel.ts'
import {
  ReplayAttemptRef,
  ReplayRecoveryRequest,
  ReplayOutcomeEvidence,
  ReplayInspectionReceipt,
} from '../../../../packages/farm-protocol/src/replay-recovery.ts'

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const time = z.number().int().nonnegative().safe()
export const ReplayContext = ReplayAttemptRef.pick({
  account_id: true,
  key_id: true,
  browser_thumbprint: true,
  origin: true,
  farm_id: true,
  agent_id: true,
  assignment_id: true,
  printer_key: true,
})
  .extend({ epoch: z.string().min(1).max(128) })
  .strict()
export type ReplayContext = z.infer<typeof ReplayContext>
export const ReplayAttempt = z.strictObject({
  version: z.literal(1),
  attempt: ReplayAttemptRef,
  context: ReplayContext,
  itemId: z.string().uuid(),
  versionId: z.string().uuid(),
  sha256: digest,
  plate: z.number().int().nonnegative().nullable(),
  contextCommitment: digest,
  createdAt: time,
  originalOutcome: z.enum([
    'pending',
    'not-sent',
    'applied',
    'outcome-unknown',
  ]),
})
export type ReplayAttempt = z.infer<typeof ReplayAttempt>
export const OriginalTransportResult = z.strictObject({
  outcome: z.enum(['not-sent', 'applied', 'outcome-unknown']),
  recordedAt: time,
})
export type OriginalTransportResult = z.infer<typeof OriginalTransportResult>
/**
 * Exact terminal read for a pending handoff whose first transport result is
 * still absent. It carries no authority: the caller must already have verified
 * the authenticated peer and its current authorization. It binds the complete
 * immutable original attempt, context and raw wire digest together with the
 * identity and time of the fresh recovery response that produced it. Historical
 * evidence and boolean authorization flags are never accepted as input.
 */
export const AuthorizedTerminalRecovery = z.strictObject({
  outcome: z.enum(['not-sent', 'applied']),
  attempt: ReplayAttemptRef,
  context: ReplayContext,
  request_id: SignedCommandV2.shape.cmd_id,
  transport_id: SignedCommandV2.shape.transport_id,
  seq: z.number().int().min(0).max(MAX_PAUSE_CHANNEL_SEQUENCE),
  recovered_at: time,
})
export type AuthorizedTerminalRecovery = z.infer<
  typeof AuthorizedTerminalRecovery
>
const rowFields = {
  prepared: ReplayAttempt,
  evidence: ReplayOutcomeEvidence.nullable(),
  receipt: ReplayInspectionReceipt.nullable(),
}
const rowSchema = z
  .union([
    z.strictObject(rowFields),
    z.strictObject({
      ...rowFields,
      version: z.literal(2),
      handoff_sha256: digest,
      unknownEvidence: z.boolean(),
      originalTransportResult: OriginalTransportResult.nullable(),
      recoveryRead: z
        .strictObject({
          request_id: z.uuid(),
          transport_id: z.uuid(),
          seq: z.number().int().nonnegative().safe(),
        })
        .optional(),
      recoveryResult: z
        .strictObject({
          evidence: ReplayOutcomeEvidence,
          recordedAt: time,
        })
        .optional(),
    }),
    z.strictObject({
      ...rowFields,
      version: z.literal(3),
      handoff_sha256: digest,
      unknownEvidence: z.boolean(),
      originalTransportResult: OriginalTransportResult.nullable(),
      authorizedTerminalRecovery: AuthorizedTerminalRecovery,
    }),
  ])
  .superRefine((row, ctx) => {
    const original = row.prepared
    const { epoch: _epoch, ...binding } = original.context
    if (
      canonicalize(binding) !==
      canonicalize(
        ReplayContext.omit({ epoch: true }).strip().parse(original.attempt),
      )
    )
      ctx.addIssue({ code: 'custom', message: 'Context mismatch' })
    if (
      'version' in row &&
      (original.originalOutcome !== 'pending' ||
        (row.originalTransportResult !== null &&
          row.originalTransportResult.recordedAt < original.createdAt))
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Invalid original handoff result',
      })
    if (
      'version' in row &&
      row.version === 2 &&
      row.recoveryResult &&
      (row.recoveryRead ||
        !['applied', 'not-sent'].includes(
          row.recoveryResult.evidence.outcome,
        ) ||
        row.recoveryResult.evidence.finished_at === null ||
        row.recoveryResult.recordedAt < original.createdAt)
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid recovery result' })
    if (
      'authorizedTerminalRecovery' in row &&
      (original.originalOutcome !== 'pending' ||
        canonicalize(row.authorizedTerminalRecovery.attempt) !==
          canonicalize(original.attempt) ||
        canonicalize(row.authorizedTerminalRecovery.context) !==
          canonicalize(original.context) ||
        row.authorizedTerminalRecovery.recovered_at < original.createdAt)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Invalid authorized terminal recovery',
      })
    if (
      row.receipt &&
      (canonicalize(row.receipt.attempt) !== canonicalize(original.attempt) ||
        !row.evidence ||
        (row.evidence.outcome !== 'outcome-unknown' &&
          original.originalOutcome !== 'outcome-unknown' &&
          !(
            'version' in row &&
            row.originalTransportResult?.outcome === 'outcome-unknown'
          )) ||
        row.evidence.finished_at === null ||
        row.receipt.inspected_at < row.evidence.finished_at ||
        !['pending', 'outcome-unknown'].includes(original.originalOutcome) ||
        ('version' in row &&
          row.originalTransportResult !== null &&
          row.originalTransportResult.outcome !== 'outcome-unknown' &&
          !row.unknownEvidence))
    )
      ctx.addIssue({ code: 'custom', message: 'Receipt mismatch' })
  })
type Row = z.infer<typeof rowSchema>
export type ReplayAttemptLoad =
  { status: 'available'; records: Row[] } | { status: 'unavailable' }
const same = (a: unknown, b: unknown) => canonicalize(a) === canonicalize(b)
const failure = () => new Error('Replay attempt storage unavailable or invalid')
const storeName = 'attempts'
function parseRow(value: unknown): Row {
  const row = rowSchema.parse(value)
  if (new TextEncoder().encode(canonicalize(row)).byteLength > 4096)
    throw failure()
  return row
}
function samePartition(left: ReplayContext, right: ReplayContext): boolean {
  return (
    left.account_id === right.account_id &&
    left.origin === right.origin &&
    left.browser_thumbprint === right.browser_thumbprint
  )
}
function samePrinter(left: ReplayContext, right: ReplayContext): boolean {
  return (
    left.farm_id === right.farm_id && left.printer_key === right.printer_key
  )
}
function mismatchedContext(left: ReplayContext, right: ReplayContext): boolean {
  return (
    samePartition(left, right) &&
    (left.key_id !== right.key_id ||
      left.epoch !== right.epoch ||
      (samePrinter(left, right) && !same(left, right)))
  )
}
function resolvedAt(row: Row): number | null {
  if (row.receipt) return row.receipt.inspected_at
  if ('version' in row && row.version === 2 && row.recoveryRead) return null
  const result = 'version' in row ? row.originalTransportResult : null
  if (
    ('version' in row && row.unknownEvidence) ||
    row.prepared.originalOutcome === 'outcome-unknown' ||
    result?.outcome === 'outcome-unknown' ||
    row.evidence?.outcome === 'outcome-unknown'
  )
    return null
  // A verified terminal read stays distinct from any late actual first result.
  if ('authorizedTerminalRecovery' in row)
    return row.authorizedTerminalRecovery.recovered_at
  if (row.prepared.originalOutcome === 'pending')
    return (
      result?.recordedAt ??
      ('version' in row && row.version === 2
        ? (row.recoveryResult?.recordedAt ?? null)
        : null)
    )
  return row.evidence?.finished_at ?? null
}
export class ReplayAttemptBlockedError extends Error {
  constructor() {
    super('Replay attempt blocked by an unresolved attempt')
  }
}
export async function replaySha256(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  )
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}
const handoffHandle = z.string().regex(/^[A-Za-z0-9_-]{43}$/)

/** Inactive storage only: no send callback, command wire or remote authority. */
export function createReplayAttemptStore(factory?: IDBFactory) {
  function open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = (factory ?? globalThis.indexedDB).open(
        'open3dfarmmanager-replay-attempts',
        1,
      )
      let abandoned = false
      request.onupgradeneeded = () =>
        request.result.createObjectStore(storeName, {
          keyPath: 'prepared.attempt.cmd_id',
        })
      request.onerror = () => reject(failure())
      request.onblocked = () => {
        abandoned = true
        reject(failure())
      }
      request.onsuccess = () => {
        if (abandoned) {
          request.result.close()
          return
        }
        request.result.onversionchange = () => request.result.close()
        resolve(request.result)
      }
    })
  }
  async function transact<T>(
    contextInput: ReplayContext,
    update: (rows: Row[], store: IDBObjectStore, context: ReplayContext) => T,
    liveContext = contextInput,
  ): Promise<T> {
    const context = ReplayContext.parse(contextInput)
    const db = await open()
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite', {
          durability: 'strict',
        })
        const store = tx.objectStore(storeName)
        let result: T
        let cause: unknown
        const request = store.getAll(undefined, 1001)
        tx.onabort = () =>
          reject(cause instanceof ReplayAttemptBlockedError ? cause : failure())
        tx.onerror = () => reject(failure())
        tx.oncomplete = () => resolve(result)
        request.onsuccess = () => {
          try {
            if (!same(ReplayContext.parse(liveContext), context))
              throw failure()
            const values: unknown = request.result
            if (!Array.isArray(values) || values.length > 1000) throw failure()
            const rows = values.map(parseRow)
            // Only unresolved attempts can block another context in this partition.
            if (
              rows.some(
                (row) =>
                  resolvedAt(row) === null &&
                  mismatchedContext(row.prepared.context, context),
              )
            )
              throw failure()
            result = update(rows, store, context)
          } catch (error) {
            cause = error
            tx.abort()
          }
        }
      })
    } finally {
      db.close()
    }
  }
  return {
    async prepareReplayHandoff(
      input: ReplayAttempt,
      now: number,
    ): Promise<{ handle: string }> {
      const prepared = ReplayAttempt.parse(input)
      time.parse(now)
      if (prepared.originalOutcome !== 'pending' || now < prepared.createdAt)
        throw failure()
      const handle = handoffHandle.parse(
        btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/, ''),
      )
      const handoff_sha256 = await replaySha256(handle)
      if (
        prepared.contextCommitment !==
        (await replaySha256(canonicalize(prepared.context)))
      )
        throw failure()
      const row = parseRow({
        version: 2,
        prepared,
        handoff_sha256,
        originalTransportResult: null,
        unknownEvidence: false,
        evidence: null,
        receipt: null,
      })
      await transact(
        prepared.context,
        (rows, store) => {
          if (
            rows.some(
              (old) => old.prepared.attempt.cmd_id === prepared.attempt.cmd_id,
            )
          )
            throw failure()
          if (
            rows.some(
              (old) =>
                resolvedAt(old) === null &&
                samePartition(old.prepared.context, prepared.context) &&
                samePrinter(old.prepared.context, prepared.context),
            )
          )
            throw new ReplayAttemptBlockedError()
          let count = rows.length
          for (const old of rows) {
            const resolved = resolvedAt(old)
            if (
              samePartition(old.prepared.context, prepared.context) &&
              resolved !== null &&
              now >= resolved + 600_000
            ) {
              store.delete(old.prepared.attempt.cmd_id)
              count--
            }
          }
          if (count >= 1000) throw failure()
          store.add(row)
        },
        input.context,
      )
      return { handle }
    },
    async recordOriginalTransportResult(input: {
      context: ReplayContext
      attempt: ReplayAttemptRef
      handle: string
      result: OriginalTransportResult
    }): Promise<void> {
      const context = ReplayContext.parse(input.context)
      const attempt = ReplayAttemptRef.parse(input.attempt)
      const handle = handoffHandle.parse(input.handle)
      const result = OriginalTransportResult.parse(input.result)
      const hash = await replaySha256(handle)
      await transact(
        context,
        (rows, store, capturedContext) => {
          const row = rows.find(
            (value) =>
              same(value.prepared.attempt, attempt) &&
              same(value.prepared.context, capturedContext),
          )
          if (
            !row ||
            !('version' in row) ||
            row.handoff_sha256 !== hash ||
            (row.originalTransportResult !== null &&
              !same(row.originalTransportResult, result))
          )
            throw failure()
          if (row.originalTransportResult !== null) return
          store.put(parseRow({ ...row, originalTransportResult: result }))
        },
        input.context,
      )
    },
    /**
     * Record a fresh authorized exact terminal read for a pending handoff whose
     * first transport result is still absent. It never writes, infers or repairs
     * that first result, and it grants no send or retry permission. Only the
     * complete original attempt and context of the stored handoff, together with
     * the new response identity and time, are admitted. First mutation requires
     * the same opaque live peer proof and durable read barrier as v2 recovery.
     */
    async recordAuthorizedTerminalRecovery(
      input: AuthorizedTerminalRecovery,
      now: number,
      proof?: AuthenticatedRecoveryRead,
    ): Promise<void> {
      const recovery = AuthorizedTerminalRecovery.parse(input)
      time.parse(now)
      if (now < recovery.recovered_at) throw failure()
      await transact(
        recovery.context,
        (rows, store, capturedContext) => {
          const row = rows.find(
            (value) =>
              same(value.prepared.attempt, recovery.attempt) &&
              same(value.prepared.context, capturedContext),
          )
          if (
            !row ||
            !('version' in row) ||
            row.prepared.originalOutcome !== 'pending' ||
            row.originalTransportResult !== null ||
            row.receipt !== null ||
            row.unknownEvidence ||
            row.evidence?.outcome === 'outcome-unknown' ||
            ('recoveryResult' in row && row.recoveryResult !== undefined) ||
            recovery.recovered_at < row.prepared.createdAt
          )
            throw failure()
          if ('authorizedTerminalRecovery' in row) {
            if (!same(row.authorizedTerminalRecovery, recovery)) throw failure()
            return
          }
          if (
            row.version !== 2 ||
            !row.recoveryRead ||
            !proof ||
            row.recoveryRead.request_id !== recovery.request_id ||
            row.recoveryRead.transport_id !== recovery.transport_id ||
            row.recoveryRead.seq !== recovery.seq
          )
            throw failure()
          const evidence = authenticatedRecoveryEvidence(
            proof,
            recovery.attempt,
            row.recoveryRead,
          )
          if (!evidence || evidence.outcome !== recovery.outcome)
            throw failure()
          const { recoveryRead: _read, ...resolved } = row
          store.put(
            parseRow({
              ...resolved,
              version: 3,
              authorizedTerminalRecovery: recovery,
            }),
          )
          consumeAuthenticatedRecoveryRead(proof)
        },
        input.context,
      )
    },
    async persistReplayAttempt(
      input: ReplayAttempt,
      now: number,
    ): Promise<void> {
      const prepared = ReplayAttempt.parse(input)
      time.parse(now)
      const row = parseRow({ prepared, evidence: null, receipt: null })
      await transact(prepared.context, (rows, store) => {
        const existing = rows.find(
          (value) => value.prepared.attempt.cmd_id === prepared.attempt.cmd_id,
        )
        if (existing && !same(existing.prepared, prepared)) throw failure()
        let count = rows.length
        for (const old of rows) {
          const resolved = resolvedAt(old)
          if (
            samePartition(old.prepared.context, prepared.context) &&
            resolved !== null &&
            now >= resolved + 600_000
          ) {
            store.delete(old.prepared.attempt.cmd_id)
            count--
          }
        }
        // An expired idempotent write must not recreate its historical attempt.
        if (existing) return
        if (count >= 1000) throw failure()
        store.add(row)
      })
    },
    async loadReplayAttempts(
      context: ReplayContext,
    ): Promise<ReplayAttemptLoad> {
      try {
        return await transact(context, (rows, _store, capturedContext) => ({
          status: 'available' as const,
          records: rows.filter((row) =>
            same(row.prepared.context, capturedContext),
          ),
        }))
      } catch {
        return { status: 'unavailable' }
      }
    },
    /** Commit an exact read barrier before delivery. An interrupted read remains inspection-only. */
    async beginReplayRecovery(
      context: ReplayContext,
      input: ReplayRecoveryRequest,
    ): Promise<void> {
      const request = ReplayRecoveryRequest.parse(input)
      if (request.t !== 'control.recovery-read') throw failure()
      await transact(context, (rows, store, capturedContext) => {
        const row = rows.find(
          (value) =>
            same(value.prepared.attempt, request.attempt) &&
            same(value.prepared.context, capturedContext),
        )
        if (
          !row ||
          !('version' in row) ||
          row.version !== 2 ||
          row.originalTransportResult !== null ||
          row.unknownEvidence ||
          row.receipt ||
          row.evidence?.outcome === 'outcome-unknown' ||
          row.recoveryRead ||
          row.recoveryResult
        )
          throw failure()
        store.put(
          parseRow({
            ...row,
            recoveryRead: {
              request_id: request.request_id,
              transport_id: request.transport_id,
              seq: request.seq,
            },
          }),
        )
      })
    },
    async recordReplayRecovery(
      context: ReplayContext,
      attempt: ReplayAttemptRef,
      proof: AuthenticatedRecoveryRead,
      recordedAt: number,
    ): Promise<void> {
      const capturedAttempt = ReplayAttemptRef.parse(attempt)
      const at = time.parse(recordedAt)
      await transact(context, (rows, store, capturedContext) => {
        const row = rows.find(
          (value) =>
            same(value.prepared.attempt, capturedAttempt) &&
            same(value.prepared.context, capturedContext),
        )
        if (
          !row ||
          !('version' in row) ||
          row.version !== 2 ||
          !row.recoveryRead ||
          row.unknownEvidence ||
          row.receipt ||
          row.evidence?.outcome === 'outcome-unknown'
        )
          throw failure()
        const evidence = authenticatedRecoveryEvidence(
          proof,
          capturedAttempt,
          row.recoveryRead,
        )
        if (
          !evidence ||
          (row.originalTransportResult !== null &&
            row.originalTransportResult.outcome !== evidence.outcome)
        )
          throw failure()
        if (evidence.outcome === 'outcome-unknown') {
          store.put(parseRow({ ...row, evidence, unknownEvidence: true }))
          consumeAuthenticatedRecoveryRead(proof)
          return
        }
        const recoveryResult = { evidence, recordedAt: at }
        if (row.recoveryResult && !same(row.recoveryResult, recoveryResult))
          throw failure()
        const { recoveryRead: _read, ...resolved } = row
        store.put(parseRow({ ...resolved, recoveryResult }))
        consumeAuthenticatedRecoveryRead(proof)
      })
    },
    async recordReplayEvidence(
      context: ReplayContext,
      attempt: ReplayAttemptRef,
      input: ReplayOutcomeEvidence,
    ): Promise<void> {
      const capturedAttempt = ReplayAttemptRef.parse(attempt)
      const evidence = ReplayOutcomeEvidence.parse(input)
      await transact(context, (rows, store, capturedContext) => {
        const row = rows.find(
          (value) =>
            same(value.prepared.attempt, capturedAttempt) &&
            same(value.prepared.context, capturedContext),
        )
        if (!row) throw failure()
        const previous = row.evidence
        if (
          previous &&
          !same(previous, evidence) &&
          !(
            previous.outcome === 'outcome-unknown' &&
            previous.finished_at === null &&
            evidence.finished_at !== null &&
            previous.claimed_at === evidence.claimed_at
          )
        )
          throw failure()
        store.put(
          parseRow({
            ...row,
            evidence,
            ...('version' in row
              ? {
                  unknownEvidence:
                    row.unknownEvidence ||
                    evidence.outcome === 'outcome-unknown',
                }
              : {}),
          }),
        )
      })
    },
    /** Accept only an externally authorized exact receipt; this method grants no send permission. */
    async recordReplayInspection(
      context: ReplayContext,
      input: ReplayInspectionReceipt,
    ): Promise<void> {
      const receipt = ReplayInspectionReceipt.parse(input)
      await transact(context, (rows, store, capturedContext) => {
        const row = rows.find(
          (value) =>
            same(value.prepared.attempt, receipt.attempt) &&
            same(value.prepared.context, capturedContext),
        )
        if (!row || (row.receipt && !same(row.receipt, receipt)))
          throw failure()
        store.put(parseRow({ ...row, receipt }))
      })
    },
  }
}

const inactiveStore = createReplayAttemptStore()
export const persistReplayAttempt = inactiveStore.persistReplayAttempt
export const loadReplayAttempts = inactiveStore.loadReplayAttempts
export const recordReplayEvidence = inactiveStore.recordReplayEvidence
export const recordReplayInspection = inactiveStore.recordReplayInspection

export const prepareReplayHandoff = inactiveStore.prepareReplayHandoff
export const recordOriginalTransportResult =
  inactiveStore.recordOriginalTransportResult
export const recordAuthorizedTerminalRecovery =
  inactiveStore.recordAuthorizedTerminalRecovery
