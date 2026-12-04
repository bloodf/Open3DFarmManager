// Elegoo Saturn 4 Ultra: specifications and source URLs transcribed from
// docs/fullfarmmanager/catalog-resin.md and re-verified against Elegoo's own
// product pages and wiki.
//
// Protocol descriptions are evidence, not a declaration of Connector
// capabilities. No printer was contacted: the vendor documents the
// ChituManager LAN workflow, but no model or firmware binding was qualified on
// hardware, so the protocol grade stays `unverified` and no capability is
// claimed.
import type { FleetModel } from '../fleet-catalog'

export const catalogEntry: FleetModel = {
  brand: 'Elegoo',
  model: 'Saturn 4 Ultra',
  kind: 'resin',
  specifications:
    '218.88 × 122.88 × 220 mm; 19 × 24 μm XY; COB + Fresnel, 405 nm',
  network: 'Wi-Fi; USB',
  protocol: 'SDCP v3 candidate (E1); model/firmware binding unverified',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://www.elegoo.com/products/saturn-4-ultra-12k-10inch-monochrome-lcd-resin-3d-printer',
    'https://www.elegoo.com/pages/elegoo-saturn-4-ultra',
    'https://www.elegoo.com/en-gb/blogs/3d-printer-user-guide/saturn-4-series-frequently-asked-questions',
    'https://wiki.elegoo.com/how-to-enable-remote-printing-via-network-connection',
    'https://wiki.elegoo.com/en/saturn/saturn-4-ultra-update-the-firmware-with-a-usb-flash-disk',
    'https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0/blob/main/SDCP%28Smart%20Device%20Control%20Protocol%29_V3.0.0_EN.md',
  ],
  capabilities: [],
  temperatures: null,
}
