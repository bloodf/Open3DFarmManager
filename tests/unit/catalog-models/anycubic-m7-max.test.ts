import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/anycubic-m7-max'

describe('Anycubic Photon Mono M7 Max catalog record', () => {
  it('records manufacturer specifications without claiming unverified capabilities', () => {
    expect(catalogEntry).toEqual({
      brand: 'Anycubic',
      model: 'Photon Mono M7 Max',
      kind: 'resin',
      specifications:
        '297,5 × 164 × 300 mm; LCD 7K (6480 × 3600); COB + Fresnel',
      network: 'WLAN 2,4 GHz; unidade USB',
      protocol: 'Protocolo de rede e portas não verificados',
      grade: 'documented',
      protocolGrade: 'unverified',
      sources: [
        'https://wiki.anycubic.com/m7-max/%E8%AF%B4%E6%98%8E%E4%B9%A6/Photon%20Mono%20M7%20Max-EN.pdf',
        'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-mono-m7-max',
      ],
      capabilities: [],
      temperatures: null,
    })
  })
})
