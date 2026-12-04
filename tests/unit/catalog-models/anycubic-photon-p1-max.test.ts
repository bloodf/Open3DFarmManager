import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/anycubic-photon-p1-max'

describe('Anycubic Photon P1 Max catalog entry', () => {
  it('records manufacturer evidence without qualifying Connector capabilities', () => {
    expect(catalogEntry).toEqual({
      brand: 'Anycubic',
      model: 'Photon P1 Max',
      kind: 'resin',
      specifications:
        '285.5 × 214 × 300 mm; 24.8 × 24.8 μm XY; LCD 12K de 14 polegadas, LighTurbo 4.0',
      temperatures: null,
      network: 'Wi-Fi',
      protocol:
        'Modo LAN do Photon Workshop; protocolo e portas não verificados',
      grade: 'documented',
      protocolGrade: 'unverified',
      sources: [
        'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-p1-max',
        'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-p1-max/printer-binding-guide',
        'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-p1-max/printer-lan-connection-guide',
      ],
      capabilities: [],
    })
  })
})
