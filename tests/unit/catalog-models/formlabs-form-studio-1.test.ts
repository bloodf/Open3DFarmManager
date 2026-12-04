// Regressão do registro de catálogo do Formlabs Form Studio 1.
//
// Os valores esperados são literais transcritos das fontes oficiais do
// fabricante citadas no registro. A prova nunca deriva a expectativa da
// implementação: nenhum snapshot gerado a partir do próprio módulo.
import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/formlabs-form-studio-1'
import type { FleetModel } from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

const EXPECTED_SOURCES = [
  'https://formlabs.com/3d-printers/form-studio-1/',
  'https://formlabs.com/support/quick-start-guide-form-studio-1/',
  'https://developer.formlabs.com/api-reference/devices/',
]

describe('catálogo Formlabs Form Studio 1', () => {
  it('identifica marca, modelo e tecnologia', () => {
    expect(catalogEntry.brand).toBe('Formlabs')
    expect(catalogEntry.model).toBe('Form Studio 1')
    expect(catalogEntry.kind).toBe('resin')
  })

  it('publica a especificação do fabricante', () => {
    expect(catalogEntry.specifications).toBe(
      '200 × 125 × 235 mm; 35 μm pixels; 28-LED backlight',
    )
  })

  it('não confunde o modelo com os irmãos Form 4 e Form 4L', () => {
    expect(catalogEntry.model).not.toBe('Form 4')
    expect(catalogEntry.model).not.toBe('Form 4L')
    expect(catalogEntry.specifications).toContain('35 μm')
    expect(catalogEntry.specifications).not.toContain('50 μm')
  })

  it('lista apenas a conectividade publicada pelo fabricante', () => {
    expect(catalogEntry.network).toBe('Wi-Fi, Ethernet, USB-C')
  })

  it('mantém o protocolo sem cobertura de API local comprovada', () => {
    expect(catalogEntry.protocol).toBe(
      'PreForm workflow; model coverage in Local API and printer ports unverified',
    )
    expect(catalogEntry.protocol).toContain('unverified')
    expect(catalogEntry.protocolGrade).toBe('unverified')
  })

  it('classifica a evidência como documentada, nunca como qualificada em hardware', () => {
    expect(catalogEntry.grade).toBe('documented')
    expect(catalogEntry.grade).not.toBe('hardware-qualified')
    expect(catalogEntry.protocolGrade).not.toBe('hardware-qualified')
  })

  it('não declara capacidades de Driver para um modelo de resina', () => {
    expect(catalogEntry.capabilities).toEqual([])
  })

  it('não declara temperaturas de extrusão', () => {
    expect(catalogEntry.temperatures).toBeNull()
  })

  it('cita as fontes oficiais do fabricante', () => {
    expect(catalogEntry.sources).toHaveLength(EXPECTED_SOURCES.length)
    for (const source of EXPECTED_SOURCES)
      expect(catalogEntry.sources).toContain(source)
    for (const source of catalogEntry.sources) {
      const url = new URL(source)
      expect(url.protocol).toBe('https:')
      expect(['formlabs.com', 'developer.formlabs.com']).toContain(url.hostname)
    }
  })

  it('entrega exatamente os campos públicos do formato FleetModel', () => {
    const entry: FleetModel = catalogEntry
    expect(Object.keys(entry).sort()).toEqual([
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
})
