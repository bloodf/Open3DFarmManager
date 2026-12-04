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

  it('does not claim temperature support', () => {
    expect(entry.temperatures).toBeNull()
  })

  it('records only the connectivity the product page lists', () => {
    expect(entry.network).toBe('Wi-Fi, USB')
  })

  it('keeps the wire protocol unverified', () => {
    expect(entry.protocol).toBe('Wire protocol/ports unverified')
    expect(entry.protocolGrade).toBe('unverified')
  })

  it('grades the model as documented by the manufacturer', () => {
    expect(entry.grade).toBe('documented')
  })

  it('publishes no capability for an unqualified resin model', () => {
    expect(entry.capabilities).toEqual([])
  })

  it('cites the manufacturer product page', () => {
    expect(entry.sources).toEqual([
      'https://global.phrozen3d.com/products/sonic-mighty-revo',
    ])
  })

  it('claims no hardware qualification', () => {
    const grades: readonly EvidenceGrade[] = [entry.grade, entry.protocolGrade]
    expect(grades).toEqual(['documented', 'unverified'])
    expect(grades).not.toContain('hardware-qualified')
  })
})
