import { isAnycubicFaultCode } from '../anycubic/alerts.ts'
import type { KobraXFacts, KobraXFactsTracker } from './facts.ts'
import { isKobraXJobAction } from './job-actions.ts'
import type { KobraXReport } from './requests.ts'

export interface KobraXSlotUsage {
  /** ACE slot index. */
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

type Baseline = Map<number, number>

/**
 * What a job said about its own identity. A field that only the report of the
 * previous job left behind is not the identity of this one.
 */
interface JobIdentity {
  taskId?: string
  filename?: string
}

/**
 * A job that ended and still waits for its final material report. Its window
 * closes with the material report that ends the wait, or with the report that
 * starts the next job, whichever comes first.
 */
interface Settlement {
  outcome: KobraXJobUsage['outcome']
  endedAt: number
  jobKey: string
  name: string | undefined
  start: Baseline
  /** The material report that closes the window of this job. */
  end: KobraXFacts | undefined
  timer: NodeJS.Timeout | undefined
}

function remainingGrams(facts: KobraXFacts): Baseline {
  const grams: Baseline = new Map()
  for (const slot of facts.boxes[0]?.slots ?? []) {
    if (slot.remainingPercent !== undefined && slot.weightGrams !== undefined)
      grams.set(slot.index, (slot.remainingPercent / 100) * slot.weightGrams)
  }
  return grams
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** The identity the facts carry. */
function factsIdentity(facts: KobraXFacts): JobIdentity {
  const taskId = text(facts.taskId)
  const filename = text(facts.filename)
  return {
    ...(taskId === undefined ? {} : { taskId }),
    ...(filename === undefined ? {} : { filename }),
  }
}

/**
 * The identity the job reported for itself when it started. A field that the
 * starting report did not carry, and that only the report of the previous job
 * left in the facts, is not this job's identity.
 */
function startedIdentity(
  next: KobraXFacts,
  previous: KobraXFacts,
): JobIdentity {
  const own = factsIdentity(next)
  return {
    ...(own.taskId !== undefined && own.taskId !== previous.taskId
      ? { taskId: own.taskId }
      : {}),
    ...(own.filename !== undefined && own.filename !== previous.filename
      ? { filename: own.filename }
      : {}),
  }
}

/** The identity a report carries for the job it is about. */
function reportedIdentity(report: KobraXReport): JobIdentity {
  const taskId = text(report.data.taskid)
  const filename = text(report.data.filename)
  return {
    ...(taskId === undefined ? {} : { taskId }),
    ...(filename === undefined ? {} : { filename }),
  }
}

/**
 * True when the given identity names a job other than the one that owns the
 * baseline. A field that only one side knows cannot contradict the other.
 */
function contradicts(identity: JobIdentity, other: JobIdentity): boolean {
  if (
    identity.taskId !== undefined &&
    other.taskId !== undefined &&
    identity.taskId !== other.taskId
  )
    return true
  if (
    identity.filename !== undefined &&
    other.filename !== undefined &&
    identity.filename !== other.filename
  )
    return true
  return false
}

/**
 * Filament used per ACE slot, measured as the drop in the reported remaining
 * material between the start and the end of a job. Resolution is the ACE
 * percentage step. A job already running when the Connector connected has no
 * baseline and reports no usage rather than a guess.
 *
 * Only the job that owns the baseline is settled: a completion report that
 * names another job leaves this job's consumption unknown rather than
 * charging it to the wrong job. The window of a job closes with the report
 * that starts the next one, so the material the next job uses is never
 * charged to the job before it.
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
  /** The identity of the job the baseline belongs to. */
  let identity: JobIdentity = {}
  /** The jobs that ended and still wait for their final material report. */
  const waiting = new Set<Settlement>()
  let closed = false
  const unsubscribe = input.facts.subscribe((next, previous) => {
    if (!previous.jobActive && next.jobActive) {
      // The job before this one ends here. Its window closes with the report
      // that starts this job, so what this job uses is never charged to the
      // job before it.
      for (const settlement of waiting) settlement.end = next
      baseline = remainingGrams(next)
      startedAt = now()
      filename = next.filename
      identity = startedIdentity(next, previous)
    } else if (
      next.jobActive &&
      next.filename &&
      !contradicts(identity, factsIdentity(next))
    ) {
      // A report of another job never renames the running one.
      filename = next.filename
    }
  })

  function emit(settlement: Settlement, facts: KobraXFacts) {
    const end = remainingGrams(facts)
    const slots: KobraXSlotUsage[] = []
    for (const [slot, before] of settlement.start) {
      const after = end.get(slot)
      if (after === undefined) continue
      const grams = Math.round((before - after) * 10) / 10
      if (grams <= 0) continue
      const detail = facts.boxes[0]?.slots.find((s) => s.index === slot)
      slots.push({
        slot,
        grams,
        ...(detail?.materialType ? { materialType: detail.materialType } : {}),
        ...(detail?.colorHex ? { colorHex: detail.colorHex } : {}),
      })
    }
    input.onUsage({
      jobKey: settlement.jobKey,
      ...(settlement.name ? { filename: settlement.name } : {}),
      outcome: settlement.outcome,
      endedAt: settlement.endedAt,
      slots,
    })
  }

  function finish(
    outcome: KobraXJobUsage['outcome'],
    endedAt: number,
    report: KobraXReport,
  ) {
    if (closed) return
    const start = baseline
    // No baseline: the job was already settled, or it was never seen to
    // start. There is nothing to report and nothing to guess.
    if (!start) return
    // The report is about another job. This job's material stays unknown
    // rather than being settled by the report of another one.
    if (contradicts(identity, reportedIdentity(report))) return
    const settlement: Settlement = {
      outcome,
      endedAt,
      jobKey: `${filename ?? 'job'}:${startedAt}`,
      name: filename,
      start,
      end: undefined,
      timer: undefined,
    }
    baseline = undefined
    identity = {}
    if (settleMs > 0) {
      settlement.timer = setTimeout(() => {
        waiting.delete(settlement)
        if (closed) return
        emit(settlement, settlement.end ?? input.facts.get())
      }, settleMs)
      waiting.add(settlement)
    } else emit(settlement, input.facts.get())
  }

  return {
    report(report: KobraXReport) {
      if (report.type !== 'print' || !isKobraXJobAction(report.action)) return
      if (report.state === 'finished') finish('completed', now(), report)
      else if (report.state === 'stoped')
        finish(
          isAnycubicFaultCode(report.code) ? 'failed' : 'cancelled',
          now(),
          report,
        )
    },
    close() {
      closed = true
      unsubscribe()
      for (const settlement of waiting)
        if (settlement.timer) clearTimeout(settlement.timer)
      waiting.clear()
      baseline = undefined
      identity = {}
    },
  }
}
export type KobraXUsageTracker = ReturnType<typeof createKobraXUsage>
