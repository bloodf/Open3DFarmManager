import { describe, expect, it } from 'vitest'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'

describe('settings toggle accessibility', () => {
  it('associates the visible label and optional help with the checkbox', async () => {
    const html = await renderFarmComponent('../settings/SettingsToggle.vue', {
      modelValue: true,
      label: 'Ativar Entrar com Google',
      hint: 'Disponível para usuários autorizados.',
    })
    expect(html).toMatch(
      /<label class="toggle-label"><input type="checkbox" checked/,
    )
    expect(html).toContain('<span>Ativar Entrar com Google</span></label>')
    expect(html).toMatch(
      /aria-describedby="([^"]+)"[^>]*>.*<p id="\1" class="hint">Disponível para usuários autorizados\.<\/p>/,
    )
  })

  it('renders a disabled unchecked checkbox without a dangling help reference', async () => {
    const html = await renderFarmComponent('../settings/SettingsToggle.vue', {
      modelValue: false,
      label: 'Ativar Entrar com Google',
      disabled: true,
    })
    expect(html).toContain('<input type="checkbox" disabled>')
    expect(html).toContain('<span>Ativar Entrar com Google</span>')
    expect(html).not.toContain('aria-describedby')
    expect(html).not.toContain('class="hint"')
  })
})
