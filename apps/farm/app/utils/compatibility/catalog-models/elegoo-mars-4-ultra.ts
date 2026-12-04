import type { FleetModel } from '../fleet-catalog'

// A documentação confirma Wi-Fi e USB, mas não o protocolo da impressora.
// O suporte de rede e as capacidades do driver ainda não foram verificados.
export const catalogEntry: FleetModel = {
  brand: 'Elegoo',
  model: 'Mars 4 Ultra',
  kind: 'resin',
  specifications:
    '153.36 × 77.76 × 165 mm; 18 μm XY; COB + Fresnel collimating lens, 405 nm',
  temperatures: null,
  network: 'Wi-Fi; USB',
  protocol: 'unverified; no official printer-side protocol/port found',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://www.elegoo.com/products/elegoo-mars-4-ultra-msla-resin-3d-printer-with-9k-mono-lcd',
    'https://wiki.elegoo.com/en/mars/spec',
    'https://elegoo-downloads.oss-us-west-1.aliyuncs.com/download.elegoo.com/04%20LCD%20Printer/18%20Mars%204%20Ultra/English/Mars%204%20Ultra%20-%20User%20Manual-EN-20260903-V1.pdf',
  ],
  capabilities: [],
}
