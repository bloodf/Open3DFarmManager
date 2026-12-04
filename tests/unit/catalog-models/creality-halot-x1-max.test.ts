import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/creality-halot-x1-max'

describe('Creality HALOT-X1 Max catalog record', () => {
  it('records manufacturer specifications without claiming printer control', () => {
    expect(catalogEntry).toEqual({
      brand: 'Creality',
      model: 'HALOT-X1 Max',
      kind: 'resin',
      specifications:
        '302.4 × 161.98 × 350 mm; 20 × 26 μm XY; 16K, 2nd-gen honeycomb matrix light',
      temperatures: null,
      network: 'Wi-Fi 2.4/5 GHz; USB',
      protocol: 'Protocolo local e portas da impressora não verificados',
      grade: 'documented',
      protocolGrade: 'unverified',
      sources: ['https://www.creality.com/products/halot-x1-max'],
      capabilities: [],
    })
  })
})
