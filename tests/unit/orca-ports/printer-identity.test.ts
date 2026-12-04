import { describe, expect, it } from 'vitest'
import { printerIdentityView } from '../../../apps/farm/app/utils/printer-identity-view'
import { firmwareView } from '../../../apps/farm/app/utils/farm-firmware-view'

describe('printer identity presentation', () => {
  it('keeps observed identity distinct from catalog matching', () => {
    const view = printerIdentityView({ vendor: 'Bambu Lab', model: ' P2S ' })
    expect(view.model).toBe('P2S')
    expect(view.firmware).toBe('não identificado')
    expect(view.compatibility?.label).toBe('Bambu Lab P2S')
    expect(view.compatibility?.href).toBe('/compatibilidade#bambu-p2s')
  })

  it('does not infer a model or firmware from an unknown identity', () => {
    expect(printerIdentityView({ vendor: 'Desconhecido', model: ' ' })).toEqual(
      {
        model: 'não identificado',
        firmware: 'não identificado',
        compatibility: null,
      },
    )
    expect(firmwareView(undefined, null).current).toBe('não identificado')
  })

  it('uses reported firmware before the identity fallback', () => {
    expect(firmwareView({ current: ' 2.0 ' }, '1.0').current).toBe('2.0')
    expect(firmwareView({ current: ' ' }, ' 1.0 ').current).toBe('1.0')
  })
})
