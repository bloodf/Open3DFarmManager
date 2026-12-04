// Especificações transcritas de páginas oficiais do fabricante (Phrozen).
// Nenhuma impressora foi contatada: toda a evidência aqui é documental.
// O fabricante publica volume, resolução, fonte de luz e interfaces, mas
// não um protocolo ou porta de controle do lado da impressora, então o
// protocolo continua sem verificação.
import type { FleetModel } from '../fleet-catalog'

export const catalogEntry: FleetModel = {
  brand: 'Phrozen',
  model: 'Sonic Mighty Revo 16K',
  kind: 'resin',
  specifications:
    '211.68 × 118.37 × 235 mm; 14 × 19 μm XY (16K); 405 nm COB + Fresnel lens',
  temperatures: null,
  network: 'USB, Wi-Fi, Ethernet',
  protocol: 'unverified; no official printer-side protocol/port found',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://info.phrozen3d.com/en-hk/pages/mighty-revo-16k',
    'https://us.phrozen3d.com/pages/mighty-revo-16k',
  ],
  capabilities: [],
}
