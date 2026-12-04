import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/formlabs-form-4l'
import type { FleetModel } from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

describe('catálogo Formlabs Form 4L', () => {
  it('identifica o modelo Formlabs Form 4L como resina', () => {
    // A atribuição tipada prova que o registro segue a forma pública.
    const entry: FleetModel = catalogEntry

    expect(entry.brand).toBe('Formlabs')
    expect(entry.model).toBe('Form 4L')
    expect(entry.kind).toBe('resin')
  })

  it('mantém as especificações verificadas na tabela oficial do fabricante', () => {
    expect(catalogEntry.specifications).toBe(
      '353 × 196 × 350 mm (24,2 L); pixels de 46 μm; iluminação LED de 405 nm com LPU 4L',
    )
    // Resina não tem temperatura de bico e de mesa.
    expect(catalogEntry.temperatures).toBeNull()
  })

  it('registra a conectividade oficial da impressora', () => {
    expect(catalogEntry.network).toBe(
      'Wi-Fi (2,4 e 5 GHz; IEEE 802.11 b/g/n/ac, WPA/WPA2); Ethernet (1000 Mbit); USB-C 2.0',
    )
  })

  it('mantém o protocolo do host sem qualificar o transporte da impressora', () => {
    expect(catalogEntry.protocol).toBe(
      'PreForm Local API (F1); HTTP no host PreForm, porta 44388 por padrão; protocolo e portas diretos da impressora não verificados',
    )
    expect(catalogEntry.protocolGrade).toBe('unverified')
  })

  it('exige fontes https que incluam a tabela de especificações oficial', () => {
    expect(catalogEntry.sources).toEqual([
      'https://formlabs.com/global/3d-printers/resin/tech-specs/',
      'https://formlabs.com/global/3d-printers/form-4l/',
      'https://formlabs.com/support/Connecting-Formlabs-SLA-printers/',
      'https://formlabs.com/support/What-is-the-Formlabs-Developer-Platform/',
      'https://developer.formlabs.com/api-reference/',
    ])
    for (const source of catalogEntry.sources) {
      expect(source.startsWith('https://')).toBe(true)
    }
    expect(catalogEntry.sources).toContain(
      'https://formlabs.com/global/3d-printers/resin/tech-specs/',
    )
  })

  it('não publica capacidade de hardware para um modelo sem qualificação em impressora', () => {
    expect(catalogEntry.capabilities).toEqual([])
    expect(catalogEntry.grade).toBe('documented')
    expect(catalogEntry.grade).not.toBe('hardware-qualified')
  })
})
