import type { FleetModel } from '../fleet-catalog'

// Especificações documentadas não qualificam recursos do Connector em hardware.
export const catalogEntry = {
  brand: 'Elegoo',
  model: 'Mars 4 Ultra',
  kind: 'resin',
  specifications:
    '153.36 × 77.76 × 165 mm; 18 μm XY; COB + lente colimadora Fresnel, 405 nm',
  temperatures: null,
  network: 'Wi-Fi; USB',
  protocol: 'Não verificado; protocolo e portas da impressora não confirmados',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://download.elegoo.com/04%20LCD%20Printer/18%20Mars%204%20Ultra/Chinese/M4U%E4%BD%BF%E7%94%A8%E6%8C%87%E5%8D%97.pdf',
    'https://eu.elegoo.com/products/elegoo-mars-4-ultra-msla-resin-3d-printer-with-9k-mono-lcd',
  ],
  capabilities: [],
} satisfies FleetModel
