import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-saturn-2'

describe('Elegoo Saturn 2 catalog entry', () => {
  it('records manufacturer specifications without claiming Connector capabilities', () => {
    expect(catalogEntry).toEqual({
      brand: 'Elegoo',
      model: 'Saturn 2',
      kind: 'resin',
      specifications:
        '218.88 × 123.12 × 250 mm; 28.5 μm XY; COB + Fresnel, 405 nm',
      network: 'USB drive',
      protocol: 'USB drive workflow',
      grade: 'documented',
      protocolGrade: 'spec-derived',
      sources: [
        'https://www.elegoo.com/en-gb/products/elegoo-saturn-2-8k-10-inches-mono-lcd-3d-printer?variant=40536610013232',
        'https://us.elegoo.com/blogs/3d-printing/elegoo-saturn-2-8k-lcd-3d-printer-support-files',
      ],
      capabilities: [],
      temperatures: null,
    })
  })
})
