// SPDX-License-Identifier: AGPL-3.0-or-later

import type { FleetModel } from '../fleet-catalog'

/**
 * Elegoo Saturn 3 Ultra, an MSLA resin printer.
 *
 * The record was re-checked against the manufacturer's own material on
 * 2026-12-04: the Saturn 3 Ultra product page, the Saturn 3 Ultra page of the
 * Elegoo wiki and the Saturn 3 Ultra user manual published in the Elegoo
 * download center. All three agree on the build volume, on the 19 × 24 μm XY
 * pixel size and on the 405 nm COB light source with a refractive lens, and the
 * product page and the manual both list the connectivity as
 * "USB Interface & WiFi".
 *
 * Wi-Fi here is network hardware and nothing more. No official Elegoo document
 * publishes a printer-side control protocol or a port for this model, so the
 * protocol stays unverified and no capability is claimed. The repository
 * evidence in `docs/protocols/sdcp.md` and
 * `docs/fullfarmmanager/evidence/elegoo.md` records a community client
 * classifying Saturn 3 Ultra as legacy SDCP over MQTT (v1) rather than v3, and
 * the Connector treating the model as unsupported. That is third-party
 * evidence, not a manufacturer protocol, so it does not raise the grade here.
 *
 * No printer was contacted. Every value below is documentary.
 */
export const catalogEntry: FleetModel = {
  brand: 'Elegoo',
  model: 'Saturn 3 Ultra',
  kind: 'resin',
  specifications:
    '218.88 × 122.88 × 260 mm; 19 × 24 μm XY; COB + refractive light source, 405 nm',
  network: 'Wi-Fi reported by official product listing; USB',
  protocol: 'unverified; ports unverified',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://www.elegoo.com/products/elegoo-saturn-3-ultra-resin-3d-printer-12k',
    'https://us.elegoo.com/products/elegoo-saturn-3-ultra-resin-3d-printer-12k',
    'https://wiki.elegoo.com/en/saturn/saturn-3-ultra',
    'https://download.elegoo.com/04%20LCD%20Printer/16%20Saturn%203%20Ultra/English/Saturn%203%20Ultra%20-%20User%20Manual-20260903-V1.pdf',
  ],
  capabilities: [],
  temperatures: null,
}
