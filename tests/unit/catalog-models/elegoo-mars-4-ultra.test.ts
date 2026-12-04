import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-mars-4-ultra'

describe('Elegoo Mars 4 Ultra catalog entry', () => {
  it('preserves the exact model and documented resin specifications', () => {
    expect(catalogEntry).toMatchObject({
      brand: 'Elegoo',
      model: 'Mars 4 Ultra',
      kind: 'resin',
      specifications:
        '153.36 × 77.76 × 165 mm; 18 μm XY; COB + lente colimadora Fresnel, 405 nm',
      temperatures: null,
      network: 'Wi-Fi; USB',
    })
  })

  it('retains model-specific official specification and manual sources', () => {
    expect(catalogEntry.sources).toEqual([
      'https://download.elegoo.com/04%20LCD%20Printer/18%20Mars%204%20Ultra/Chinese/M4U%E4%BD%BF%E7%94%A8%E6%8C%87%E5%8D%97.pdf',
      'https://eu.elegoo.com/products/elegoo-mars-4-ultra-msla-resin-3d-printer-with-9k-mono-lcd',
    ])
  })

  it('keeps protocol and Connector capabilities unverified despite Wi-Fi', () => {
    expect(catalogEntry.grade).toBe('documented')
    expect(catalogEntry.protocolGrade).toBe('unverified')
    expect(catalogEntry.protocol).toBe(
      'Não verificado; protocolo e portas da impressora não confirmados',
    )
    expect(catalogEntry.capabilities).toEqual([])
  })
})
