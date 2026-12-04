// Elegoo Jupiter 2, resin MSLA.
//
// The repository's resin catalog attributes the specifications to ELEGOO's
// product page. The ELEGOO wiki also lists a Wi-Fi module and Fresnel lens
// among this model's service parts.
//
// No official printer-side protocol or port was found. Wi-Fi and USB describe
// connectivity only, so the protocol stays unverified and no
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
    'https://wiki.elegoo.com/jupiter/jupiter-2',
  ],
  capabilities: [],
}
