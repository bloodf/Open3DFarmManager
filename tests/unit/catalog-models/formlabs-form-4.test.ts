import { describe, expect, it } from 'vitest'
import type { FleetModel } from '../../../apps/farm/app/utils/compatibility/fleet-catalog'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/formlabs-form-4'

describe('Formlabs Form 4 catalog record', () => {
  it('identifies the model as a Formlabs resin printer', () => {
    const entry: FleetModel = catalogEntry
    expect(entry.brand).toBe('Formlabs')
    expect(entry.model).toBe('Form 4')
    expect(entry.kind).toBe('resin')
  })

  it('records the manufacturer specifications', () => {
    expect(catalogEntry.specifications).toBe(
      '200 × 125 × 210 mm; 50 μm pixels; LED backlight/LPU',
    )
  })

  it('records connectivity without claiming a local control API', () => {
    expect(catalogEntry.network).toBe('Wi-Fi and Ethernet')
    expect(catalogEntry.network).not.toMatch(/status|control|command/i)
  })

  it('keeps the printer protocol unverified', () => {
    expect(catalogEntry.protocol).toBe(
      'PreForm Local API (F1); direct printer wire protocol/ports unverified',
    )
    expect(catalogEntry.protocolGrade).toBe('unverified')
  })

  it('grades the model as documented without hardware qualification', () => {
    expect(catalogEntry.grade).toBe('documented')
    expect(catalogEntry.grade).not.toBe('hardware-qualified')
    expect(catalogEntry.temperatures).toBeNull()
  })

  it('claims no capability for this model', () => {
    expect(catalogEntry.capabilities).toEqual([])
  })

  it('cites the official Formlabs evidence for the model', () => {
    expect(catalogEntry.sources).toEqual([
      'https://formlabs.com/products/form-4/',
      'https://formlabs.com/support/Connecting-Formlabs-SLA-printers/',
      'https://formlabs.com/support/What-is-the-Formlabs-Developer-Platform/',
      'https://formlabs.com/3d-printers/form-studio-1/',
      'https://developer.formlabs.com/api-reference/',
    ])
  })

  it('cites no source outside the official Formlabs domains', () => {
    for (const source of catalogEntry.sources) {
      expect(source).toMatch(
        /^https:\/\/(www\.)?(formlabs\.com|developer\.formlabs\.com)\//,
      )
    }
  })
})
