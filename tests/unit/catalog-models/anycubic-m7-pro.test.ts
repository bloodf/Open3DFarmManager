import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/anycubic-m7-pro'

describe('Anycubic Photon Mono M7 Pro catalog entry', () => {
  it('records manufacturer specifications without claiming a verified protocol or driver', () => {
    expect(catalogEntry).toEqual({
      brand: 'Anycubic',
      model: 'Photon Mono M7 Pro',
      kind: 'resin',
      specifications: '223 × 126 × 230 mm; 16,8 × 24,8 μm XY; COB + Fresnel',
      temperatures: null,
      network: 'Wi-Fi, USB, LAN',
      protocol:
        'Transferência de arquivos por LAN informada pelo fabricante; protocolo e portas não verificados',
      grade: 'documented',
      protocolGrade: 'unverified',
      sources: [
        'https://store.anycubic.com/products/photon-mono-m7-pro?variant=44955890319522',
      ],
      capabilities: [],
    })
  })
})
