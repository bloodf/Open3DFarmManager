import type { FleetModel } from '../fleet-catalog'

/**
 * Formlabs Form 4L — staged fleet catalog record.
 *
 * Evidence is manufacturer documentation only. No printer, PreForm host or
 * Dashboard account was contacted, so this record carries no hardware-qualified
 * claim and infers no driver capability from the printer's Wi-Fi or Ethernet
 * port. The PreForm Local API is a host-side workflow; it does not describe
 * the printer transport, so the wire protocol stays unverified.
 *
 * The repository baseline (docs/fullfarmmanager/catalog-resin.md) lists 50 μm
 * pixels for this model. The current Formlabs resin tech-spec table states
 * 46 μm pixel size for the Form 4L, so this record follows the
 * manufacturer value and the baseline still needs the same correction.
 */
export const catalogEntry: FleetModel = {
  brand: 'Formlabs',
  model: 'Form 4L',
  kind: 'resin',
  specifications:
    '353 × 196 × 350 mm (24,2 L); pixels de 46 μm; iluminação LED de 405 nm com LPU 4L',
  temperatures: null,
  network:
    'Wi-Fi (2,4 e 5 GHz; IEEE 802.11 b/g/n/ac, WPA/WPA2); Ethernet (1000 Mbit); USB-C 2.0',
  protocol:
    'PreForm Local API (F1); HTTP no host PreForm, porta 44388 por padrão; protocolo e portas diretos da impressora não verificados',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://formlabs.com/global/3d-printers/resin/tech-specs/',
    'https://formlabs.com/global/3d-printers/form-4l/',
    'https://formlabs.com/support/Connecting-Formlabs-SLA-printers/',
    'https://formlabs.com/support/What-is-the-Formlabs-Developer-Platform/',
    'https://developer.formlabs.com/api-reference/',
  ],
  capabilities: [],
}
