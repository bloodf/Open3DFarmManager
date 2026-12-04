import type { FleetModel } from '../fleet-catalog'

export const catalogEntry = {
  brand: 'Creality',
  model: 'HALOT-MAGE S',
  kind: 'resin',
  specifications: '223 × 126 × 230 mm; 16.8 × 24.8 μm XY',
  temperatures: null,
  network: 'USB, Wi-Fi e Ethernet para transferência de arquivos',
  protocol:
    'Protocolo local não verificado; ferramenta pública requer aparelho com acesso root',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://www.creality.com/products/creality-halot-mage-s',
    'https://github.com/rogersstuart/Halot-Mage-S-Toolkit/tree/6aa40d8aa5fa922858f840d9fc4224c51400b670',
  ],
  capabilities: [],
} satisfies FleetModel
