import { z } from 'zod'
import { canonicalize } from '../../../../packages/farm-protocol/src/canonical'
import {
  ReplayAttemptRef,
  ReplayOutcomeEvidence,
  ReplayInspectionReceipt,
} from '../../../../packages/farm-protocol/src/replay-recovery'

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
const rowSchema = z
  .strictObject({
    prepared: ReplayAttempt,
    evidence: ReplayOutcomeEvidence.nullable(),
    receipt: ReplayInspectionReceipt.nullable(),
  })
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
      row.receipt &&
      (canonicalize(row.receipt.attempt) !== canonicalize(original.attempt) ||
        row.evidence?.outcome !== 'outcome-unknown' ||
        row.evidence.finished_at === null ||
        row.receipt.inspected_at < row.evidence.finished_at)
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
function resolvedAt(row: Row): number | null {
  if (row.receipt) return row.receipt.inspected_at
  if (
    row.prepared.originalOutcome === 'outcome-unknown' ||
    row.prepared.originalOutcome === 'pending'
  )
    return null
  return row.evidence?.outcome !== 'outcome-unknown'
    ? (row.evidence?.finished_at ?? null)
    : null
}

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
        const request = store.getAll(undefined, 1001)
        tx.onabort = () => reject(failure())
        tx.onerror = () => reject(failure())
        tx.oncomplete = () => resolve(result)
        request.onsuccess = () => {
          try {
            if (!same(ReplayContext.parse(contextInput), context))
              throw failure()
            const values: unknown = request.result
            if (!Array.isArray(values) || values.length > 1000) throw failure()
            const rows = values.map(parseRow)
            // Only unresolved attempts can block another context in this partition.
            if (
              rows.some(
                (row) =>
                  samePartition(row.prepared.context, context) &&
                  resolvedAt(row) === null &&
                  !same(row.prepared.context, context),
              )
            )
              throw failure()
            result = update(rows, store, context)
          } catch {
            tx.abort()
          }
        }
      })
    } finally {
      db.close()
    }
  }
  return {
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
        store.put(parseRow({ ...row, evidence }))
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
