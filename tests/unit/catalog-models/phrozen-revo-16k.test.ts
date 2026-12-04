import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/phrozen-revo-16k'
import type { FleetModel } from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

describe('catálogo Phrozen Sonic Mighty Revo 16K', () => {
  it('mantém a identidade exata do modelo', () => {
    expect(catalogEntry.brand).toBe('Phrozen')
    expect(catalogEntry.model).toBe('Sonic Mighty Revo 16K')
    expect(catalogEntry.kind).toBe('resin')
  })

  it('registra as especificações conferidas nas páginas oficiais', () => {
    expect(catalogEntry.specifications).toBe(
      '211.68 × 118.37 × 235 mm; 14 × 19 μm XY (16K); 405 nm COB + Fresnel lens',
    )
    // Impressora de resina não tem bico nem mesa com temperatura declarada.
    expect(catalogEntry.temperatures).toBeNull()
  })

  it('lista as interfaces documentadas sem prometer controle pela rede', () => {
    expect(catalogEntry.network).toBe('USB, Wi-Fi, Ethernet')
    // Wi-Fi e Ethernet são interfaces de rede, não um protocolo de controle.
    expect(catalogEntry.protocol).toBe(
      'unverified; no official printer-side protocol/port found',
    )
  })

  it('preserva a incerteza do protocolo e não qualifica hardware', () => {
    expect(catalogEntry.grade).toBe('documented')
    expect(catalogEntry.protocolGrade).toBe('unverified')
    expect(
      new Set([catalogEntry.grade, catalogEntry.protocolGrade]),
    ).not.toContain('hardware-qualified')
  })

  it('não declara nenhuma capacidade para uma resina sem qualificação', () => {
    expect(catalogEntry.capabilities).toEqual([])
  })

  it('aponta apenas para páginas oficiais do fabricante', () => {
    expect(catalogEntry.sources).toEqual([
      'https://info.phrozen3d.com/en-hk/pages/mighty-revo-16k',
      'https://us.phrozen3d.com/pages/mighty-revo-16k',
    ])
    for (const source of catalogEntry.sources) {
      const url = new URL(source)
      expect(url.protocol).toBe('https:')
      expect(
        url.hostname === 'phrozen3d.com' ||
          url.hostname.endsWith('.phrozen3d.com'),
      ).toBe(true)
    }
  })

  it('continua tipado como registro do catálogo da frota', () => {
    const entry: FleetModel = catalogEntry
    expect(entry.model).toBe('Sonic Mighty Revo 16K')
  })
})
