import { formatDateTime, formatNumber } from './ui-format.ts'
import { formatJobTime } from './farm-job-view.ts'

export interface RecordedFilamentUsage {
  tool: string
  millimetres?: number | undefined
  grams?: number | undefined
}

export function recordedFilamentText(
  usage: readonly RecordedFilamentUsage[] | undefined,
): string {
  const totals: { millimetres?: number; grams?: number } = {}
  if (Array.isArray(usage)) {
    for (const record of usage) {
      if (!record || typeof record !== 'object') continue
      for (const unit of ['millimetres', 'grams'] as const) {
        const value = record[unit]
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
          const sum = (totals[unit] ?? 0) + value
          if (Number.isFinite(sum)) totals[unit] = sum
        }
      }
    }
  }
  const parts: string[] = []
  if (totals.millimetres !== undefined)
    parts.push(
      `${formatNumber(totals.millimetres / 1000, { maximumFractionDigits: 1 })} m`,
    )
  if (totals.grams !== undefined)
    parts.push(`${formatNumber(totals.grams, { maximumFractionDigits: 1 })} g`)
  return parts.length
    ? `Filamento registrado: ${parts.join(' · ')}`
    : 'Não informado'
}

export interface JobHistoryItem {
  id: string
  printerKey: string
  outcome: 'completed' | 'cancelled' | 'failed'
  filename?: string
  printDurationSeconds?: number
  totalDurationSeconds?: number
  filamentUsage?: RecordedFilamentUsage[]
  /** Library version that was printed; absent for unlinked jobs. */
  librarySha256?: string
  plate?: number
  endedAt: number
}
export const jobOutcomeLabel = {
  completed: 'Concluído',
  cancelled: 'Cancelado',
  failed: 'Falhou',
} as const

/** pt-BR text for the library link of a job; null when it was not started from the library. */
export function jobLibraryLabel(job: {
  librarySha256?: string | undefined
  plate?: number | undefined
}): string | null {
  if (!job.librarySha256) return null
  const version = `Biblioteca · versão ${job.librarySha256.slice(0, 12)}`
  return job.plate === undefined ? version : `${version} · placa ${job.plate}`
}
/** Rows arrive as JSON: only an own outcome name has a label. */
function outcomeText(outcome: JobHistoryItem['outcome']) {
  return typeof outcome === 'string' && Object.hasOwn(jobOutcomeLabel, outcome)
    ? jobOutcomeLabel[outcome]
    : 'Não informado'
}
/** Anything but a non-negative number is unknown; null or -1 is not a date. */
function endedText(endedAt: number) {
  return typeof endedAt === 'number' && endedAt >= 0
    ? formatDateTime(endedAt)
    : undefined
}
/** Display row for one finished job; duration prefers print time, then total time. */
export function jobHistoryRow(job: JobHistoryItem) {
  return {
    id: job.id,
    printerKey: job.printerKey,
    outcome: outcomeText(job.outcome),
    filename: job.filename ?? 'Arquivo desconhecido',
    endedAt: endedText(job.endedAt) ?? 'Não informada',
    duration:
      formatJobTime(job.printDurationSeconds ?? job.totalDurationSeconds) ??
      'Não informada',
    filament: recordedFilamentText(job.filamentUsage),
    library: jobLibraryLabel(job) ?? 'Fora da biblioteca',
  }
}
/** Page status text: loading wins over error, empty only when neither applies. */
export function jobHistoryStatus(state: {
  pending: boolean
  error: string
  count: number
}): string {
  if (state.pending) return 'Consultando histórico…'
  if (state.error) return ''
  return state.count ? '' : 'Nenhum trabalho finalizado registrado.'
}
