import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/phrozen-revo-16k-max'

describe('Phrozen Sonic Mighty Revo 16K MAX catalog evidence', () => {
  it('identifies the MAX model with its manufacturer specifications', () => {
    expect({
      brand: catalogEntry.brand,
      model: catalogEntry.model,
      kind: catalogEntry.kind,
      specifications: catalogEntry.specifications,
      temperatures: catalogEntry.temperatures,
      network: catalogEntry.network,
    }).toEqual({
      brand: 'Phrozen',
      model: 'Sonic Mighty Revo 16K MAX',
      kind: 'resin',
      specifications:
        '302.4 × 161.98 × 300 mm; 20 × 26 μm XY; 405 nm ParaLED Matrix 3.0',
      temperatures: null,
      network: 'Wi-Fi, Ethernet e USB',
    })
  })

  it('cites the exact official model page for documented hardware', () => {
    expect(catalogEntry.sources).toEqual([
      'https://us.phrozen3d.com/products/sonic-revomax-lcd-3d-printer',
    ])
    expect(catalogEntry.grade).toBe('documented')
  })

  it('does not infer protocol or Connector capabilities from connectivity', () => {
    expect(catalogEntry.protocolGrade).toBe('unverified')
    expect(catalogEntry.protocol).toBe(
      'Não verificado; protocolo local e portas não confirmados para este modelo. Sem adaptador qualificado.',
    )
    expect(catalogEntry.capabilities).toEqual([])
  })
})
