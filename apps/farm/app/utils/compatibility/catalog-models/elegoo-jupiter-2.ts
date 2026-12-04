import type { FleetModel } from '../fleet-catalog'

// Hardware specifications do not qualify a Connector adapter or local protocol.
export const catalogEntry = {
  brand: 'Elegoo',
  model: 'Jupiter 2',
  kind: 'resin',
  specifications:
    '302 × 162 × 300 mm; 20 × 26 μm XY; LCD monocromático 16K; COB + lente colimadora Fresnel',
  temperatures: null,
  network: 'Wi-Fi e USB',
  protocol:
    'Não verificado; protocolo local, portas e versão SDCP não confirmados para este modelo. Sem adaptador qualificado.',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: ['https://www.elegoo.com/products/elegoo-jupiter-2'],
  capabilities: [],
} satisfies FleetModel
