import type { FleetModel } from '../fleet-catalog'

// Manufacturer specifications do not qualify a Connector adapter or local protocol.
export const catalogEntry = {
  brand: 'Phrozen',
  model: 'Sonic Mighty Revo 16K MAX',
  kind: 'resin',
  specifications:
    '302.4 × 161.98 × 300 mm; 20 × 26 μm XY; 405 nm ParaLED Matrix 3.0',
  temperatures: null,
  network: 'Wi-Fi, Ethernet e USB',
  protocol:
    'Não verificado; protocolo local e portas não confirmados para este modelo. Sem adaptador qualificado.',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: ['https://us.phrozen3d.com/products/sonic-revomax-lcd-3d-printer'],
  capabilities: [],
} satisfies FleetModel
