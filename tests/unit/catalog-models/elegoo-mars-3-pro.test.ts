import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-mars-3-pro'

describe('Elegoo Mars 3 Pro catalog record', () => {
  it('records manufacturer specifications and the conservative USB workflow', () => {
    expect(catalogEntry).toEqual({
      brand: 'Elegoo',
      model: 'Mars 3 Pro',
      kind: 'resin',
      specifications: '143.43 × 89.6 × 175 mm; 35 μm XY; COB + Fresnel',
      temperatures: null,
      network: 'Unidade USB',
      protocol: 'Impressão por unidade USB; protocolo de rede não verificado',
      grade: 'documented',
      protocolGrade: 'spec-derived',
      sources: [
        'https://us.elegoo.com/blogs/3d-printer-user-guide/mars-4-max-vs-mars-4-dlp-vs-mars-3-pro',
        'https://wiki.elegoo.com/en/mars/startprinting',
      ],
      capabilities: [],
    })
  })
})
