import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-saturn-3-ultra'

describe('Elegoo Saturn 3 Ultra catalog entry', () => {
  it('records the model and manufacturer specifications', () => {
    expect(catalogEntry).toEqual({
      brand: 'Elegoo',
      model: 'Saturn 3 Ultra',
      kind: 'resin',
      specifications:
        '218.88 × 122.88 × 260 mm; 19 × 24 μm XY; COB + refractive light source, 405 nm',
      network: 'Wi-Fi reported by official product listing; USB',
      protocol: 'unverified; ports unverified',
      grade: 'documented',
      protocolGrade: 'unverified',
      sources: [
        'https://us.elegoo.com/products/elegoo-saturn-3-ultra-resin-3d-printer-12k',
      ],
      capabilities: [],
      temperatures: null,
    })
  })
})
