// SPDX-License-Identifier: AGPL-3.0-or-later

// Elegoo Saturn 4 Ultra 16K (resin MSLA).
//
// Specifications are transcribed from ELEGOO-published sources only. The
// protocol wording follows evidence key E1 (Chitu/CBD SDCP v3) from
// docs/fullfarmmanager/catalog-resin.md: the board specification publishes no
// model or firmware matrix, so the protocol grade stays unverified. Protocol
// descriptions are evidence, not a declaration of Connector capabilities, and
// nothing here was qualified on hardware.
//
// Verification (2026-12-04): the ELEGOO announcement, the Saturn 4 series FAQ
// and the ELEGOO wiki pages answered HTTP 200. The ELEGOO store and download
// pages answered HTTP 429/403 from this host, so their content was
// corroborated with the ELEGOO product brochure and the regional ELEGOO
// storefront. The wiki states the printer supports 2.4 GHz Wi-Fi only.
import type { FleetModel } from '../fleet-catalog'

export const catalogEntry: FleetModel = {
  brand: 'Elegoo',
  model: 'Saturn 4 Ultra 16K',
  kind: 'resin',
  specifications:
    '211.68 × 118.37 × 220 mm; 14 × 19 μm XY; 16K mono LCD, COB + Fresnel collimating lens',
  network: 'Wi-Fi; USB',
  protocol: 'SDCP v3 candidate (E1); model/firmware binding unverified',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://www.elegoo.com/products/saturn-4-ultra-16k-10inch-monochrome-lcd-resin-3d-printer',
    'https://www.elegoo.com/blogs/news/elegoo-unveils-saturn-4-ultra-16k-a-major-leap-in-accuracy-and-user-experience',
    'https://wiki.elegoo.com/en/saturn/saturn-4-ultra-16k',
    'https://wiki.elegoo.com/en/saturn/saturn-4-ultra-16k/wifi-connection',
    'https://wiki.elegoo.com/en/saturn/saturn-4-ultra-16k-camera-ribbon-cables-replacement',
    'https://www.elegoo.com/en-gb/blogs/3d-printer-user-guide/saturn-4-series-frequently-asked-questions',
    'https://www.elegoo.com/pages/download',
    'https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0/blob/main/SDCP%28Smart%20Device%20Control%20Protocol%29_V3.0.0_EN.md',
  ],
  capabilities: [],
  temperatures: null,
}
