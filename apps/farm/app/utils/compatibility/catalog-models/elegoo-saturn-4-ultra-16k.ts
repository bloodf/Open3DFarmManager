import type { FleetModel } from '../fleet-catalog'

// Manufacturer specifications do not establish Connector or firmware compatibility.
export const catalogEntry = {
  brand: 'Elegoo',
  model: 'Saturn 4 Ultra 16K',
  kind: 'resin',
  specifications:
    '211.68 × 118.37 × 220 mm; resolução XY de 14 × 19 μm; LCD monocromático 16K; fonte COB com lente colimadora Fresnel',
  temperatures: null,
  network: 'Wi-Fi; USB não verificado nas fontes consultadas',
  protocol:
    'SDCP v3 candidato; vínculo com este modelo e firmware não verificado. Wi-Fi não comprova compatibilidade com o Connector.',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://www.elegoo.com/blogs/news/elegoo-unveils-saturn-4-ultra-16k-a-major-leap-in-accuracy-and-user-experience',
    'https://www.elegoo.com/products/saturn-4-ultra-16k-10inch-monochrome-lcd-resin-3d-printer',
  ],
  capabilities: [],
} satisfies FleetModel
