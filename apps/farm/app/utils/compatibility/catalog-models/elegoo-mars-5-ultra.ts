import type { FleetModel } from '../fleet-catalog'

// ELEGOO Mars 5 Series: exact-model specifications, not Connector qualification.
// The SDCP candidate comes from the repository baseline; the manufacturer page
// does not establish a protocol version, ports or model/firmware binding.
export const catalogEntry = {
  brand: 'Elegoo',
  model: 'Mars 5 Ultra',
  kind: 'resin',
  specifications: '153.36 × 77.76 × 165 mm; 18 μm XY; COB, 405 nm',
  temperatures: null,
  network: 'Wi-Fi; USB',
  protocol:
    'SDCP v3 candidato; vínculo com o modelo e firmware não verificado; portas não verificadas',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: ['https://eu.elegoo.com/pages/elegoo-mars-5-series'],
  capabilities: [],
} satisfies FleetModel
