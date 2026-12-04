import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-saturn-4-ultra'

describe('Elegoo Saturn 4 Ultra catalog entry', () => {
  it('identifies the 12K resin model with manufacturer specifications', () => {
    expect(catalogEntry).toMatchObject({
      brand: 'Elegoo',
      model: 'Saturn 4 Ultra',
      kind: 'resin',
      specifications:
        '218.88 × 122.88 × 220 mm; 19 × 24 μm XY; LCD monocromático 12K; COB + Fresnel, 405 nm',
      network: 'Wi-Fi; USB',
      temperatures: null,
    })
  })

  it('retains exact official sources for the model and candidate protocol', () => {
    expect(catalogEntry.sources).toEqual([
      'https://us.elegoo.com/products/saturn-4-ultra-12k-10inch-monochrome-lcd-resin-3d-printer',
      'https://www.elegoo.com/pages/elegoo-saturn-4-ultra',
      'https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0/blob/main/SDCP%28Smart%20Device%20Control%20Protocol%29_V3.0.0_EN.md',
    ])
  })

  it('does not infer Connector capabilities or hardware qualification from Wi-Fi', () => {
    expect(catalogEntry.grade).toBe('documented')
    expect(catalogEntry.protocolGrade).toBe('unverified')
    expect(catalogEntry.protocol).toBe(
      'Candidato a SDCP v3; vínculo com modelo e versão do firmware não verificado',
    )
    expect(catalogEntry.capabilities).toEqual([])
  })
})
