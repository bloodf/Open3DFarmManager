import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-mars-5-ultra'

describe('Elegoo Mars 5 Ultra catalog evidence', () => {
  it('records the Ultra specifications documented in the official series comparison', () => {
    expect(catalogEntry).toMatchObject({
      brand: 'Elegoo',
      model: 'Mars 5 Ultra',
      kind: 'resin',
      specifications: '153.36 × 77.76 × 165 mm; 18 μm XY; COB, 405 nm',
      temperatures: null,
      network: 'Wi-Fi; USB',
      grade: 'documented',
    })
    expect(catalogEntry.sources).toEqual([
      'https://eu.elegoo.com/pages/elegoo-mars-5-series',
    ])
  })

  it('keeps the protocol candidate unverified and exposes no qualified capabilities', () => {
    expect(catalogEntry.protocol).toBe(
      'SDCP v3 candidato; vínculo com o modelo e firmware não verificado; portas não verificadas',
    )
    expect(catalogEntry.protocolGrade).toBe('unverified')
    expect(catalogEntry.capabilities).toEqual([])
  })
})
