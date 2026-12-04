import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-saturn-4-ultra-16k'

describe('Elegoo Saturn 4 Ultra 16K catalog entry', () => {
  it('records manufacturer specifications and conservative protocol evidence', () => {
    expect(catalogEntry).toEqual({
      brand: 'Elegoo',
      model: 'Saturn 4 Ultra 16K',
      kind: 'resin',
      specifications: '211.68 × 118.37 × 220 mm; 14 × 19 μm XY; 16K mono LCD',
      temperatures: null,
      network: 'Wi-Fi; USB unverified',
      protocol: 'SDCP v3 candidate (E1); model/firmware binding unverified',
      grade: 'documented',
      protocolGrade: 'unverified',
      sources: [
        'https://www.elegoo.com/blogs/news/elegoo-unveils-saturn-4-ultra-16k-a-major-leap-in-accuracy-and-user-experience',
        'https://wiki.elegoo.com/en/saturn/saturn-4-ultra-16k-camera-ribbon-cables-replacement',
        'https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0/blob/main/SDCP%28Smart%20Device%20Control%20Protocol%29_V3.0.0_EN.md',
      ],
      capabilities: [],
    })
  })
})
