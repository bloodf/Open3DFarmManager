// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest'

import type { FleetModel } from '../../../apps/farm/app/utils/compatibility/fleet-catalog'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-saturn-4-ultra-16k'

// The exported record must stay assignable to the public catalog shape.
const entry: FleetModel = catalogEntry

describe('Elegoo Saturn 4 Ultra 16K catalog entry', () => {
  it('identifies the model exactly', () => {
    expect(entry.brand).toBe('Elegoo')
    expect(entry.model).toBe('Saturn 4 Ultra 16K')
    expect(entry.kind).toBe('resin')
  })

  it('records the manufacturer specification', () => {
    expect(entry.specifications).toBe(
      '211.68 × 118.37 × 220 mm; 14 × 19 μm XY; 16K mono LCD, COB + Fresnel collimating lens',
    )
  })

  it('records connectivity and protocol evidence without claiming a port', () => {
    expect(entry.network).toBe('Wi-Fi; USB')
    expect(entry.protocol).toBe(
      'SDCP v3 candidate (E1); model/firmware binding unverified',
    )
  })

  it('keeps both grades conservative and unqualified', () => {
    expect(entry.grade).toBe('documented')
    expect(entry.protocolGrade).toBe('unverified')
    expect(entry.grade).not.toBe('hardware-qualified')
    expect(entry.protocolGrade).not.toBe('hardware-qualified')
  })

  it('claims no capability for an unqualified resin model', () => {
    expect(entry.capabilities).toEqual([])
  })

  it('has no nozzle or bed temperature', () => {
    expect(entry.temperatures).toBeNull()
  })

  it('cites the official sources for the asserted facts', () => {
    expect(entry.sources).toEqual([
      'https://www.elegoo.com/products/saturn-4-ultra-16k-10inch-monochrome-lcd-resin-3d-printer',
      'https://www.elegoo.com/blogs/news/elegoo-unveils-saturn-4-ultra-16k-a-major-leap-in-accuracy-and-user-experience',
      'https://wiki.elegoo.com/en/saturn/saturn-4-ultra-16k',
      'https://wiki.elegoo.com/en/saturn/saturn-4-ultra-16k/wifi-connection',
      'https://wiki.elegoo.com/en/saturn/saturn-4-ultra-16k-camera-ribbon-cables-replacement',
      'https://www.elegoo.com/en-gb/blogs/3d-printer-user-guide/saturn-4-series-frequently-asked-questions',
      'https://www.elegoo.com/pages/download',
      'https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0/blob/main/SDCP%28Smart%20Device%20Control%20Protocol%29_V3.0.0_EN.md',
    ])
  })

  it('keeps every source an absolute https URL without duplicates', () => {
    for (const source of entry.sources) {
      expect(source).toMatch(/^https:\/\/\S+$/)
    }
    expect(new Set(entry.sources).size).toBe(entry.sources.length)
  })
})
