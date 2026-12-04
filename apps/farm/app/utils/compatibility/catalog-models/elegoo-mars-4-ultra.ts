import type { FleetModel } from '../fleet-catalog'

/**
 * Elegoo Mars 4 Ultra — impressora de resina MSLA de 7 polegadas.
 *
 * Registro conferido de forma independente (2026-12-04) contra as fontes
 * oficiais do fabricante, depois de ler a evidência do repositório
 * (`docs/fullfarmmanager/catalog-resin.md`,
 * `docs/fullfarmmanager/evidence/elegoo.md`, `docs/protocols/sdcp.md`,
 * `docs/fullfarmmanager/REVIEW.md` e a linha já existente em
 * `apps/farm/app/utils/compatibility/fleet-catalog.ts`):
 *
 * - "Mars 4 Ultra - 9K 3X Faster Desktop Resin 3D Printer" (página oficial):
 *   volume de impressão de 153,36 × 77,76 × 165 mm³, resolução XY de 18 µm
 *   (8520 × 4320), tela de 7 polegadas 9K mono, fonte de luz "COB light source
 *   + Fresnel collimating lens" com comprimento de onda de 405 nm e
 *   conectividade "USB offline printing & WiFi".
 * - "Mars spec | ELEGOO Wiki" (tabela oficial): a coluna Mars 4 Ultra traz o
 *   volume de 153,36 × 77,76 × 165 mm³, a resolução XY de 18 × 18 µm
 *   (8520 × 4320), a tela de 7 polegadas 9K mono, o sistema EL3D-4.0 e o
 *   método de conexão "USB offline printing & WiFi".
 * - "Mars 4 Ultra 3D Printer User Manual" (manual oficial, página "3D
 *   Printer Tech Specs"): "Build Volume: 153.36mm (L)×77.76mm (W)×165mm (H)",
 *   "XY Resolution: 18*18um (8520*4320)", "Light Source: COB + Fresnel
 *   Collimating Lens (wavelength 405nm)", "Technology: MSLA
 *   Stereolithography" e "Connectivity: USB Interface & WiFi".
 *
 * O manual oficial documenta o envio de arquivo pela rede local: o software de
 * fatiamento do fabricante procura a impressora pelo nome e pelo endereço IP e
 * transfere o arquivo fatiado. Nenhuma fonte oficial descreve protocolo,
 * porta, descoberta ou status da impressora, então o grau do protocolo
 * continua `unverified` e nenhuma capacidade é declarada. A conectividade
 * Wi-Fi prova transferência de arquivo na mesma rede, não comando remoto.
 * O repositório registra que um cliente comunitário classifica este modelo
 * como SDCP legado sobre MQTT (V1) e o mantém sem suporte, e o catálogo de
 * resina proíbe inferir SDCP v3 apenas pelo Wi-Fi.
 *
 * O manual vigente é publicado pela central de downloads oficial da ELEGOO
 * (`https://www.elegoo.com/pages/download`) e servido pela CDN da ELEGOO em
 * `elegoo-downloads.oss-us-west-1.aliyuncs.com`. O link antigo em
 * `download.elegoo.com`, usado por outras linhas do catálogo, responde 404 e
 * foi substituído aqui pelo manual vigente.
 */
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
