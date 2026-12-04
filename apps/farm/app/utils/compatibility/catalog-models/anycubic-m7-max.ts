// Anycubic Photon Mono M7 Max: specifications and source URLs transcribed from
// docs/fullfarmmanager/catalog-resin.md and re-verified against Anycubic's own
// product manual, product wiki and Photon Workshop user manual.
//
// Protocol descriptions are evidence, not a declaration of Connector
// capabilities. No printer was contacted: the vendor shows a Photon Workshop
// LAN entry for this model (A1) and documents a USB drive workflow, but no
// model or firmware binding was qualified on hardware, so the protocol grade
// stays `unverified` and no capability is claimed.
//
// The manual lists a 297.5 mm build length and a 6480 × 3600 LCD, and the
// product FAQ repeats 297.5 × 164 × 300 mm. The pixel pitch is derived from
// those two published numbers (297.5 / 6480 and 164 / 3600). The older fleet
// catalog row says 298 × 164 × 300 mm; that length is the store listing's
// rounding of the manual value, and the store page was not readable when this
// record was verified, so it is not cited here.
import type { FleetModel } from '../fleet-catalog'

export const catalogEntry: FleetModel = {
  brand: 'Anycubic',
  model: 'Photon Mono M7 Max',
  kind: 'resin',
  specifications:
    '297.5 × 164 × 300 mm; 45.6 × 45.9 μm XY (6480 × 3600); COB light + Fresnel lens, 13.6-inch 7K LCD',
  network: 'Wi-Fi 2.4 GHz (2.400-2.4835 GHz; AP, STA, AP+STA); USB drive',
  protocol:
    'Photon Workshop LAN entry shown (A1); USB drive workflow documented; LAN wire protocol/ports unverified',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://wiki.anycubic.com/m7-max/%E8%AF%B4%E6%98%8E%E4%B9%A6/Photon%20Mono%20M7%20Max-EN.pdf',
    'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-mono-m7-max',
    'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-mono-m7-max/faq',
    'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-mono-m7-max/quick-start-guide',
    'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-mono-m7-max/device-cannot-connect-to-the-network',
    'https://wiki.anycubic.com/photon-p1/%E5%88%87%E7%89%87%E8%BD%AF%E4%BB%B6/Anycubic%20Photon%20Workshop-EN-V1.0.0.pdf',
  ],
  capabilities: [],
  temperatures: null,
}
