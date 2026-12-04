import type { FleetModel } from '../fleet-catalog'

// As especificações documentadas não qualificam recursos do Connector em hardware.
export const catalogEntry = {
  brand: 'Elegoo',
  model: 'Saturn 4 Ultra',
  kind: 'resin',
  specifications:
    '218.88 × 122.88 × 220 mm; 19 × 24 μm XY; LCD monocromático 12K; COB + Fresnel, 405 nm',
  temperatures: null,
  network: 'Wi-Fi; USB',
  protocol:
    'Candidato a SDCP v3; vínculo com modelo e versão do firmware não verificado',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://us.elegoo.com/products/saturn-4-ultra-12k-10inch-monochrome-lcd-resin-3d-printer',
    'https://www.elegoo.com/pages/elegoo-saturn-4-ultra',
    'https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0/blob/main/SDCP%28Smart%20Device%20Control%20Protocol%29_V3.0.0_EN.md',
  ],
  capabilities: [],
} satisfies FleetModel
