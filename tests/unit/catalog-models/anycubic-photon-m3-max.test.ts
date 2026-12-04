import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/anycubic-photon-m3-max'

describe('Anycubic Photon M3 Max catalog record', () => {
  it('records manufacturer evidence without claiming network capabilities', () => {
    expect(catalogEntry).toEqual({
      brand: 'Anycubic',
      model: 'Photon M3 Max',
      kind: 'resin',
      specifications: '298 × 164 × 300 mm; 7K LCD (6,480 × 3,600)',
      temperatures: null,
      network: 'USB 2.0; conexão de rede não verificada',
      protocol: 'Entrada por USB; protocolo de rede não verificado',
      grade: 'documented',
      protocolGrade: 'unverified',
      sources: [
        'https://wiki.anycubic.com/en/resin-3d-printer/photon-m3-max',
        'https://store.anycubic.com/blogs/3d-printing-guides/get-to-know-anycubic-photon-m3-max',
      ],
      capabilities: [],
    })
  })
})
