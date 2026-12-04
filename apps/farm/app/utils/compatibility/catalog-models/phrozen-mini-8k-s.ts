// Catalog record for the Phrozen Sonic Mini 8K S, checked against official
// Phrozen sources.
//
// Published specifications (product page): 22 μm XY resolution, linear
// projection LED light source, 165 × 72 × 170 mm print volume, single linear
// rail, open-format .PRZ. Connectivity (vendor connectivity table): USB drive
// only — the Wi-Fi and Ethernet cells are empty for this model, so no LAN
// path exists to derive from. No hardware was contacted, so the record stays
// `documented` for the published specifications and `spec-derived` for the
// protocol: the USB workflow comes from the vendor table, not from a capture.
//
// Uncertainty kept in the record instead of dropped: the official product
// page contradicts itself on print volume. Its model comparison table gives
// 16.5 × 7.2 × 17 cm for the Sonic Mini 8K S, while the specification list
// on that same page states 16.5 × 7.2 × 18 cm, which is the value the
// comparison table gives for the Sonic Mini 8K. The model-specific
// comparison table is the primary figure and the conflicting number is
// disclosed next to it.
import type { FleetModel } from '../fleet-catalog'

export const catalogEntry = {
  brand: 'Phrozen',
  model: 'Sonic Mini 8K S',
  kind: 'resin',
  specifications:
    '165 × 72 × 170 mm; 22 μm XY; Linear Projection LED; the same official page also states 165 × 72 × 180 mm',
  temperatures: null,
  network: 'USB drive only; no Wi-Fi or Ethernet listed for this model',
  protocol: 'USB drive workflow; no LAN protocol applicable',
  grade: 'documented',
  protocolGrade: 'spec-derived',
  sources: [
    'https://us.phrozen3d.com/products/sonic-mini-8k-s',
    'https://global.phrozen3d.com/products/sonic-mini-8k-s',
    'https://helpcenter.phrozen3d.com/hc/en-us/articles/6318209436441-Comparing-Connection-Methods-WiFi-USB-and-Ethernet',
  ],
  capabilities: [],
} satisfies FleetModel
