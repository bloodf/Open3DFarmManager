import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-saturn-4-ultra-16k'

describe('Elegoo Saturn 4 Ultra 16K catalog evidence', () => {
  it('identifies the 16K resin model with manufacturer specifications', () => {
    expect(catalogEntry.brand).toBe('Elegoo')
    expect(catalogEntry.model).toBe('Saturn 4 Ultra 16K')
    expect(catalogEntry.kind).toBe('resin')
    expect(catalogEntry.specifications).toBe(
      '211.68 × 118.37 × 220 mm; resolução XY de 14 × 19 μm; LCD monocromático 16K; fonte COB com lente colimadora Fresnel',
    )
    expect(catalogEntry.temperatures).toBeNull()
    expect(catalogEntry.grade).toBe('documented')
  })

  it('cites official evidence for the exact model', () => {
    expect(catalogEntry.sources).toEqual([
      'https://www.elegoo.com/blogs/news/elegoo-unveils-saturn-4-ultra-16k-a-major-leap-in-accuracy-and-user-experience',
      'https://www.elegoo.com/products/saturn-4-ultra-16k-10inch-monochrome-lcd-resin-3d-printer',
    ])
  })

  it('does not turn connectivity into verified Connector capabilities', () => {
    expect(catalogEntry.network).toBe(
      'Wi-Fi; USB não verificado nas fontes consultadas',
    )
    expect(catalogEntry.protocol).toBe(
      'SDCP v3 candidato; vínculo com este modelo e firmware não verificado. Wi-Fi não comprova compatibilidade com o Connector.',
    )
    expect(catalogEntry.protocolGrade).toBe('unverified')
    expect(catalogEntry.capabilities).toEqual([])
  })
})
