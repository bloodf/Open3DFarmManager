// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'
import { extendedControlStatusText } from '../../../apps/farm/app/utils/farm-control.ts'

describe('detail live feedback through the dashboard', () => {
  it('passes synthetic readings and escaped console feedback to the panels', async () => {
    const html = await renderFarmComponent(
      '../printer-detail/PrinterDetailDashboard.vue',
      {
        name: 'Sintética',
        stateLabel: 'Pronta',
        stateTone: 'idle',
        connectorLabel: 'Ao vivo',
        live: true,
        heaters: [],
        history: {},
        canCommand: true,
        canEmergencyStop: false,
        capabilities: ['console'],
        outputs: {
          advertised: { fan: true, led: false, pin: true },
          canCommand: true,
          fans: ['ventoinha'],
          pins: ['saida'],
          readings: {
            fan: { ventoinha: { current: 42 } },
            pin: { saida: { current: 50 } },
          },
        },
        gcodeConsole: {
          advertised: true,
          canCommand: true,
          printerKey: 'synthetic',
          status: 'Recusado <script>',
          responses: [{ seq: 1, lines: ['<img src=x>'] }],
        },
      },
    )
    expect(html).toContain('value="ventoinha"')
    expect(html).toContain('value="saida"')
    expect(html).toContain('Medido: — %')
    expect(html).toContain('Solicitado: — %')
    expect(html).toContain('Recusado &lt;script&gt;')
    expect(html).toContain('&lt;img src=x&gt;')
    expect(html).not.toContain('<script>')
  })
  it('keeps the session outcomes distinct', () => {
    expect(extendedControlStatusText({ kind: 'sending' }, 0)).toBe(
      'Enviando o comando…',
    )
    expect(
      extendedControlStatusText({ kind: 'settled', outcome: 'applied' }, 0),
    ).toBe('Comando confirmado pelo Connector.')
    expect(
      extendedControlStatusText({ kind: 'settled', outcome: 'rejected' }, 0),
    ).toBe('Comando recusado.')
    expect(
      extendedControlStatusText({ kind: 'settled', outcome: 'not-sent' }, 0),
    ).toBe('Comando não enviado.')
    expect(
      extendedControlStatusText(
        { kind: 'settled', outcome: 'outcome-unknown' },
        0,
      ),
    ).toBe(
      'Resultado desconhecido. Verifique a impressora antes de tentar novamente.',
    )
  })
})
