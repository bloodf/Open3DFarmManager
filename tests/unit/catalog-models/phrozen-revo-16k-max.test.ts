// Regressão do registro de catálogo do Phrozen Sonic Mighty Revo 16K MAX.
//
// Os valores esperados são literais transcritos das fontes oficiais do
// fabricante citadas no registro. A prova nunca deriva a expectativa da
// implementação: nenhum snapshot gerado a partir do próprio módulo.
import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/phrozen-revo-16k-max'
import type { FleetModel } from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

describe('catálogo Phrozen Sonic Mighty Revo 16K MAX', () => {
  it('identifica marca, modelo e tecnologia', () => {
    expect(catalogEntry.brand).toBe('Phrozen')
    expect(catalogEntry.model).toBe('Sonic Mighty Revo 16K MAX')
    expect(catalogEntry.kind).toBe('resin')
  })

  it('publica a especificação do fabricante', () => {
    expect(catalogEntry.specifications).toBe(
      '302.4 × 161.98 × 300 mm; 20 × 26 μm XY; 405 nm ParaLED Matrix 3.0',
    )
  })

  it('lista apenas a conectividade publicada pelo fabricante', () => {
    expect(catalogEntry.network).toBe('Wi-Fi, Ethernet, USB')
  })

  it('mantém o protocolo sem evidência de porta na impressora', () => {
    expect(catalogEntry.protocol).toBe(
      'Network file transfer; wire protocol/ports unverified',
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
    expect(catalogEntry.sources).toContain(
      'https://us.phrozen3d.com/products/sonic-revomax-lcd-3d-printer',
    )
    expect(catalogEntry.sources).toContain(
      'https://phrozen3d.com/en/products/sonic-mighty-revo-max',
    )
    expect(catalogEntry.sources).toContain(
      'https://helpcenter.phrozen3d.com/hc/en-us/articles/62991136236185-Sonic-Mighty-Revo-16K-MAX-Your-First-Print',
    )
    for (const source of catalogEntry.sources) {
      expect(source.startsWith('https://')).toBe(true)
      expect(source).toMatch(/^https:\/\/([a-z0-9-]+\.)*phrozen3d\.com\//)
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
