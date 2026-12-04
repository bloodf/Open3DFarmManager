import { describe, expect, it } from 'vitest'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'
import { validateSpoolmanTargetInput } from '../../../apps/farm/app/utils/spoolman-onboarding.ts'

const props = {
  origin: '',
  serviceId: '',
  token: '',
  username: '',
  password: '',
  busy: false,
  connectorCount: 1,
}

describe('Spoolman form parity', () => {
  it('labels the field, describes its guidance, and disables the pending action', async () => {
    const html = await renderFarmComponent('../spoolman/SpoolmanForm.vue', {
      ...props,
      busy: true,
    })
    expect(html).toContain('for="spoolman-origin"')
    expect(html).toContain('aria-describedby="spoolman-origin-help"')
    expect(html).toContain('Testando e salvando…')
    expect(html).toContain('disabled')
  })

  it('disables the action and explains when no connector is available', async () => {
    const html = await renderFarmComponent('../spoolman/SpoolmanForm.vue', {
      ...props,
      connectorCount: 0,
    })
    expect(html).toContain('disabled')
    expect(html).toContain(
      'Nenhum Connector aprovado nesta farm para receber a configuração.',
    )
  })

  it('preserves UUID and origin validation without exposing credentials in errors', () => {
    expect(
      validateSpoolmanTargetInput({
        origin: 'http://spoolman.local:7912',
        serviceId: 'invalid',
      }),
    ).toEqual({
      ok: false,
      error: 'Informe um UUID válido para o serviço Spoolman.',
    })
    for (const origin of [
      'http://user:secret@spoolman.local',
      'http://spoolman.local/path',
      'http://spoolman.local?token=secret',
    ]) {
      const result = validateSpoolmanTargetInput({ origin })
      expect(result.ok).toBe(false)
      expect(JSON.stringify(result)).not.toContain('secret')
    }
    const result = validateSpoolmanTargetInput({
      origin: ' http://spoolman.local:7912 ',
      serviceId: ' 00000000-0000-4000-8000-000000000001 ',
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.target.origin).toBe('http://spoolman.local:7912')
      expect(result.target.service_id).toBe(
        '00000000-0000-4000-8000-000000000001',
      )
    }
  })
})
