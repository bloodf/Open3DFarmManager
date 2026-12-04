import type { FleetModel } from '../fleet-catalog'

export const catalogEntry = {
  brand: 'Anycubic',
  model: 'Photon P1 Max',
  kind: 'resin',
  specifications:
    '285.5 × 214 × 300 mm; 24.8 × 24.8 μm XY; LCD 12K de 14 polegadas, LighTurbo 4.0',
  temperatures: null,
  network: 'Wi-Fi',
  protocol: 'Modo LAN do Photon Workshop; protocolo e portas não verificados',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-p1-max',
    'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-p1-max/printer-binding-guide',
    'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-p1-max/printer-lan-connection-guide',
  ],
  capabilities: [],
} satisfies FleetModel
