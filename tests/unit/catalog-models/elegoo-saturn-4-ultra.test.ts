import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-saturn-4-ultra'
import type { FleetModel } from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

// Expected values are literal. They are transcribed from Elegoo's own product
// pages and wiki, never derived from the module under test.
const EXPECTED_SOURCES = [
  'https://www.elegoo.com/products/saturn-4-ultra-12k-10inch-monochrome-lcd-resin-3d-printer',
  'https://www.elegoo.com/pages/elegoo-saturn-4-ultra',
  'https://www.elegoo.com/en-gb/blogs/3d-printer-user-guide/saturn-4-series-frequently-asked-questions',
  'https://wiki.elegoo.com/how-to-enable-remote-printing-via-network-connection',
  'https://wiki.elegoo.com/en/saturn/saturn-4-ultra-update-the-firmware-with-a-usb-flash-disk',
  'https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0/blob/main/SDCP%28Smart%20Device%20Control%20Protocol%29_V3.0.0_EN.md',
]

describe('Elegoo Saturn 4 Ultra catalog entry', () => {
  it('identifies the model exactly', () => {
    expect(catalogEntry.brand).toBe('Elegoo')
    expect(catalogEntry.model).toBe('Saturn 4 Ultra')
    expect(catalogEntry.kind).toBe('resin')
  })

  it('keeps the public FleetModel shape', () => {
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

  it('records the manufacturer specifications', () => {
    expect(catalogEntry.specifications).toBe(
      '218.88 × 122.88 × 220 mm; 19 × 24 μm XY; COB + Fresnel, 405 nm',
    )
  })

  it('is not confused with the Saturn 4 Ultra 16K sibling', () => {
    expect(catalogEntry.model).not.toBe('Saturn 4 Ultra 16K')
    expect(catalogEntry.specifications).toContain('19 × 24 μm')
    expect(catalogEntry.specifications).not.toContain('14 × 19 μm')
  })

  it('records the documented network interfaces without inventing Ethernet', () => {
    expect(catalogEntry.network).toBe('Wi-Fi; USB')
    expect(catalogEntry.network).not.toContain('Ethernet')
  })

  it('keeps the protocol a candidate and leaves the binding unverified', () => {
    expect(catalogEntry.protocol).toBe(
      'SDCP v3 candidate (E1); model/firmware binding unverified',
    )
    expect(catalogEntry.protocol).toContain('unverified')
  })

  it('grades the record as documented and never hardware-qualified', () => {
    expect(catalogEntry.grade).toBe('documented')
    expect(catalogEntry.protocolGrade).toBe('unverified')
    expect(catalogEntry.grade).not.toBe('hardware-qualified')
    expect(catalogEntry.protocolGrade).not.toBe('hardware-qualified')
  })

  it('claims no capability and no temperature for a resin printer', () => {
    expect(catalogEntry.capabilities).toEqual([])
    expect(catalogEntry.temperatures).toBeNull()
  })

  it('cites every source on an official manufacturer or board-vendor host', () => {
    expect(catalogEntry.sources).toHaveLength(EXPECTED_SOURCES.length)
    for (const source of EXPECTED_SOURCES)
      expect(catalogEntry.sources).toContain(source)
    for (const source of catalogEntry.sources) {
      const url = new URL(source)
      expect(url.protocol).toBe('https:')
      expect(['www.elegoo.com', 'wiki.elegoo.com', 'github.com']).toContain(
        url.hostname,
      )
    }
  })
})
