import { describe, expect, it } from 'vitest'
import { extendedControlStatusText } from '../../../apps/farm/app/utils/farm-control.ts'
import { macroArgs } from '../../../apps/farm/app/utils/farm-macros.ts'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'
import type { PrinterState } from '../../../packages/farm-protocol/src/state.ts'

describe('macro action presentation', () => {
  const state: PrinterState = {
    printerKey: 'synthetic-printer',
    state: 'idle',
    progress: 0,
    observedAt: 1,
    controls: ['run_macro'],
    macros: ['PARK'],
  }

  it('only admits an advertised macro through the existing page helper', () => {
    expect(macroArgs(state, 'PARK')).toEqual({ name: 'PARK' })
    expect(macroArgs(state, 'OTHER')).toBeUndefined()
    expect(macroArgs({ ...state, controls: [] }, 'PARK')).toBeUndefined()
  })

  it('presents pending, refusal, and uncertain outcomes', () => {
    expect(extendedControlStatusText({ kind: 'sending' }, 0)).toBe(
      'Enviando o comando…',
    )
    expect(
      extendedControlStatusText(
        { kind: 'settled', outcome: 'rejected', code: 'scope' },
        0,
      ),
    ).toBe('Comando recusado. Você não tem permissão para enviar este comando.')
    expect(
      extendedControlStatusText(
        { kind: 'settled', outcome: 'outcome-unknown' },
        0,
      ),
    ).toBe(
      'Resultado desconhecido. Verifique a impressora antes de tentar novamente.',
    )
    expect(extendedControlStatusText({ kind: 'ready', expiresAt: 1 }, -1)).toBe(
      'Autorização pronta. Confirme em até 0 s.',
    )
  })

  it('renders public controls and explains when live commands are unavailable', async () => {
    const html = await renderFarmComponent(
      '../printer-detail/MacrosPanel.vue',
      {
        advertised: true,
        canCommand: false,
        disabledReason: 'Sem conexão direta.',
        macros: [
          { name: 'PARK', params: [] },
          { name: '_PRIVATE', params: [] },
        ],
      },
    )
    expect(html).toContain('Executar PARK')
    expect(html).toContain('Sem conexão direta.')
    expect(html).toContain('disabled')
    expect(html).not.toContain('_PRIVATE')
  })
})
