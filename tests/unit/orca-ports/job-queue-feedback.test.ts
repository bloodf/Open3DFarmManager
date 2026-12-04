// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'

const component = '../printer-detail/JobQueuePanel.vue'
const base = { advertised: true, canCommand: true, state: 'ready' }

describe('queue feedback', () => {
  it('shows each job identity and preserves queue order and actions', async () => {
    const html = await renderFarmComponent(component, {
      ...base,
      jobs: [
        { id: 'job-2', file: 'pecas/long_name-0.2.gcode' },
        { id: 'job-1', file: 'pecas/long_name-0.2.gcode' },
      ],
    })
    expect(html).toContain('title="pecas/long_name-0.2.gcode"')
    expect(html).toContain('ID: job-2')
    expect(html).toContain('ID: job-1')
    expect(html.indexOf('ID: job-2')).toBeLessThan(html.indexOf('ID: job-1'))
    expect(html).toContain('Estado da fila: Pronta.')
    expect(html).toContain('aria-label="Priorizar pecas/long_name-0.2.gcode"')
  })

  it('distinguishes an empty queue from missing data and disables commands offline', async () => {
    const empty = await renderFarmComponent(component, { ...base, jobs: [] })
    expect(empty).toContain('A fila está vazia.')
    expect(empty).toContain('Adicione arquivos para preparar a fila.')
    const missing = await renderFarmComponent(component, {
      ...base,
      jobs: undefined,
      state: undefined,
      canCommand: false,
    })
    expect(missing).toContain('Sem dados da fila neste momento.')
    expect(missing).not.toContain('A fila está vazia.')
    expect(missing).toContain('disabled')
  })
})
