import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/phrozen-revo-16k'

describe('Phrozen Sonic Mighty Revo 16K catalog entry', () => {
  it('records the exact model specifications and official source', () => {
    expect(catalogEntry).toEqual({
      brand: 'Phrozen',
      model: 'Sonic Mighty Revo 16K',
      kind: 'resin',
      specifications:
        '211.68 × 118.37 × 235 mm; 14 × 19 μm XY (16K); 405 nm COB + lente Fresnel',
      temperatures: null,
      network: 'USB, Wi-Fi, Ethernet',
      protocol:
        'Não verificado; protocolo e portas da impressora sem documentação oficial identificada',
      grade: 'documented',
      protocolGrade: 'unverified',
      sources: ['https://info.phrozen3d.com/en-hk/pages/mighty-revo-16k'],
      capabilities: [],
    })
  })

  it('does not qualify a protocol or Connector capability from network connectivity', () => {
    expect(catalogEntry.grade).toBe('documented')
    expect(catalogEntry.protocolGrade).toBe('unverified')
    expect(catalogEntry.capabilities).toEqual([])
    expect(catalogEntry.temperatures).toBeNull()
  })
})
