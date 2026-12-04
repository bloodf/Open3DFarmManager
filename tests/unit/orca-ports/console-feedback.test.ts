// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'
import { extendedControlStatusText } from '../../../apps/farm/app/utils/farm-control.ts'

describe('console feedback parity', () => {
  it('keeps pending, refusal and uncertain outcomes distinct from success', () => {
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

  it('announces pending availability and escapes response and refusal text', async () => {
    const html = await renderFarmComponent(
      '../printer-detail/ConsolePanel.vue',
      {
        advertised: true,
        canCommand: false,
        printerKey: 'synthetic',
        disabledReason:
          'Um comando já está em andamento. <script>alert(1)</script>',
        responses: [{ seq: 1, lines: ['<img src=x onerror=alert(1)>'] }],
      },
    )
    expect(html).toContain('role="status" aria-live="polite"')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/)
  })
})
