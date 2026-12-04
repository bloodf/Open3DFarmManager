import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-mars-5-ultra'
import type {
  EvidenceGrade,
  FleetModel,
} from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

// Valores esperados literais, transcritos da série oficial Mars 5 da Elegoo
// (tabela de comparação com a coluna Mars 5 Ultra) e das páginas do wiki da
// própria Elegoo. Nunca derivados do módulo sob teste.
const EXPECTED_SOURCES = [
  'https://eu.elegoo.com/pages/elegoo-mars-5-series',
  'https://www.elegoo.com/products/mars-5-ultra-9k-7inch-monochrome-lcd-resin-3d-printer',
  'https://wiki.elegoo.com/en/mars/mars-5-ultra',
  'https://wiki.elegoo.com/en/mars/mars-5-ultra-ota-firmware-update-tutorial',
  'https://wiki.elegoo.com/en/mars/mars-5-ultra-replace-wifi-socket',
  'https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0/blob/main/SDCP%28Smart%20Device%20Control%20Protocol%29_V3.0.0_EN.md',
]

describe('catálogo Elegoo Mars 5 Ultra', () => {
  it('identifica marca, modelo e tipo de impressora', () => {
    expect(catalogEntry.brand).toBe('Elegoo')
    expect(catalogEntry.model).toBe('Mars 5 Ultra')
    expect(catalogEntry.kind).toBe('resin')
  })

  it('registra as especificações da ficha oficial do fabricante', () => {
    expect(catalogEntry.specifications).toBe(
      '153.36 × 77.76 × 165 mm; 18 μm XY; COB, 405 nm',
    )
  })

  it('preserva as chaves do contrato público do catálogo', () => {
    expect(Object.keys(catalogEntry).sort()).toEqual([
      'brand',
      'capabilities',
      'grade',
      'kind',
      'model',
      'network',
      'protocol',
      'protocolGrade',
      'sources',
      'specifications',
      'temperatures',
    ])
  })

  it('expõe um registro único no contrato público do catálogo', () => {
    const entries: readonly FleetModel[] = [catalogEntry]
    expect(entries).toHaveLength(1)
    expect(entries.map((entry) => `${entry.brand} ${entry.model}`)).toEqual([
      'Elegoo Mars 5 Ultra',
    ])
  })

  it('não confunde com o Mars 5 nem com o Mars 4 Ultra', () => {
    expect(catalogEntry.model).not.toBe('Mars 5')
    expect(catalogEntry.model).not.toBe('Mars 4 Ultra')
    // O Mars 4 Ultra divide o volume de construção, mas usa lente
    // colimadora de Fresnel; o Mars 5 Ultra é o modelo COB de 9K com tela
    // capacitiva de 4 pol. e o Mars 5 é o modelo 4K de 143,43 × 89,6 × 150 mm.
    expect(catalogEntry.specifications).not.toContain('Fresnel')
    expect(catalogEntry.specifications).not.toContain('35 μm')
    expect(catalogEntry.specifications).toContain('18 μm')
  })

  it('descreve a rede como o fabricante documenta, sem inventar Ethernet', () => {
    expect(catalogEntry.network).toBe('Wi-Fi; USB')
    expect(catalogEntry.network).not.toContain('Ethernet')
  })

  it('mantém o protocolo como candidato e a ligação sem verificação', () => {
    expect(catalogEntry.protocol).toBe(
      'SDCP v3 candidate (E1); model/firmware binding unverified',
    )
    expect(catalogEntry.protocol).toContain('unverified')
  })

  it('não infere protocolo a partir do Wi-Fi', () => {
    expect(catalogEntry.protocol).not.toContain('Wi-Fi')
    expect(catalogEntry.protocol).not.toContain('USB')
  })

  it('classifica a evidência como documentada e o protocolo como não verificado', () => {
    expect(catalogEntry.grade).toBe('documented')
    expect(catalogEntry.protocolGrade).toBe('unverified')
  })

  it('nunca afirma qualificação em hardware', () => {
    expect(catalogEntry.grade).not.toBe('hardware-qualified')
    expect(catalogEntry.protocolGrade).not.toBe('hardware-qualified')
  })

  it('usa um grau de evidência conhecido', () => {
    const grades: readonly EvidenceGrade[] = [
      'hardware-qualified',
      'documented',
      'spec-derived',
      'unverified',
    ]
    expect(grades).toContain(catalogEntry.grade)
    expect(grades).toContain(catalogEntry.protocolGrade)
  })

  it('não declara capacidade alguma para este modelo de resina', () => {
    expect(catalogEntry.capabilities).toEqual([])
  })

  it('não declara temperatura de nozzle ou mesa para um modelo de resina', () => {
    expect(catalogEntry.temperatures).toBeNull()
  })

  it('cita as fontes que sustentam os campos registrados', () => {
    expect(catalogEntry.sources).toEqual(EXPECTED_SOURCES)
  })

  it('aponta apenas para páginas oficiais do fabricante ou do fornecedor da placa', () => {
    for (const source of catalogEntry.sources) {
      expect(source.startsWith('https://')).toBe(true)
      const { hostname } = new URL(source)
      expect(
        ['www.elegoo.com', 'eu.elegoo.com', 'wiki.elegoo.com', 'github.com'],
        hostname,
      ).toContain(hostname)
    }
  })

  it('não cita o caminho de download do manual que saíram do ar', () => {
    // O manual oficial multilíngue V2 em download.elegoo.com responde 404 e
    // não pode sustentar um campo; o wiki da Elegoo cobre o mesmo material.
    for (const source of catalogEntry.sources)
      expect(source).not.toContain('download.elegoo.com')
  })
})
