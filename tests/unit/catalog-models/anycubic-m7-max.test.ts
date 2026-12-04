import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/anycubic-m7-max'
import type { FleetModel } from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

// Expected values are literal. They are transcribed from Anycubic's own product
// manual, product wiki and Photon Workshop user manual, never derived from the
// module under test.
const EXPECTED_SOURCES = [
  'https://wiki.anycubic.com/m7-max/%E8%AF%B4%E6%98%8E%E4%B9%A6/Photon%20Mono%20M7%20Max-EN.pdf',
  'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-mono-m7-max',
  'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-mono-m7-max/faq',
  'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-mono-m7-max/quick-start-guide',
  'https://wiki.anycubic.com/en/resin-3d-printer/anycubic-photon-mono-m7-max/device-cannot-connect-to-the-network',
  'https://wiki.anycubic.com/photon-p1/%E5%88%87%E7%89%87%E8%BD%AF%E4%BB%B6/Anycubic%20Photon%20Workshop-EN-V1.0.0.pdf',
]

describe('Anycubic Photon Mono M7 Max catalog entry', () => {
  it('identifies the model exactly', () => {
    expect(catalogEntry.brand).toBe('Anycubic')
    expect(catalogEntry.model).toBe('Photon Mono M7 Max')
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
      '297.5 × 164 × 300 mm; 45.6 × 45.9 μm XY (6480 × 3600); COB light + Fresnel lens, 13.6-inch 7K LCD',
    )
  })

  it('is not confused with the M7 Pro or the base M7', () => {
    expect(catalogEntry.model).not.toBe('Photon Mono M7 Pro')
    expect(catalogEntry.model).not.toBe('Photon Mono M7')
    expect(catalogEntry.specifications).toContain('297.5 × 164 × 300 mm')
    expect(catalogEntry.specifications).not.toContain('223.64')
    expect(catalogEntry.specifications).not.toContain('16.8')
  })

  it('is not confused with the Photon M3 Max that shares the 7K screen', () => {
    expect(catalogEntry.model).not.toBe('Photon M3 Max')
    expect(catalogEntry.specifications).toContain('COB light + Fresnel lens')
    expect(catalogEntry.specifications).not.toContain('parallel matrix')
  })

  it('records the documented network interfaces without inventing Ethernet', () => {
    expect(catalogEntry.network).toBe(
      'Wi-Fi 2.4 GHz (2.400-2.4835 GHz; AP, STA, AP+STA); USB drive',
    )
    expect(catalogEntry.network).not.toContain('Ethernet')
    expect(catalogEntry.network).not.toContain('2.4/5')
  })

  it('keeps the printer-side wire protocol unverified', () => {
    expect(catalogEntry.protocol).toBe(
      'Photon Workshop LAN entry shown (A1); USB drive workflow documented; LAN wire protocol/ports unverified',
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

  it('cites every source on an official manufacturer host', () => {
    expect(catalogEntry.sources).toHaveLength(EXPECTED_SOURCES.length)
    for (const source of EXPECTED_SOURCES)
      expect(catalogEntry.sources).toContain(source)
    for (const source of catalogEntry.sources) {
      const url = new URL(source)
      expect(url.protocol).toBe('https:')
      expect(url.hostname).toBe('wiki.anycubic.com')
    }
  })
})
