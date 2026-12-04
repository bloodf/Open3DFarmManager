import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/anycubic-mono-4-ultra'
import type { FleetModel } from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

/**
 * Literal expectations transcribed from the vendor sources listed in
 * `catalogEntry.sources`. The official manuals are image-only PDFs; the values
 * below were read from the rendered pages:
 *
 * - "Photon Mono 4 Ultra User Manual", page 7 "Technical Specification":
 *   build volume 153.4 mm(L) x 87 mm(W) x 165 mm(H); LCD screen "7 inch 10K";
 *   light source "COB light"; XY resolution 9024*5120; connectivity
 *   "USB Drive, WLAN"; WLAN frequency range "2.4 G (2.400~2.4835 GHz)".
 * - "Anycubic Photon Workshop" manual, page 40: "Remote Print" sends the
 *   sliced file to the printer and the job is remotely controlled by
 *   Anycubic Photon Workshop or the app.
 */
describe('Anycubic Photon Mono 4 Ultra catalog record', () => {
  it('exposes the record through the public fleet model shape', () => {
    const entry: FleetModel = catalogEntry
    expect(entry.model).toBe('Photon Mono 4 Ultra')
  })

  it('keeps the fleet identity used by the rest of the catalog', () => {
    expect(catalogEntry.brand).toBe('Anycubic')
    expect(catalogEntry.model).toBe('Photon Mono 4 Ultra')
    expect(catalogEntry.kind).toBe('resin')
  })

  it('records the vendor-documented specifications', () => {
    expect(catalogEntry.specifications).toBe(
      '153.4 × 87 × 165 mm; 17 × 17 μm XY (7-inch 10K LCD, 9024 × 5120 px); COB light',
    )
    expect(catalogEntry.network).toBe(
      'Wi-Fi 2.4 GHz (2.400-2.4835 GHz); USB drive',
    )
    expect(catalogEntry.temperatures).toBeNull()
  })

  it('states the documented protocol workflow without claiming a control path', () => {
    expect(catalogEntry.protocol).toBe(
      'Anycubic Photon Workshop preset for this model and Remote Print workflow documented; wire protocol/ports unverified',
    )
    expect(catalogEntry.protocol).toContain('wire protocol/ports unverified')
  })

  it('grades the evidence without promoting it to hardware', () => {
    expect(catalogEntry.grade).toBe('documented')
    expect(catalogEntry.protocolGrade).toBe('unverified')
    expect(catalogEntry.grade).not.toBe('hardware-qualified')
    expect(catalogEntry.protocolGrade).not.toBe('hardware-qualified')
  })

  it('claims no capability for an unqualified resin model', () => {
    expect(catalogEntry.capabilities).toEqual([])
    for (const capability of catalogEntry.capabilities) {
      expect(capability.grade).not.toBe('hardware-qualified')
      expect(capability.sources.length).toBeGreaterThan(0)
    }
  })

  it('cites the official vendor manuals that substantiate the record', () => {
    expect(catalogEntry.sources).toEqual([
      'https://wiki.anycubic.com/mono-4-ultra/photon_mono_4_ultra-en-v0.0.2.pdf',
      'https://wiki.anycubic.com/photon-p1/%E5%88%87%E7%89%87%E8%BD%AF%E4%BB%B6/Anycubic%20Photon%20Workshop-EN-V1.0.0.pdf',
    ])
    for (const source of catalogEntry.sources) {
      expect(source).toMatch(/^https:\/\/wiki\.anycubic\.com\//)
    }
  })
})
