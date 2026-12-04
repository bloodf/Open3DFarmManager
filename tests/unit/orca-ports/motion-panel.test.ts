// SPDX-License-Identifier: MIT
// Synthetic/source-derived fixtures, not hardware captures.
import { describe, expect, it } from 'vitest'
import {
  babystepDelta,
  factorRequest,
  factorText,
  jogRequest,
  positionText,
} from '../../../apps/farm/app/components/printer-detail/motion-view.ts'
import { syncMotionFactors } from '../../../apps/farm/app/utils/motion-factors.ts'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'

const panel = '../printer-detail/MotionPanel.vue'
const available = {
  home: { available: true },
  jog: { available: true },
  motors_off: { available: true },
  z_babystep: { available: true },
  set_factor: { available: true },
}

describe('pinned OuiControlRow and OuiSetpoint motion parity', () => {
  it('keeps missing and non-finite readings distinct from reported zero', () => {
    expect(factorText(undefined)).toBe('Indisponível')
    expect(factorText(NaN)).toBe('Indisponível')
    expect(factorText(Infinity)).toBe('Indisponível')
    expect(factorText(-Infinity)).toBe('Indisponível')
    expect(factorText(0)).toBe('0 %')
    expect(factorText(95)).toBe('95 %')
    expect(positionText('x', [NaN])).toBe('X: Indisponível')
    expect(positionText('x', [0])).toBe('X: 0 mm')
  })

  it('validates the typed draft without silently clamping farm ranges', () => {
    expect(factorRequest('10', '50')).toEqual({ speedPct: 10, flowPct: 50 })
    expect(factorRequest('300', '150')).toEqual({ speedPct: 300, flowPct: 150 })
    expect(factorRequest('150', '95')).toEqual({ speedPct: 150, flowPct: 95 })
    for (const value of [
      '',
      ' ',
      '9',
      '301',
      '100.5',
      'NaN',
      'Infinity',
      NaN,
      Infinity,
    ]) {
      expect(factorRequest(value, 100)).toEqual({
        note: 'Informe a velocidade como número inteiro entre 10 e 300 %.',
      })
    }
    for (const value of ['', '49', '151', '99.5', '-Infinity', -Infinity]) {
      expect(factorRequest(100, value)).toEqual({
        note: 'Informe o fluxo como número inteiro entre 50 e 150 %.',
      })
    }
  })

  it('preserves drafts on status ticks, including partial text and zero', () => {
    expect(
      syncMotionFactors({ speed: true, flow: false }, 125, 95, {
        speed: '62.',
        flow: '',
      }),
    ).toEqual({ speed: '62.', flow: '95' })
    expect(
      syncMotionFactors({ speed: true, flow: true }, 125, 95, {
        speed: '',
        flow: '0',
      }),
    ).toEqual({ speed: '', flow: '0' })
    expect(
      syncMotionFactors({ speed: false, flow: false }, undefined, undefined),
    ).toEqual({ speed: '', flow: '' })
  })

  it('retains supported movement values and rejects arbitrary selections', () => {
    expect(jogRequest(-1, '0.1', '600')).toEqual({
      distanceMm: -0.1,
      feed: 600,
    })
    expect(jogRequest(1, '100', '6000')).toEqual({
      distanceMm: 100,
      feed: 6000,
    })
    expect(babystepDelta(-1, '0.005')).toBe(-0.005)
    expect(jogRequest(1, 'Infinity', '600')).toBeUndefined()
    expect(jogRequest(1, '7', '3000')).toBeUndefined()
    expect(babystepDelta(1, '0.2')).toBeUndefined()
  })

  it('renders labelled control rows with distinct live readings and drafts', async () => {
    const html = await renderFarmComponent(panel, {
      availability: available,
      factors: true,
      speedPct: 125,
      flowPct: 95,
    })
    expect(html).toContain('for="factor-speed"')
    expect(html).toContain('for="factor-flow"')
    expect(html).toContain('125 %</span>')
    expect(html).toContain('95 %</span>')
    expect(html).toContain('value="125"')
    expect(html).toContain('value="95"')
    expect(html).not.toContain('disabled')
  })

  it('disables Set immediately for a blank or invalid initial draft', async () => {
    for (const speedPct of [undefined, NaN, Infinity, 301]) {
      const html = await renderFarmComponent(panel, {
        availability: available,
        factors: true,
        speedPct,
        flowPct: 100,
      })
      expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/)
    }
  })

  it.each([
    'O estado da impressora está desatualizado.',
    'Não há conexão direta ao vivo.',
    'Modo degradado somente leitura.',
  ])(
    'keeps all inputs disabled when callers refuse commands: %s',
    async (reason) => {
      const html = await renderFarmComponent(panel, {
        availability: Object.fromEntries(
          Object.keys(available).map((key) => [
            key,
            { available: false, reason },
          ]),
        ),
        factors: true,
        speedPct: 100,
        flowPct: 100,
      })
      expect(html).toContain(reason)
      expect(html).toMatch(/<fieldset[^>]*disabled/)
      expect(html).toMatch(/<select[^>]*id="jog-feed"[^>]*disabled/)
      expect(html).toMatch(/<input[^>]*id="factor-speed"[^>]*disabled/)
      expect(html).toMatch(/<input[^>]*id="factor-flow"[^>]*disabled/)
      expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/)
      expect(html.match(/<button\b/g)).toHaveLength(11)
      expect(html.match(/<button\b[^>]*disabled/g)).toHaveLength(11)
    },
  )
})
