export type CatalogCapability =
  'documented' | 'simulated' | 'unknown' | 'unsupported'

export interface BambuCatalogProduct {
  readonly id: string
  readonly brand: string
  readonly model: string
  readonly releaseStatus: string
  readonly releaseDate: string | null
  readonly firmwareStatus: string
  readonly firmwareNotes: readonly {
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

const capabilities = {
  telemetry: 'simulated',
  files: 'simulated',
  camera: 'unknown',
  materials: 'simulated',
  pause: 'simulated',
  resume: 'simulated',
  cancel: 'simulated',
} satisfies BambuCatalogProduct['capabilities']

const common = {
  brand: 'Bambu Lab',
  releaseStatus: 'Anunciada; disponibilidade regional não verificada',
  firmwareStatus: 'Desconhecido para este modelo',
  firmwareNotes: [
    {
      firmware: 'Versão desconhecida',
      note: 'A Bambu anunciou controle de autorização para modelos futuros; a versão instalada e a aplicação neste modelo não foram verificadas. Integração somente simulada.',
      sources: [
        'https://blog.bambulab.com/firmware-update-introducing-new-authorization-control-system-2/',
      ],
    },
  ],
  connection:
    'Integração e requisitos de conexão não verificados para este modelo',
  capabilities,
  limitations: [
    'A data indica a publicação do anúncio, não a disponibilidade em cada região.',
    'Recursos comerciais não comprovam acesso por terceiros ou compatibilidade com o OpenFarm.',
    'Telemetria, materiais AMS, envio de arquivos e comandos foram simulados; não comprovado em hardware. Comandos exigem ativação LAN.',
  ],
} satisfies Omit<
  BambuCatalogProduct,
  'id' | 'model' | 'releaseDate' | 'sources'
>

export const bambuCatalog: readonly BambuCatalogProduct[] = [
  {
    ...common,
    id: 'bambu-a2l',
    model: 'A2L',
    releaseDate: '2026-06-01',
    sources: [
      'https://blog.bambulab.com/bambu-lab-a2l-creative-playground-extra-large/',
    ],
  },
  {
    ...common,
    id: 'bambu-x2d',
    model: 'X2D',
    releaseDate: '2026-04-14',
    sources: [
      'https://blog.bambulab.com/xcellence-made-simple-bambu-lab-presents-the-x2d/',
    ],
  },
  {
    ...common,
    capabilities: { ...capabilities, camera: 'simulated' },
    id: 'bambu-h2c',
    model: 'H2C',
    releaseDate: '2025-11-14',
    sources: [
      'https://blog.bambulab.com/bambu-lab-h2c-where-multi-material-vortek-system-meets-engineering-precision/',
    ],
  },
  {
    ...common,
    capabilities: { ...capabilities, camera: 'simulated' },
    id: 'bambu-p2s',
    model: 'P2S',
    releaseDate: '2025-10-14',
    sources: [
      'https://blog.bambulab.com/the-icon-redefined-meet-the-p2s-a-completely-reengineered-version-of-the-ultra-productive-p1-series/',
    ],
  },
  {
    ...common,
    capabilities: { ...capabilities, camera: 'simulated' },
    id: 'bambu-h2s',
    model: 'H2S',
    releaseDate: '2025-08-26',
    sources: [
      'https://blog.bambulab.com/h2s-the-ultimate-single-nozzle-3d-printer-now-bigger-than-ever/',
    ],
  },
]
