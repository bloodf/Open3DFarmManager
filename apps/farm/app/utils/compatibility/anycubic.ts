export type CatalogCapability =
  'documented' | 'simulated' | 'unknown' | 'unsupported'

export interface AnycubicCatalogProduct {
  readonly id: string
  readonly brand: string
  readonly model: string
  readonly releaseStatus: string
  readonly releaseDate: string | null
  readonly firmwareStatus: string
  readonly firmwareNotes?: readonly {
    readonly firmware: string
    readonly note: string
    readonly sources: readonly string[]
  }[]
  readonly connection: string
  readonly capabilities: Readonly<
    Record<
      | 'telemetry'
      | 'files'
      | 'camera'
      | 'materials'
      | 'pause'
      | 'resume'
      | 'cancel',
      CatalogCapability
    >
  >
  readonly sources: readonly string[]
  readonly limitations: readonly string[]
}

const unknownCapabilities = {
  telemetry: 'simulated',
  files: 'simulated',
  camera: 'simulated',
  materials: 'unknown',
  pause: 'simulated',
  resume: 'simulated',
  cancel: 'simulated',
} as const

export const anycubicCatalog: readonly AnycubicCatalogProduct[] = [
  {
    id: 'anycubic-kobra-3-max-v2',
    brand: 'Anycubic',
    model: 'Kobra 3 Max V2',
    releaseStatus: 'Data de lançamento desconhecida',
    releaseDate: null,
    firmwareStatus: 'Versão de firmware desconhecida',
    firmwareNotes: [
      {
        firmware: 'Kobra 3 Max V2: versão não qualificada',
        note: 'Página oficial do produto identifica o modelo; não informa versão de firmware qualificada. Não comprovado em hardware com o OpenFarm.',
        sources: [
          'https://us.anycubic3d.com/products/kobra-3-max-v2-combo-3d-printer',
        ],
      },
    ],
    connection: 'Ponte local KobraLink testada somente em simulação',
    capabilities: unknownCapabilities,
    sources: [
      'https://us.anycubic3d.com/products/kobra-3-max-v2-combo-3d-printer',
    ],
    limitations: [
      'Capacidades simuladas na ponte KobraLink; não comprovadas em hardware.',
      'Modelo candidato; disponibilidade e integração não foram verificadas.',
      'Câmera e acessórios não comprovam integração.',
    ],
  },
  {
    id: 'anycubic-kobra-4',
    brand: 'Anycubic',
    model: 'Kobra 4',
    releaseStatus: 'Apresentada em feira; lançamento desconhecido',
    releaseDate: null,
    firmwareStatus: 'Versão de firmware desconhecida',
    firmwareNotes: [
      {
        firmware: 'Kobra 4: versão não qualificada',
        note: 'Apresentação oficial identifica o modelo; não informa versão de firmware qualificada. Não comprovado em hardware com o OpenFarm.',
        sources: [
          'https://www.prnewswire.com/news-releases/anycubic-showcases-next-generation-3d-printing-lineup-at-rapidtct-2026-highlighting-multicolor-fdm-and-large-format-resin-innovation-302743844.html',
        ],
      },
    ],
    connection: 'Ponte local KobraLink testada somente em simulação',
    capabilities: unknownCapabilities,
    sources: [
      'https://www.prnewswire.com/news-releases/anycubic-showcases-next-generation-3d-printing-lineup-at-rapidtct-2026-highlighting-multicolor-fdm-and-large-format-resin-innovation-302743844.html',
    ],
    limitations: [
      'Capacidades simuladas na ponte KobraLink; não comprovadas em hardware.',
      'Apresentação em feira não comprova disponibilidade nem integração.',
    ],
  },
  {
    id: 'anycubic-kobra-x',
    brand: 'Anycubic',
    model: 'Kobra X',
    releaseStatus: 'Apresentada na Formnext 2025',
    releaseDate: null,
    firmwareStatus: 'Versão de firmware desconhecida',
    firmwareNotes: [
      {
        firmware: 'Kobra X: versão não qualificada',
        note: 'Guia oficial descreve a atualização de firmware do Kobra X; a versão instalada deve ser verificada no equipamento. Não comprovado em hardware com o OpenFarm.',
        sources: [
          'https://wiki.anycubic.com/fr/fdm-3d-printer/anycubic-kobra-x/firmware-update-guide',
        ],
      },
    ],
    connection: 'Ponte local KobraLink testada somente em simulação',
    capabilities: {
      ...unknownCapabilities,
      telemetry: 'simulated',
      files: 'simulated',
      pause: 'simulated',
      resume: 'simulated',
      cancel: 'simulated',
    },
    sources: [
      'https://www.prnewswire.com/apac/news-releases/anycubic-introduces-three-breakthrough-products-at-formnext-2025-marking-a-new-step-in-desktop-manufacturing-302620524.html',
    ],
    limitations: [
      'Capacidades simuladas na ponte KobraLink; não comprovadas em hardware.',
      'A simulação não comprova suporte ao equipamento físico ou ao firmware.',
      'Arquivos e comandos estendidos, incluindo temperatura, ventilador, luz e velocidade, simulados pela ponte KobraLink; não comprovado em hardware.',
      'Câmera simulada; não comprovada em hardware.',
    ],
  },
  {
    id: 'anycubic-kobra-s1-max',
    brand: 'Anycubic',
    model: 'Kobra S1 Max',
    releaseStatus: 'Apresentada na Formnext 2025',
    releaseDate: null,
    firmwareStatus: 'Versão de firmware desconhecida',
    firmwareNotes: [
      {
        firmware: 'Kobra S1 Max: versão não qualificada',
        note: 'Guia oficial descreve a atualização de firmware do Kobra S1 Max; a versão instalada deve ser verificada no equipamento. Não comprovado em hardware com o OpenFarm.',
        sources: [
          'https://wiki.anycubic.com/en/fdm-3d-printer/kobra-s1-max-combo/firmware-updating-guide',
        ],
      },
    ],
    connection: 'Ponte local KobraLink testada somente em simulação',
    capabilities: unknownCapabilities,
    sources: [
      'https://www.prnewswire.com/apac/news-releases/anycubic-introduces-three-breakthrough-products-at-formnext-2025-marking-a-new-step-in-desktop-manufacturing-302620524.html',
    ],
    limitations: [
      'Capacidades simuladas na ponte KobraLink; não comprovadas em hardware.',
      'Data de lançamento e integração não foram comprovadas.',
    ],
  },
  {
    id: 'anycubic-kobra-3-v2',
    brand: 'Anycubic',
    model: 'Kobra 3 V2',
    releaseStatus: 'Candidata; data de lançamento desconhecida',
    releaseDate: null,
    firmwareStatus: 'Versão de firmware desconhecida',
    firmwareNotes: [
      {
        firmware: 'Kobra 3 V2: versão não qualificada',
        note: 'Manual oficial do Kobra 3 V2 identifica o modelo; não comprova uma versão de firmware compatível. Não comprovado em hardware com o OpenFarm.',
        sources: [
          'https://wiki.anycubic.com/k3-v2/Anycubic%20Kobra%203%20V2%20combo%20User%20Manual-EN-V1.0.pdf',
        ],
      },
    ],
    connection: 'Ponte local KobraLink testada somente em simulação',
    capabilities: unknownCapabilities,
    sources: ['https://store.anycubic.com/products/kobra-3-v2'],
    limitations: [
      'Capacidades simuladas na ponte KobraLink; não comprovadas em hardware.',
      'A quinta posição da matriz permanece incerta.',
      'A página do produto não comprova integração com o OpenFarm.',
    ],
  },
]
