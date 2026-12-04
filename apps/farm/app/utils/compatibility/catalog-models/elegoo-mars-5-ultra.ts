// Elegoo Mars 5 Ultra: specifications and source URLs transcribed from
// docs/fullfarmmanager/catalog-resin.md and re-verified against Elegoo's own
// product pages and wiki.
//
// Protocol descriptions are evidence, not a declaration of Connector
// capabilities. No printer was contacted: the vendor documents Wi-Fi cluster
// printing and OTA firmware upgrades, but the board specification publishes no
// model or firmware matrix, so the protocol grade stays `unverified` and no
// capability is claimed.
import type { FleetModel } from '../fleet-catalog'

export const catalogEntry: FleetModel = {
  brand: 'Elegoo',
  model: 'Mars 5 Ultra',
  kind: 'resin',
  specifications: '153.36 × 77.76 × 165 mm; 18 μm XY; COB, 405 nm',
  network: 'Wi-Fi; USB',
  protocol: 'SDCP v3 candidate (E1); model/firmware binding unverified',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://eu.elegoo.com/pages/elegoo-mars-5-series',
    'https://www.elegoo.com/products/mars-5-ultra-9k-7inch-monochrome-lcd-resin-3d-printer',
    'https://wiki.elegoo.com/en/mars/mars-5-ultra',
    'https://wiki.elegoo.com/en/mars/mars-5-ultra-ota-firmware-update-tutorial',
    'https://wiki.elegoo.com/en/mars/mars-5-ultra-replace-wifi-socket',
    'https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0/blob/main/SDCP%28Smart%20Device%20Control%20Protocol%29_V3.0.0_EN.md',
  ],
  capabilities: [],
  temperatures: null,
}
