// Elegoo Jupiter 2, resin MSLA.
//
// Evidence comes from official ELEGOO pages only. The product page and the
// ELEGOO user manual page "3D Printer Tech Specs" give the build volume
// (302 × 162 × 300 mm), the 16K panel with 20 × 26 μm XY resolution and the
// COB light source with a Fresnel collimating lens; the same manual states
// USB and Wi-Fi connectivity. The ELEGOO wiki lists the Fresnel lens, the LCD
// screen and the Wi-Fi module as service parts, and documents that the
// printer is driven remotely through the ELEGOO Matrix app and the SatelLite
// slicer.
//
// ELEGOO publishes no printer-side protocol or port for this model. Wi-Fi and
// USB are network hardware only, so the protocol stays unverified and no
// capability is claimed: nothing here was observed on hardware.
import type { FleetModel } from '../fleet-catalog'

export const catalogEntry: FleetModel = {
  brand: 'Elegoo',
  model: 'Jupiter 2',
  kind: 'resin',
  specifications:
    '302 × 162 × 300 mm; 20 × 26 μm XY; 16K mono LCD, COB + Fresnel',
  temperatures: null,
  network: 'Wi-Fi and USB',
  protocol: 'unverified; no official printer-side protocol/port found',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://www.elegoo.com/products/elegoo-jupiter-2',
    'https://download.elegoo.com/04%20LCD%20Printer/25%20Jupiter%202/User%20Manual/Jupiter%202-User%20Manual-EN-20260903-V1.pdf',
    'https://wiki.elegoo.com/jupiter/jupiter-2',
    'https://wiki.elegoo.com/faq/jupiter-2',
    'https://wiki.elegoo.com/en/software/matrix/how-to-connect-an-lcd-printer-to-the-matrix-app',
  ],
  capabilities: [],
}
