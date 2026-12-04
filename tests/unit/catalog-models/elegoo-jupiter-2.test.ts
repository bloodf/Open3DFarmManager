import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-jupiter-2'

describe('Elegoo Jupiter 2 catalog evidence', () => {
  it('identifies the exact resin model with manufacturer specifications', () => {
    expect({
      brand: catalogEntry.brand,
      model: catalogEntry.model,
      kind: catalogEntry.kind,
      specifications: catalogEntry.specifications,
      temperatures: catalogEntry.temperatures,
      network: catalogEntry.network,
    }).toEqual({
      brand: 'Elegoo',
      model: 'Jupiter 2',
      kind: 'resin',
      specifications:
        '302 × 162 × 300 mm; 20 × 26 μm XY; LCD monocromático 16K; COB + lente colimadora Fresnel',
      temperatures: null,
      network: 'Wi-Fi e USB',
    })
  })

  it('cites the exact official model page for documented hardware', () => {
    expect(catalogEntry.sources).toEqual([
      'https://www.elegoo.com/products/elegoo-jupiter-2',
    ])
    expect(catalogEntry.grade).toBe('documented')
  })

  it('does not infer local protocol or Connector capabilities from Wi-Fi', () => {
    expect(catalogEntry.protocolGrade).toBe('unverified')
    expect(catalogEntry.protocol).toBe(
      'Não verificado; protocolo local, portas e versão SDCP não confirmados para este modelo. Sem adaptador qualificado.',
    )
    expect(catalogEntry.capabilities).toEqual([])
  })
})
