// SPDX-License-Identifier: MIT
import {
  formatDateTime,
  formatDuration,
  formatNumber,
} from '../../utils/ui-format.ts'
import type { JobHistoryItem } from '../../utils/job-history-view.ts'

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
  error: 'Falhou',
  failed: 'Falhou',
  interrupted: 'Falhou',
  klippy_shutdown: 'Falhou',
  klippy_disconnect: 'Falhou',
  server_exit: 'Falhou',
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
 * an unrecognised status remains unknown.
 */
export function moonrakerOutcomeLabel(state: string): string {
  if (typeof state !== 'string' || !state.trim()) return unknownOutcome
  return Object.hasOwn(outcomeLabels, state)
    ? outcomeLabels[state]!
    : 'Resultado desconhecido'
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

/** Combine histories without assuming that matching filenames identify a job. */
export function mergeHistory(
  printerJobs: readonly PrinterHistoryJob[],
  openfarmJobs: readonly JobHistoryItem[],
): HistoryRow[] {
  const rows: HistoryRow[] = []
  for (const job of printerJobs.slice(0, HISTORY_MAX_ROWS)) {
    const end = endOf(job)
    const running = job.state === 'in_progress'
    rows.push({
      key: `moonraker:${job.id}`,
      filename: job.file || unknownFile,
      outcome: moonrakerOutcomeLabel(job.state),
      endedAtMs: end ?? 0,
      ended: endedText(running ? undefined : end),
      duration: durationText(job.durationSeconds),
      source: 'moonraker',
      sourceLabel: sourceLabels.moonraker,
    })
  }
  for (const job of openfarmJobs) {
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

const usageUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** A persisted spool consumption record, distinct from a printer job. */
export type UsageHistoryRecord = {
  id: string
  printerId: string
  spoolId: number
  jobId: number | null
  grams: number
  source: string
  createdAt: number
}

export type UsageHistoryState =
  | { kind: 'unavailable' }
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'ready'; records: UsageHistoryRecord[] }

/** Reject incomplete or cross-printer responses rather than presenting partial data. */
export function parseUsageHistory(
  value: unknown,
  printerId: string,
): UsageHistoryRecord[] | null {
  if (
    !value ||
    typeof value !== 'object' ||
    !('records' in value) ||
    !Array.isArray(value.records) ||
    value.records.length > 200
  )
    return null
  const records: UsageHistoryRecord[] = []
  const ids = new Set<string>()
  for (const item of value.records) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      !('id' in item) ||
      typeof item.id !== 'string' ||
      !usageUuid.test(item.id) ||
      ids.has(item.id) ||
      !('printerId' in item) ||
      item.printerId !== printerId ||
      !('spoolId' in item) ||
      typeof item.spoolId !== 'number' ||
      !Number.isSafeInteger(item.spoolId) ||
      item.spoolId < 1 ||
      !('jobId' in item) ||
      !(
        item.jobId === null ||
        (typeof item.jobId === 'number' &&
          Number.isSafeInteger(item.jobId) &&
          item.jobId > 0)
      ) ||
      !('grams' in item) ||
      typeof item.grams !== 'number' ||
      !Number.isFinite(item.grams) ||
      item.grams < 0 ||
      item.grams > 1_000_000 ||
      !('source' in item) ||
      typeof item.source !== 'string' ||
      !('createdAt' in item) ||
      typeof item.createdAt !== 'number' ||
      !Number.isSafeInteger(item.createdAt) ||
      item.createdAt < 0 ||
      !Number.isFinite(new Date(item.createdAt).getTime())
    )
      return null
    ids.add(item.id)
    records.push({
      id: item.id,
      printerId,
      spoolId: item.spoolId,
      jobId: item.jobId,
      grams: item.grams,
      source: item.source,
      createdAt: item.createdAt,
    })
  }
  return records
}

/** Bound requests to one farm and assignment, ignoring responses from retired requests. */
export function createUsageHistoryLoader(
  fetchRecords: (
    farmId: string,
    printerId: string,
    signal: AbortSignal,
  ) => Promise<unknown>,
  publish: (state: UsageHistoryState) => void,
) {
  let current: AbortController | undefined
  function clear() {
    current?.abort()
    current = undefined
    publish({ kind: 'unavailable' })
  }
  async function load(
    farmId: string | undefined,
    printerId: string | undefined,
  ) {
    clear()
    if (
      !farmId ||
      !printerId ||
      !usageUuid.test(farmId) ||
      !usageUuid.test(printerId)
    )
      return
    const controller = new AbortController()
    current = controller
    publish({ kind: 'loading' })
    try {
      const response = await fetchRecords(farmId, printerId, controller.signal)
      if (current !== controller || controller.signal.aborted) return
      const records = parseUsageHistory(response, printerId)
      publish(records ? { kind: 'ready', records } : { kind: 'error' })
    } catch {
      if (current === controller && !controller.signal.aborted)
        publish({ kind: 'error' })
    }
  }
  return { load, clear }
}
