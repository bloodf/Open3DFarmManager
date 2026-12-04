// Typed catalog record for the Formlabs Form 4.
//
// Baseline: the Formlabs Form 4 row of docs/fullfarmmanager/catalog-resin.md and
// the matching entry in ../fleet-catalog.ts. Review verdict: Formlabs / Form 4 /
// resin / port, in docs/fullfarmmanager/REVIEW.md.
//
// Verification against official Formlabs pages, checked on 2026-12-04:
// - Build volume 200 × 125 × 210 mm and 50 μm pixels match the Formlabs resin
//   technology specifications, which list the Form 4 build volume as
//   20.0 × 12.5 × 21.0 cm (5.25 L) with a 50 μm LPU 4 pixel size.
// - The light source is a backlight unit of 60 uniform-wavelength LEDs with a
//   plano-convex lens array at 405 nm plus the Light Processing Unit (LPU 4),
//   which is what "LED backlight/LPU" records.
// - Connectivity for the Form 4 generation covers a USB-C port, RJ-45 Ethernet
//   (10BASE-T/100BASE-TX/1000BASE-T, 1000 Mbit) and Wi-Fi (IEEE 802.11
//   b/g/n/ac, 2.4 GHz and 5 GHz, WPA/WPA2), so "Wi-Fi and Ethernet" holds.
//
// Uncertainty is preserved. Formlabs documents the PreForm host workflow and a
// Local API, but publishes no printer-side wire protocol or port contract for
// the Form 4, so the protocol grade stays "unverified" and no capability is
// claimed. Wi-Fi reachability is not evidence of a local control API, and
// nothing in this record is hardware qualified.
import type { FleetModel } from '../fleet-catalog'

export const catalogEntry: FleetModel = {
  brand: 'Formlabs',
  model: 'Form 4',
  kind: 'resin',
  specifications: '200 × 125 × 210 mm; 50 μm pixels; LED backlight/LPU',
  network: 'Wi-Fi and Ethernet',
  protocol:
    'PreForm Local API (F1); direct printer wire protocol/ports unverified',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://formlabs.com/products/form-4/',
    'https://formlabs.com/support/Connecting-Formlabs-SLA-printers/',
    'https://formlabs.com/support/What-is-the-Formlabs-Developer-Platform/',
    'https://formlabs.com/3d-printers/form-studio-1/',
    'https://developer.formlabs.com/api-reference/',
  ],
  capabilities: [],
  temperatures: null,
}
