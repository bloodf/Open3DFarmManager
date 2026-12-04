import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-mars-4-ultra'
import type {
  EvidenceGrade,
  FleetModel,
} from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

const PRODUCT_PAGE =
  'https://www.elegoo.com/products/elegoo-mars-4-ultra-msla-resin-3d-printer-with-9k-mono-lcd'
const WIKI_SPEC = 'https://wiki.elegoo.com/en/mars/spec'
const USER_MANUAL =
  'https://elegoo-downloads.oss-us-west-1.aliyuncs.com/download.elegoo.com/04%20LCD%20Printer/18%20Mars%204%20Ultra/English/Mars%204%20Ultra%20-%20User%20Manual-EN-20260903-V1.pdf'

describe('catálogo Elegoo Mars 4 Ultra', () => {
  it('identifica marca, modelo e tipo de impressora', () => {
    expect(catalogEntry.brand).toBe('Elegoo')
    expect(catalogEntry.model).toBe('Mars 4 Ultra')
    expect(catalogEntry.kind).toBe('resin')
  })

  it('registra as especificações publicadas pelo fabricante', () => {
    expect(catalogEntry.specifications).toBe(
      '153.36 × 77.76 × 165 mm; 18 μm XY; COB + Fresnel collimating lens, 405 nm',
    )
  })

  it('descreve a rede como o fabricante documenta', () => {
    expect(catalogEntry.network).toBe('Wi-Fi; USB')
  })

  it('mantém o protocolo sem porta confirmada', () => {
    expect(catalogEntry.protocol).toBe(
      'unverified; no official printer-side protocol/port found',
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
    expect(catalogEntry.sources).toEqual([PRODUCT_PAGE, WIKI_SPEC, USER_MANUAL])
  })

  it('aponta apenas para páginas e arquivos oficiais do fabricante', () => {
    for (const source of catalogEntry.sources) {
      expect(source.startsWith('https://')).toBe(true)
      expect(new URL(source).hostname).toMatch(
        /^(www\.|wiki\.)?elegoo\.com$|^elegoo-downloads\.oss-us-west-1\.aliyuncs\.com$/,
      )
    }
  })

  it('não cita o link de manual antigo que responde 404', () => {
    // O manual vigente é servido pela CDN da ELEGOO, mas o link antigo no host
    // `download.elegoo.com` não existe mais para este modelo.
    const legacyManual =
      'https://download.elegoo.com/04%20LCD%20Printer/18%20Mars%204%20Ultra/'
    for (const source of catalogEntry.sources) {
      expect(source.startsWith(legacyManual)).toBe(false)
    }
  })

  it('não infere protocolo nem porta a partir do Wi-Fi', () => {
    expect(catalogEntry.protocol).not.toContain('SDCP')
    expect(catalogEntry.protocol).not.toMatch(/\b\d{4,5}\b/)
    expect(catalogEntry.network).not.toMatch(/\b\d{4,5}\b/)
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
      'Elegoo Mars 4 Ultra',
    ])
  })
})
