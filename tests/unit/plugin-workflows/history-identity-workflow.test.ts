// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'
import { mergeHistory } from '../../../apps/farm/app/components/printer-detail/history-view.ts'

describe('printer history identity', () => {
  it('keeps same-name jobs separate and distinguishes missing and unknown outcomes', () => {
    const jobs = ['', 'future'].map((state, index) => ({
      id: String(index),
      file: 'part.gcode',
      state,
      startedAtMs: 1000,
      durationSeconds: 1,
    }))
    const rows = mergeHistory(jobs, [
      {
        id: 'job',
        printerKey: 'p',
        outcome: 'completed',
        filename: 'part.gcode',
        endedAt: 2000,
      },
    ])
    expect(rows).toHaveLength(3)
    expect(rows.map((row) => row.outcome)).toEqual([
      'Não informado',
      'Resultado desconhecido',
      'Concluído',
    ])
    expect(rows.map((row) => row.source)).toEqual([
      'moonraker',
      'moonraker',
      'openfarm',
    ])
  })

  it('renders missing and unknown results without merging same-name jobs', async () => {
    const html = await renderFarmComponent(
      '../printer-detail/HistoryPanel.vue',
      {
        advertised: true,
        printerKey: 'p',
        totals: null,
        jobs: ['', 'future'].map((state, index) => ({
          id: String(index),
          file: 'part.gcode',
          state,
          startedAtMs: 1000,
          durationSeconds: 1,
        })),
        openfarmJobs: [
          {
            id: 'job',
            printerKey: 'p',
            outcome: 'completed',
            filename: 'part.gcode',
            endedAt: 2000,
          },
        ],
      },
    )
    expect(html.match(/part\.gcode/g)).toHaveLength(3)
    expect(html).toContain('Não informado')
    expect(html).toContain('Resultado desconhecido')
    expect(html).toContain('Concluído')
  })

  it('renders only OpenFarm jobs for the selected printer', async () => {
    const html = await renderFarmComponent(
      '../printer-detail/HistoryPanel.vue',
      {
        advertised: true,
        printerKey: 'p2',
        jobs: [],
        totals: null,
        openfarmJobs: [
          {
            id: '1',
            printerKey: 'p1',
            outcome: 'completed',
            filename: 'old.gcode',
            endedAt: 1,
          },
          {
            id: '2',
            printerKey: 'p2',
            outcome: 'failed',
            filename: 'current.gcode',
            endedAt: 2,
          },
        ],
      },
    )
    expect(html).toContain('current.gcode')
    expect(html).not.toContain('old.gcode')
    const switched = await renderFarmComponent(
      '../printer-detail/HistoryPanel.vue',
      {
        advertised: true,
        printerKey: 'p1',
        jobs: [],
        totals: null,
        openfarmJobs: [
          {
            id: '1',
            printerKey: 'p1',
            outcome: 'completed',
            filename: 'old.gcode',
            endedAt: 1,
          },
          {
            id: '2',
            printerKey: 'p2',
            outcome: 'failed',
            filename: 'current.gcode',
            endedAt: 2,
          },
        ],
      },
    )
    expect(switched).toContain('old.gcode')
    expect(switched).not.toContain('current.gcode')
  })
})
