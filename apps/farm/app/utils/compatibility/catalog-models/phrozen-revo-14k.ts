// Specifications and source URLs transcribed from docs/fullfarmmanager/catalog-resin.md
// and checked against the official Phrozen product page on 2026-12-04.
// Protocol descriptions are evidence, not a declaration of Connector capabilities.
import type { FleetModel } from '../fleet-catalog'

export const catalogEntry = {
  brand: 'Phrozen',
  model: 'Sonic Mighty Revo 14K',
  kind: 'resin',
  specifications:
    '223 × 126 × 235 mm; 16.8 × 24.8 μm XY; Linear Projection LED',
  network: 'Wi-Fi, USB',
  protocol: 'SDCP v3 candidate; model/firmware binding unverified',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://global.phrozen3d.com/products/sonic-mighty-revo',
    'https://helpcenter.phrozen3d.com/hc/en-us/articles/6369983852569-Firmware-downloads-and-release-notes',
    'https://docs.chitubox.com/en-US/chitu-manager/latest/ui-and-features/management',
    'https://docs.chitubox.com/en-US/chitu-manager/latest/ui-and-features/network-sending',
    'https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0/blob/f977215761ee2e8c6d02ab06a68dc4d2b710a255/SDCP%28Smart%20Device%20Control%20Protocol%29_V3.0.0_EN.md',
  ],
  capabilities: [],
  temperatures: null,
} satisfies FleetModel
