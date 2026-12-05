// SPDX-License-Identifier: MIT
import {
  formatDateTime,
  formatDuration,
  formatNumber,
} from '../../utils/ui-format.ts'
import {
  recordedFilamentText,
  type JobHistoryItem,
} from '../../utils/job-history-view.ts'

/** One `server.history.list` job as the detail `history` query returns it. */
export type PrinterHistoryJob = {
  id: string
  file: string
  state: string
  startedAtMs: number
  durationSeconds: number
}
/** The detail `totals` query result. */
export type PrinterHistoryTotals = {
  jobs: number
  printSeconds: number
  filamentMm: number
  longestJobSeconds?: number
}

/** Rows shown per page. */
export const HISTORY_PAGE_SIZE = 20
/** Hard ceiling on merged rows, whatever either source sends. */
export const HISTORY_MAX_ROWS = 256
/** A recorded end is observed late; ends this close are the same job. */
export const HISTORY_MATCH_TOLERANCE_MS = 120_000

export type HistorySource = 'moonraker' | 'openfarm' | 'both'
export type HistoryRow = {
  key: string
  filename: string
  outcome: string
  /** Sort key; 0 when unknown. A job in progress has one but no `ended`. */
  endedAtMs: number
  ended: string
  duration: string
  filament: string
  source: HistorySource
  sourceLabel: string
  /** Library version of the linked OpenFarm job; replay needs it. */
  librarySha256?: string
  openfarmJobId?: string
}

const outcomeLabels: Readonly<Record<string, string>> = {
  completed: 'Concluído',
  cancelled: 'Cancelado',
  in_progress: 'Em andamento',
}
const sourceLabels: Readonly<Record<HistorySource, string>> = {
  moonraker: 'Impressora',
  openfarm: 'OpenFarm',
  both: 'Impressora e OpenFarm',
}
const openfarmOutcome = {
  completed: 'Concluído',
  cancelled: 'Cancelado',
  failed: 'Falhou',
} as const

const unknownOutcome = 'Não informado'
const unknownFile = 'Arquivo desconhecido'

/**
 * pt-BR outcome for a Moonraker history status. A missing status is unknown;
 * any other unrecognised status failed.
 */
export function moonrakerOutcomeLabel(state: string): string {
  if (typeof state !== 'string' || !state.trim()) return unknownOutcome
  return Object.hasOwn(outcomeLabels, state) ? outcomeLabels[state]! : 'Falhou'
}

export function durationText(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0)
    return 'Não informada'
  const total = Math.round(seconds)
  return total < 60
    ? `${formatNumber(total)} s`
    : (formatDuration(total) ?? 'Não informada')
}

export function filamentText(millimetres: number | undefined): string {
  return millimetres === undefined || !Number.isFinite(millimetres)
    ? 'Não informado'
    : `${formatNumber(millimetres / 1000, { maximumFractionDigits: 1 })} m`
}

/** A positive time a Date can hold; 0 is what a missing time arrives as. */
const isTime = (ms: number) =>
  Number.isFinite(ms) && ms > 0 && Number.isFinite(new Date(ms).getTime())

/**
 * The wire carries start and total duration, so the end is derived. Undefined
 * when either one is missing or malformed.
 */
function endOf(job: PrinterHistoryJob): number | undefined {
  const { startedAtMs, durationSeconds } = job
  if (!isTime(startedAtMs)) return undefined
  if (!Number.isFinite(durationSeconds) || durationSeconds < 0) return undefined
  const end = startedAtMs + Math.round(durationSeconds * 1000)
  return isTime(end) ? end : undefined
}

const endedText = (end: number | undefined) =>
  (end === undefined ? undefined : formatDateTime(end)) ?? 'Não informada'

/**
 * Merges the printer's own history with the OpenFarm job history of the same
 * printer. A job both know (same file, ends within the tolerance) is one row
 * carrying the OpenFarm library link. Newest first, never more than
 * HISTORY_MAX_ROWS.
 */
export function mergeHistory(
  printerJobs: readonly PrinterHistoryJob[],
  openfarmJobs: readonly JobHistoryItem[],
): HistoryRow[] {
  const free = new Map(openfarmJobs.map((job) => [job.id, job]))
  const rows: HistoryRow[] = []
  for (const job of printerJobs.slice(0, HISTORY_MAX_ROWS)) {
    const end = endOf(job)
    // A running job has not ended, so no finished record can be the same job.
    const running = job.state === 'in_progress'
    const matchEnd = running || !job.file ? undefined : end
    let best: JobHistoryItem | undefined
    if (matchEnd !== undefined)
      for (const candidate of free.values()) {
        const gap = Math.abs(candidate.endedAt - matchEnd)
        if (
          candidate.filename === job.file &&
          gap <= HISTORY_MATCH_TOLERANCE_MS &&
          (!best || gap < Math.abs(best.endedAt - matchEnd))
        )
          best = candidate
      }
    if (best) free.delete(best.id)
    rows.push({
      key: `moonraker:${job.id}`,
      filename: job.file || unknownFile,
      outcome: moonrakerOutcomeLabel(job.state),
      endedAtMs: end ?? 0,
      ended: endedText(running ? undefined : end),
      duration: durationText(job.durationSeconds),
      filament: best
        ? recordedFilamentText(best.filamentUsage)
        : 'Sem registro no OpenFarm',
      source: best ? 'both' : 'moonraker',
      sourceLabel: sourceLabels[best ? 'both' : 'moonraker'],
      ...(best?.librarySha256 ? { librarySha256: best.librarySha256 } : {}),
      ...(best ? { openfarmJobId: best.id } : {}),
    })
  }
  for (const job of free.values()) {
    const end = isTime(job.endedAt) ? job.endedAt : undefined
    rows.push({
      key: `openfarm:${job.id}`,
      filename: job.filename || unknownFile,
      outcome: Object.hasOwn(openfarmOutcome, job.outcome)
        ? openfarmOutcome[job.outcome]
        : unknownOutcome,
      endedAtMs: end ?? 0,
      ended: endedText(end),
      duration: durationText(
        job.printDurationSeconds ?? job.totalDurationSeconds,
      ),
      filament: recordedFilamentText(job.filamentUsage),
      source: 'openfarm',
      sourceLabel: sourceLabels.openfarm,
      ...(job.librarySha256 ? { librarySha256: job.librarySha256 } : {}),
      openfarmJobId: job.id,
    })
  }
  return rows
    .sort((a, b) => b.endedAtMs - a.endedAtMs)
    .slice(0, HISTORY_MAX_ROWS)
}

/** One bounded page of rows; the page number is clamped into range. */
export function historyPage<T>(rows: readonly T[], requested: number) {
  const pages = Math.max(1, Math.ceil(rows.length / HISTORY_PAGE_SIZE))
  const page = Math.min(pages, Math.max(1, Math.trunc(requested) || 1))
  return {
    page,
    pages,
    rows: rows.slice((page - 1) * HISTORY_PAGE_SIZE, page * HISTORY_PAGE_SIZE),
  }
}
