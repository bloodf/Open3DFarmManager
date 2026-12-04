import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/phrozen-mighty-8k'
import type {
  EvidenceGrade,
  FleetModel,
} from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

const PRODUCT_PAGE = 'https://us.phrozen3d.com/products/sonic-mighty-8k'
const FILE_IMPORT_GUIDE =
  'https://helpcenter.phrozen3d.com/hc/en-us/articles/13080783999769--Sonic-Mighty-8K-Internet-Connection-File-Import'
const CONNECTION_TABLE =
  'https://helpcenter.phrozen3d.com/hc/en-us/articles/6318209436441-Comparing-Connection-Methods-WiFi-USB-and-Ethernet'

describe('catálogo Phrozen Sonic Mighty 8K', () => {
  it('identifica marca, modelo e tipo de impressora', () => {
    expect(catalogEntry.brand).toBe('Phrozen')
    expect(catalogEntry.model).toBe('Sonic Mighty 8K')
    expect(catalogEntry.kind).toBe('resin')
  })

  it('registra as especificações da ficha oficial do fabricante', () => {
    expect(catalogEntry.specifications).toBe(
      '218 × 123 × 235 mm; 28 μm XY; Linear Projection LED',
    )
  })

  it('descreve a rede como o fabricante documenta', () => {
    expect(catalogEntry.network).toBe('Wi-Fi adapter, Ethernet, USB drive')
  })

  it('mantém o protocolo sem porta confirmada', () => {
    expect(catalogEntry.protocol).toBe(
      'Network file transfer via Sharing Network; wire protocol/ports unverified',
    )
    expect(catalogEntry.protocol).toContain('unverified')
  })

  it('não declara temperatura de nozzle ou mesa para um modelo de resina', () => {
    expect(catalogEntry.temperatures).toBeNull()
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

  it('cita as três fontes oficiais que sustentam os campos registrados', () => {
    expect(catalogEntry.sources).toEqual([
      PRODUCT_PAGE,
      FILE_IMPORT_GUIDE,
      CONNECTION_TABLE,
    ])
  })

  it('aponta apenas para páginas oficiais do fabricante', () => {
    for (const source of catalogEntry.sources) {
      expect(source.startsWith('https://')).toBe(true)
      expect(new URL(source).hostname).toMatch(
        /^(us\.|helpcenter\.)?phrozen3d\.com$/,
      )
    }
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
      'Phrozen Sonic Mighty 8K',
    ])
  })
})
