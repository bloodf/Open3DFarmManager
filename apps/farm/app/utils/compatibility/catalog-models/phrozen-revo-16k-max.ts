// Catalog record for the Phrozen Sonic Mighty Revo 16K MAX (Revo MAX).
//
// Build volume, XY resolution, light source and connectivity are transcribed
// from the manufacturer product pages. The first-print guide is the only
// vendor document for the print workflow and it names no printer-side
// protocol or port, so the protocol grade stays unverified.
//
// Protocol descriptions are evidence, not a declaration of Connector
// capabilities: this model exposes no Connector operation, and the published
// Wi-Fi/Ethernet/USB list does not imply a driver, a port or a control path.
// No hardware was contacted, so no capability is hardware-qualified.
import type { FleetModel } from '../fleet-catalog'

export const catalogEntry = {
  brand: 'Phrozen',
  model: 'Sonic Mighty Revo 16K MAX',
  kind: 'resin',
  specifications:
    '302.4 × 161.98 × 300 mm; 20 × 26 μm XY; 405 nm ParaLED Matrix 3.0',
  network: 'Wi-Fi, Ethernet, USB',
  protocol: 'Network file transfer; wire protocol/ports unverified',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://us.phrozen3d.com/products/sonic-revomax-lcd-3d-printer',
    'https://phrozen3d.com/en/products/sonic-mighty-revo-max',
    'https://helpcenter.phrozen3d.com/hc/en-us/articles/62991136236185-Sonic-Mighty-Revo-16K-MAX-Your-First-Print',
  ],
  capabilities: [],
  temperatures: null,
} satisfies FleetModel
