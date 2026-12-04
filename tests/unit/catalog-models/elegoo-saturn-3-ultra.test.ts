// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/elegoo-saturn-3-ultra'
import type { FleetModel } from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

// Every expectation below is a literal taken from the Elegoo specification
// table, the Elegoo Saturn 3 Ultra wiki page and the Elegoo Saturn 3 Ultra
// user manual. The record is not compared against itself or against another
// catalog file, so a wrong value cannot be reproduced by the assertion.
const documentedEntry: FleetModel = catalogEntry

describe('Elegoo Saturn 3 Ultra catalog record', () => {
  it('names the model the way the manufacturer does', () => {
    expect(documentedEntry.brand).toBe('Elegoo')
    expect(documentedEntry.model).toBe('Saturn 3 Ultra')
    expect(documentedEntry.kind).toBe('resin')
  })

  it('keeps the published build volume, pixel size and light source', () => {
    expect(documentedEntry.specifications).toBe(
      '218.88 × 122.88 × 260 mm; 19 × 24 μm XY; COB + refractive light source, 405 nm',
    )
  })

  it('records connectivity as network hardware only', () => {
    expect(documentedEntry.network).toBe(
      'Wi-Fi reported by official product listing; USB',
    )
    expect(documentedEntry.network).toContain('Wi-Fi')
    expect(documentedEntry.network).toContain('USB')
  })

  it('claims no control protocol or port', () => {
    expect(documentedEntry.protocol).toBe('unverified; ports unverified')
    expect(documentedEntry.protocol).toContain('unverified')
    expect(documentedEntry.protocol).not.toMatch(/\d/)
    expect(documentedEntry.network).not.toMatch(/\d/)
  })

  it('grades the record as documented and the protocol as unverified', () => {
    expect(documentedEntry.grade).toBe('documented')
    expect(documentedEntry.protocolGrade).toBe('unverified')
    expect(documentedEntry.grade).not.toBe('hardware-qualified')
    expect(documentedEntry.protocolGrade).not.toBe('hardware-qualified')
  })

  it('cites official Elegoo sources only', () => {
    expect(documentedEntry.sources.length).toBeGreaterThanOrEqual(3)
    for (const source of documentedEntry.sources) {
      expect(source.startsWith('https://')).toBe(true)
      expect(new URL(source).hostname.endsWith('.elegoo.com')).toBe(true)
    }
    expect(documentedEntry.sources).toContain(
      'https://www.elegoo.com/products/elegoo-saturn-3-ultra-resin-3d-printer-12k',
    )
    expect(documentedEntry.sources).toContain(
      'https://wiki.elegoo.com/en/saturn/saturn-3-ultra',
    )
    expect(documentedEntry.sources).toContain(
      'https://download.elegoo.com/04%20LCD%20Printer/16%20Saturn%203%20Ultra/English/Saturn%203%20Ultra%20-%20User%20Manual-20260903-V1.pdf',
    )
  })

  it('claims no capability and no temperature for a resin printer', () => {
    expect(documentedEntry.capabilities).toEqual([])
    expect(documentedEntry.temperatures).toBeNull()
  })
})
