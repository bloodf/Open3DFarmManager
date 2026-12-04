import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/phrozen-mini-8k-s'
import type { FleetModel } from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

// O registro precisa continuar publicamente compatível com o tipo do catálogo.
const entry: FleetModel = catalogEntry

describe('catálogo Phrozen Sonic Mini 8K S', () => {
  it('registra a identidade do modelo', () => {
    expect(entry.brand).toBe('Phrozen')
    expect(entry.model).toBe('Sonic Mini 8K S')
    expect(entry.kind).toBe('resin')
  })

  it('mantém as especificações publicadas e o conflito de volume visível', () => {
    expect(entry.specifications).toBe(
      '165 × 72 × 170 mm; 22 μm XY; Linear Projection LED; the same official page also states 165 × 72 × 180 mm',
    )
    // A página oficial do fabricante se contradiz no volume: a tabela do
    // modelo dá 170 mm e a lista de especificações da mesma página dá 180 mm.
    // O registro precisa mostrar os dois números, não escolher um em silêncio.
    expect(entry.specifications).toContain('165 × 72 × 170 mm')
    expect(entry.specifications).toContain('165 × 72 × 180 mm')
    expect(entry.specifications).toContain('22 μm XY')
    expect(entry.specifications).toContain('Linear Projection LED')
  })

  it('declara somente unidade USB e nega a rede sem fio', () => {
    expect(entry.network).toBe(
      'USB drive only; no Wi-Fi or Ethernet listed for this model',
    )
    expect(entry.network).toContain(
      'no Wi-Fi or Ethernet listed for this model',
    )
  })

  it('não declara protocolo de rede para um modelo sem LAN', () => {
    expect(entry.protocol).toBe(
      'USB drive workflow; no LAN protocol applicable',
    )
    expect(entry.protocol).not.toMatch(/MQTT|HTTP|WebSocket/i)
  })

  it('mantém os graus de evidência conservadores', () => {
    // Nenhum contato com hardware: as especificações são publicadas pelo
    // fabricante e o protocolo vem da tabela de conectividade, não de captura.
    expect(entry.grade).toBe('documented')
    expect(entry.protocolGrade).toBe('spec-derived')
    expect(entry.grade).not.toBe('hardware-qualified')
    expect(entry.protocolGrade).not.toBe('hardware-qualified')
  })

  it('não qualifica nenhuma capacidade de driver', () => {
    expect(entry.capabilities).toEqual([])
  })

  it('não inventa temperaturas para uma resina sem bico ou mesa aquecida', () => {
    expect(entry.temperatures).toBeNull()
  })

  it('lista apenas fontes oficiais do fabricante', () => {
    expect(entry.sources).toEqual([
      'https://us.phrozen3d.com/products/sonic-mini-8k-s',
      'https://global.phrozen3d.com/products/sonic-mini-8k-s',
      'https://helpcenter.phrozen3d.com/hc/en-us/articles/6318209436441-Comparing-Connection-Methods-WiFi-USB-and-Ethernet',
    ])
    for (const source of entry.sources) {
      expect(source.startsWith('https://')).toBe(true)
      const host = new URL(source).hostname
      expect(
        host === 'phrozen3d.com' || host.endsWith('.phrozen3d.com'),
        `${source} não é uma fonte oficial do fabricante`,
      ).toBe(true)
    }
  })
})
