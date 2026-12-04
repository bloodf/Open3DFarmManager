// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'
import {
  durationText,
  mergeHistory,
} from '../../../apps/farm/app/components/printer-detail/history-view.ts'
import { historyFeedback } from '../../../apps/farm/app/utils/orca-history-feedback/history-feedback.ts'

describe('history feedback', () => {
  it('keeps zero distinct from missing and invalid durations', () => {
    expect([
      durationText(0),
      durationText(undefined),
      durationText(-1),
      durationText(NaN),
    ]).toEqual(['0 s', 'Não informada', 'Não informada', 'Não informada'])
  })

  it('shows unknown printer outcomes without calling them failures', () => {
    const jobs = [
      'completed',
      'cancelled',
      'error',
      'in_progress',
      'future_status',
    ].map((state, index) => ({
      id: String(index),
      file: `${index}.gcode`,
      state,
      startedAtMs: 0,
      durationSeconds: 0,
    }))
    expect(
      historyFeedback(mergeHistory(jobs, []), jobs).map((row) => row.outcome),
    ).toEqual([
      'Concluído',
      'Cancelado',
      'Falhou',
      'Em andamento',
      'Resultado desconhecido',
    ])
  })

  it('shows an accessible empty state only after loading', async () => {
    const props = { advertised: true, jobs: [], openfarmJobs: [], totals: null }
    const empty = await renderFarmComponent(
      '../printer-detail/HistoryPanel.vue',
      props,
    )
    expect(empty).toContain('Nenhum trabalho finalizado registrado.')
    expect(empty).toContain('role="status"')
    const pending = await renderFarmComponent(
      '../printer-detail/HistoryPanel.vue',
      { ...props, pending: true },
    )
    expect(pending).toContain('Consultando histórico')
    expect(pending).not.toContain('Nenhum trabalho finalizado registrado.')
  })

  it('retains the actual OpenFarm duration and outcome when they are known', () => {
    const rows = mergeHistory(
      [],
      [
        {
          id: '1',
          printerKey: 'p',
          outcome: 'completed',
          endedAt: 0,
          printDurationSeconds: 0,
        },
      ],
    )
    expect(historyFeedback(rows, [])[0]).toMatchObject({
      duration: '0 s',
      outcome: 'Concluído',
    })
  })
})
