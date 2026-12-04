import { formatDateTime } from './ui-format.ts'
import type { PrinterState } from '../../../../packages/farm-protocol/src/state.ts'
import { formatJobTime } from './farm-job-view.ts'

const outcomeLabels = {
  completed: 'Concluído',
  cancelled: 'Cancelado',
  failed: 'Falhou',
} as const

export function farmJobOutcome(state: PrinterState) {
  const job = state.lastJob
  if (!job || state.state === 'printing' || state.state === 'paused')
    return undefined
  return {
    label: Object.hasOwn(outcomeLabels, job.outcome)
      ? outcomeLabels[job.outcome]
      : 'Resultado não confirmado',
    filename: job.filename || undefined,
    endedAt:
      Number.isFinite(job.endedAt) &&
      Math.abs(job.endedAt) <= 8_640_000_000_000_000
        ? formatDateTime(job.endedAt)
        : 'Horário não confirmado',
    duration: formatJobTime(job.printDuration ?? job.totalDuration),
  }
}
