// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import { describe, expect, it } from 'vitest'
import { isUnknownReading } from '../../../apps/farm/app/utils/orca-heater-readout/readout.ts'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'

describe('heater readout source parity', () => {
  it('distinguishes zero from missing and non-finite readings', () => {
    expect(
      [null, undefined, NaN, Infinity, -Infinity, 0, 220].map(isUnknownReading),
    ).toEqual([true, true, true, true, true, false, false])
  })

  it('keeps measured and target values distinct in read-only mode', async () => {
    const html = await renderFarmComponent(
      '../printer-detail/HeaterPanel.vue',
      {
        heaters: [{ name: 'extruder', temperature: 0, target: undefined }],
        history: {},
        canCommand: false,
      },
    )
    expect(html).toContain('<dd>0 °C</dd>')
    expect(html).toContain('Temperatura alvo indisponível')
    expect(html).toContain('Somente leitura: sem conexão direta.')
  })
})
