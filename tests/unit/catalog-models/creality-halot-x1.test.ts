import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/creality-halot-x1'

describe('Creality HALOT-X1 catalog record', () => {
  it('records the manufacturer specifications without claiming a qualified protocol', () => {
    expect(catalogEntry).toEqual({
      brand: 'Creality',
      model: 'HALOT-X1',
      kind: 'resin',
      specifications:
        '211.68 × 118.37 × 200 mm; 14 × 19 μm XY; LCD monocromático 16K',
      temperatures: null,
      network: 'Wi-Fi e USB',
      protocol: 'Protocolo local e portas não verificados',
      grade: 'documented',
      protocolGrade: 'unverified',
      sources: ['https://www.creality.com/products/halot-x1'],
      capabilities: [],
    })
  })
})
