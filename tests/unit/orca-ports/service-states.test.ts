import { describe, expect, it } from 'vitest'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'
import { serviceFact } from '../../../apps/farm/app/utils/orca-service-states/facts.ts'

describe('service state and fact presentation', () => {
  it('preserves zero and replaces missing facts, as OuiKeyValue does', () => {
    expect([
      serviceFact(null),
      serviceFact(undefined),
      serviceFact(''),
      serviceFact(0),
      serviceFact('v1'),
    ]).toEqual(['Sem dados', 'Sem dados', 'Sem dados', 0, 'v1'])
  })

  it('shows unknown states without treating inherited keys as states', async () => {
    for (const state of ['future-state', 'toString', '__proto__']) {
      const html = await renderFarmComponent(
        '../printer-detail/SystemServicesPanel.vue',
        {
          firmware: { state, message: '' },
          canCommand: false,
          updates: [{ name: 'klipper', installed: '', available: 'v2' }],
        },
      )
      expect(html).toContain('Desconhecido')
      expect(html).toContain('Sem dados')
      expect(html).toContain('v2')
      expect(html).toContain('<fieldset disabled>')
    }
  })

  it('distinguishes a known error from missing firmware data', async () => {
    const error = await renderFarmComponent(
      '../printer-detail/SystemServicesPanel.vue',
      {
        firmware: { state: 'error', message: '<erro>' },
        canCommand: false,
      },
    )
    const missing = await renderFarmComponent(
      '../printer-detail/SystemServicesPanel.vue',
      { canCommand: false },
    )
    expect(error).toContain('Erro')
    expect(error).toContain('&lt;erro&gt;')
    expect(missing).toContain('Sem dados')
  })
})
