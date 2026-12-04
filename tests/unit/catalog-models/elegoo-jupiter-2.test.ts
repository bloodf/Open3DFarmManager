import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-jupiter-2'
import type { FleetModel } from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

const entry: FleetModel = catalogEntry

describe('Elegoo Jupiter 2 catalog record', () => {
  it('keeps the resin identity of the model', () => {
    expect(entry.brand).toBe('Elegoo')
    expect(entry.model).toBe('Jupiter 2')
    expect(entry.kind).toBe('resin')
  })

  it('states the maker published build, resolution and light source', () => {
    expect(entry.specifications).toBe(
      '302 × 162 × 300 mm; 20 × 26 μm XY; 16K mono LCD, COB + Fresnel',
    )
    expect(entry.network).toBe('Wi-Fi and USB')
    expect(entry.temperatures).toBeNull()
  })

  it('keeps the protocol unverified and claims no capability', () => {
    expect(entry.protocol).toBe(
      'unverified; no official printer-side protocol/port found',
    )
    expect(entry.protocolGrade).toBe('unverified')
    expect(entry.grade).toBe('documented')
    expect(entry.grade).not.toBe('hardware-qualified')
    expect(entry.protocolGrade).not.toBe('hardware-qualified')
    expect(entry.capabilities).toEqual([])
  })

  it('cites official ELEGOO sources for every stated fact', () => {
    expect(entry.sources).toEqual([
      'https://www.elegoo.com/products/elegoo-jupiter-2',
      'https://download.elegoo.com/04%20LCD%20Printer/25%20Jupiter%202/User%20Manual/Jupiter%202-User%20Manual-EN-20260903-V1.pdf',
      'https://wiki.elegoo.com/jupiter/jupiter-2',
      'https://wiki.elegoo.com/faq/jupiter-2',
      'https://wiki.elegoo.com/en/software/matrix/how-to-connect-an-lcd-printer-to-the-matrix-app',
    ])
    for (const source of entry.sources) {
      expect(source).toMatch(/^https:\/\/([a-z0-9-]+\.)*elegoo\.com\//)
    }
  })

  it('publishes only the catalog fields', () => {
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
