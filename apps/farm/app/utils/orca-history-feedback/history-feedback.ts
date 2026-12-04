// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import type {
  HistoryRow,
  PrinterHistoryJob,
} from '../../components/printer-detail/history-view.ts'

/** Preserve an unknown printer status instead of presenting it as a failure. */
export function historyFeedback(
  rows: readonly HistoryRow[],
  jobs: readonly PrinterHistoryJob[],
): HistoryRow[] {
  const states = new Map(jobs.map((job) => [`moonraker:${job.id}`, job.state]))
  return rows.map((row) => {
    const state = states.get(row.key)
    if (state === undefined) return row
    if (state === 'error' || state === 'failed')
      return { ...row, outcome: 'Falhou' }
    if (
      state === 'completed' ||
      state === 'cancelled' ||
      state === 'in_progress'
    )
      return row
    return { ...row, outcome: 'Resultado desconhecido' }
  })
}
