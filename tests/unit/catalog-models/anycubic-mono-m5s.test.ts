import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/anycubic-mono-m5s'

describe('Anycubic Photon Mono M5s catalog entry', () => {
  it('records the manufacturer specifications without claiming a supported protocol', () => {
    expect(catalogEntry).toEqual({
      brand: 'Anycubic',
      model: 'Photon Mono M5s',
      kind: 'resin',
      specifications:
        '218 × 123 × 200 mm; LCD monocromático 12K (11.520 × 5.120 pixels); matriz de LEDs UV',
      temperatures: null,
      network: 'Wi-Fi; USB',
      protocol:
        'Não verificado; protocolo e portas de rede local não documentados nas fontes',
      grade: 'documented',
      protocolGrade: 'unverified',
      sources: [
        'https://store.anycubic.com/blogs/news/anycubic-photon-mono-m5s-release',
      ],
      capabilities: [],
    })
  })
})
