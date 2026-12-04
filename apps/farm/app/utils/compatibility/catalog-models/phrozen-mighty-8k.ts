import type { FleetModel } from '../fleet-catalog'

/**
 * Phrozen Sonic Mighty 8K — impressora de resina do tipo LCD.
 *
 * Registro conferido de forma independente (2026-12-04) contra as fontes
 * oficiais do fabricante, depois de ler a evidência do repositório
 * (`docs/fullfarmmanager/evidence/phrozen.md`,
 * `docs/fullfarmmanager/catalog-resin.md` e `docs/protocols/phrozen.md`):
 *
 * - "Phrozen Sonic Mighty 8K 10.1" LCD 3D Printer" (ficha oficial): volume
 *   de impressão 21,8 × 12,3 × 23,5 cm, resolução XY de 28 µm, fonte de luz
 *   "Linear Projection LED Module" e conectividade "USB | Ethernet | Wi-Fi".
 * - "Comparing Connection Methods - WiFi, USB, and Ethernet" (tabela oficial):
 *   o Sonic Mighty 8K marca USB drive, WiFi e Ethernet.
 * - "[Sonic Mighty 8K] Internet Connection & File Import" (guia oficial): o
 *   usuário liga "Sharing Network", informa o IP da impressora no computador,
 *   autentica com usuário e senha e arrasta os arquivos fatiados para a
 *   impressora. O texto não nomeia protocolo, porta, status nem controle.
 *
 * O guia oficial confirma que nesta impressora o Wi-Fi chega por adaptador e o
 * Ethernet por cabo. Nenhuma fonte oficial descreve a API da impressora, por
 * isso o grau do protocolo continua `unverified` e nenhuma capacidade é
 * declarada: o Connector recusa este modelo na descoberta
 * (`docs/fullfarmmanager/evidence/phrozen.md`). A conectividade Wi-Fi prova
 * transferência de arquivo na mesma rede, não comando remoto.
 */
export const catalogEntry: FleetModel = {
  brand: 'Phrozen',
  model: 'Sonic Mighty 8K',
  kind: 'resin',
  specifications: '218 × 123 × 235 mm; 28 μm XY; Linear Projection LED',
  temperatures: null,
  network: 'Wi-Fi adapter, Ethernet, USB drive',
  protocol:
    'Network file transfer via Sharing Network; wire protocol/ports unverified',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://us.phrozen3d.com/products/sonic-mighty-8k',
    'https://helpcenter.phrozen3d.com/hc/en-us/articles/13080783999769--Sonic-Mighty-8K-Internet-Connection-File-Import',
    'https://helpcenter.phrozen3d.com/hc/en-us/articles/6318209436441-Comparing-Connection-Methods-WiFi-USB-and-Ethernet',
  ],
  capabilities: [],
}
