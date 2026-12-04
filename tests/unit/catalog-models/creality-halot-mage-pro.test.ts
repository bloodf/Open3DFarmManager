import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/creality-halot-mage-pro'

describe('Creality HALOT-MAGE PRO catalog entry', () => {
  it('records manufacturer specifications without assuming a local protocol or capabilities', () => {
    expect(catalogEntry).toEqual({
      brand: 'Creality',
      model: 'HALOT-MAGE PRO',
      kind: 'resin',
      specifications:
        '228 × 128 × 230 mm; 29.7 μm XY; Integral Light Source 3.0',
      network: 'Wi-Fi; Ethernet; USB',
      protocol: 'Não verificado; protocolo local e portas não confirmados',
      grade: 'documented',
      protocolGrade: 'unverified',
      sources: [
        'https://www.creality.com/products/halot-mage-pro-3d-printer',
        'https://store.creality.com/blogs/all/types-of-resin-for-3d-printing',
      ],
      capabilities: [],
      temperatures: null,
    })
  })
})
