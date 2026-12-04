// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest'
import {
  factorRequest,
  positionText,
} from '../../../apps/farm/app/components/printer-detail/motion-view.ts'
import { syncMotionFactors } from '../../../apps/farm/app/utils/motion-factors.ts'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'

describe('motion setpoint source parity', () => {
  it('does not present missing or non-finite readings as zero', () => {
    expect(positionText('x', [0])).toBe('X: 0 mm')
    expect(positionText('x', [NaN])).toBe('X: Indisponível')
    expect(positionText('x', [Infinity])).toBe('X: Indisponível')
    expect(positionText('x', undefined)).toBe('X: Indisponível')
  })

  it('keeps edited drafts through status updates and validates the actual limits', () => {
    expect(
      syncMotionFactors({ speed: true, flow: false }, 120, 95, {
        speed: '125',
        flow: '100',
      }),
    ).toEqual({ speed: '125', flow: '95' })
    expect(factorRequest(10, 50)).toEqual({ speedPct: 10, flowPct: 50 })
    expect(factorRequest(300, 150)).toEqual({ speedPct: 300, flowPct: 150 })
    expect(factorRequest('', 100)).toEqual({
      note: 'Informe a velocidade como número inteiro entre 10 e 300 %.',
    })
    expect(factorRequest(100, 150.1)).toEqual({
      note: 'Informe o fluxo como número inteiro entre 50 e 150 %.',
    })
  })

  it('disables the factor fields and actions when availability is absent', async () => {
    const html = await renderFarmComponent(
      '../printer-detail/MotionPanel.vue',
      { availability: {}, factors: true },
    )
    expect(html).toMatch(/id="factor-speed"[^>]*disabled/)
    expect(html).toMatch(/id="factor-flow"[^>]*disabled/)
    expect(html).toMatch(/disabled[^>]*><!--\[-->Aplicar fatores/)
  })
})
