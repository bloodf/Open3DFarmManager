// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { isAnycubicFaultCode } from '../anycubic/alerts.ts'
import type { KobraXFacts, KobraXFactsTracker } from './facts.ts'
import { isKobraXJobAction } from './job-actions.ts'
import type { KobraXReport } from './requests.ts'

export interface KobraXSlotUsage {
  /** Local ACE slot index; omitted boxId is the legacy first box only. */
  boxId?: number
  slot: number
  grams: number
  materialType?: string
  colorHex?: string
}

export interface KobraXJobUsage {
  /** Stable per job, for booking once. */
  jobKey: string
  filename?: string
  outcome: 'completed' | 'cancelled' | 'failed'
  endedAt: number
  slots: readonly KobraXSlotUsage[]
}

type Reading = {
  boxId: number
  slot: number
  grams: number
  detail: KobraXFacts['boxes'][number]['slots'][number]
}
type Baseline = Map<string, Reading>

// ace._indexed / aggregate_slots: reported box and local index identify a spool,
// independently of report order or the holder-dependent print AMS index.
function remainingGrams(facts: KobraXFacts): Baseline {
  const grams: Baseline = new Map()
  const seen = new Set<string>()
  const duplicateBoxes = new Set(
    facts.boxes
      .filter(
        (box, index, boxes) =>
          boxes.findIndex((other) => other.id === box.id) !== index,
      )
      .map((box) => box.id),
  )
  for (const box of facts.boxes) {
    if (
      box.identityUnresolved ||
      !Number.isSafeInteger(box.id) ||
      box.id < -1 ||
      box.id > 3 ||
      duplicateBoxes.has(box.id)
    )
      continue
    for (const slot of box.slots) {
      if (
        slot.identityUnresolved ||
        !Number.isSafeInteger(slot.index) ||
        slot.index < 0 ||
        slot.index > 3
      )
        continue
      const key = `${box.id}:${slot.index}`
      if (seen.has(key)) {
        grams.delete(key)
        continue
      }
      seen.add(key)
      if (
        slot.remainingPercent === undefined ||
        slot.weightGrams === undefined ||
        !Number.isFinite(slot.remainingPercent) ||
        slot.remainingPercent < 0 ||
        slot.remainingPercent > 100 ||
        !Number.isFinite(slot.weightGrams) ||
        slot.weightGrams <= 0
      )
        continue
      grams.set(key, {
        boxId: box.id,
        slot: slot.index,
        grams: (slot.remainingPercent / 100) * slot.weightGrams,
        detail: slot,
      })
    }
  }
  return grams
}

/**
 * Filament used per ACE slot, measured as the drop in the reported remaining
 * material between the start and the end of a job. Resolution is the ACE
 * percentage step. A job already running when the Connector connected has no
 * baseline and reports no usage rather than a guess.
 */
export function createKobraXUsage(input: {
  facts: KobraXFactsTracker
  onUsage(usage: KobraXJobUsage): void
  /** Waits for the final ACE report after the job ends. */
  settleMs?: number
  now?: () => number
}) {
  const now = input.now ?? Date.now
  const settleMs = input.settleMs ?? 1000
  let baseline: Baseline | undefined
  let startedAt = 0
  let filename: string | undefined
  let pending: NodeJS.Timeout | undefined
  let pendingEmit: (() => void) | undefined
  let explicitIdentity = false
  const keys = new Map<string, number>()
  const unsubscribe = input.facts.subscribe((next, previous) => {
    if (!previous.jobActive && next.jobActive) {
      // Seal the previous job before a new job can change its final readings.
      pendingEmit?.()
      baseline = remainingGrams(next)
      explicitIdentity =
        next.boxes.length > 1 || next.boxes.some((box) => box.id !== 0)
      startedAt = now()
      filename = next.filename
    } else if (baseline && !filename && next.jobActive && next.filename)
      filename = next.filename
  })

  function finish(outcome: KobraXJobUsage['outcome'], endedAt: number) {
    const start = baseline
    const baseKey = `${filename ?? 'job'}:${startedAt}`
    const occurrence = keys.get(baseKey) ?? 0
    const key = occurrence === 0 ? baseKey : `${baseKey}:${occurrence}`
    const explicit = explicitIdentity
    const name = filename
    baseline = undefined
    if (!start) return
    keys.set(baseKey, occurrence + 1)
    const emit = () => {
      clearTimeout(pending)
      pending = undefined
      pendingEmit = undefined
      const facts = input.facts.get()
      const end = remainingGrams(facts)
      const slots: KobraXSlotUsage[] = []
      for (const [identity, before] of start) {
        const after = end.get(identity)
        if (!after) continue
        const grams = Math.round((before.grams - after.grams) * 10) / 10
        if (!Number.isFinite(grams) || grams <= 0) continue
        const detail = after.detail
        slots.push({
          ...(explicit || facts.boxes.length > 1 || before.boxId !== 0
            ? { boxId: before.boxId }
            : {}),
          slot: before.slot,
          grams,
          ...(detail.materialType ? { materialType: detail.materialType } : {}),
          ...(detail.colorHex ? { colorHex: detail.colorHex } : {}),
        })
      }
      input.onUsage({
        jobKey: key,
        ...(name ? { filename: name } : {}),
        outcome,
        endedAt,
        slots,
      })
    }
    if (settleMs > 0) {
      pendingEmit = emit
      pending = setTimeout(emit, settleMs)
    } else emit()
  }

  return {
    report(report: KobraXReport) {
      if (report.type !== 'print' || !isKobraXJobAction(report.action)) return
      if (report.state === 'finished') finish('completed', now())
      else if (report.state === 'stoped')
        finish(isAnycubicFaultCode(report.code) ? 'failed' : 'cancelled', now())
    },
    close() {
      unsubscribe()
      clearTimeout(pending)
      pendingEmit = undefined
      baseline = undefined
    },
  }
}
export type KobraXUsageTracker = ReturnType<typeof createKobraXUsage>
