// Official manufacturer sources checked 2026-12-04:
// https://global.phrozen3d.com/products/sonic-mighty-revo
// https://helpcenter.phrozen3d.com/hc/en-us/articles/6369983852569-Firmware-downloads-and-release-notes
import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/phrozen-revo-14k'
import type {
  EvidenceGrade,
  FleetModel,
} from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

// The staged record must stay assignable to the public catalog shape.
const entry: FleetModel = catalogEntry

describe('catalog entry: Phrozen Sonic Mighty Revo 14K', () => {
  it('identifies the model and its kind', () => {
    expect(entry.brand).toBe('Phrozen')
    expect(entry.model).toBe('Sonic Mighty Revo 14K')
    expect(entry.kind).toBe('resin')
  })

  it('records the manufacturer build volume, resolution and light source', () => {
    expect(entry.specifications).toBe(
      '223 × 126 × 235 mm; 16.8 × 24.8 μm XY; Linear Projection LED',
    )
  })

  it('reports no heated chamber', () => {
    expect(entry.temperatures).toBeNull()
  })

  it('records only the connectivity the product page lists', () => {
    expect(entry.network).toBe('Wi-Fi, USB')
  })

  it('names the candidate protocol without qualifying the binding', () => {
    expect(entry.protocol).toBe(
      'SDCP v3 candidate; model/firmware binding unverified',
    )
    expect(entry.protocolGrade).toBe('unverified')
  })

  it('grades the model as documented by the manufacturer', () => {
    expect(entry.grade).toBe('documented')
  })

  it('publishes no capability for an unqualified resin model', () => {
    expect(entry.capabilities).toEqual([])
  })

  it('cites the manufacturer, workflow and protocol sources', () => {
    expect(entry.sources).toEqual([
      'https://global.phrozen3d.com/products/sonic-mighty-revo',
      'https://helpcenter.phrozen3d.com/hc/en-us/articles/6369983852569-Firmware-downloads-and-release-notes',
      'https://docs.chitubox.com/en-US/chitu-manager/latest/ui-and-features/management',
      'https://docs.chitubox.com/en-US/chitu-manager/latest/ui-and-features/network-sending',
      'https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0/blob/f977215761ee2e8c6d02ab06a68dc4d2b710a255/SDCP%28Smart%20Device%20Control%20Protocol%29_V3.0.0_EN.md',
    ])
  })

  it('claims no hardware qualification', () => {
    const grades: readonly EvidenceGrade[] = [entry.grade, entry.protocolGrade]
    expect(grades).toEqual(['documented', 'unverified'])
    expect(grades).not.toContain('hardware-qualified')
  })
})
