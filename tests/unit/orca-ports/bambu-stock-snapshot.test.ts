import { describe, expect, it } from 'vitest'
import { mapBambuStockSnapshot } from '../../../packages/shared/src/orca-spooler/bambu-stock-snapshot'

describe('Bambu stock snapshots', () => {
  it('maps identity, grams, color, location and unknown fields', () => {
    const source = {
      id: 42,
      netWeight: 250,
      totalNetWeight: 1000,
      color: '#abcdef80',
      filamentType: ' PLA ',
      filamentName: ' Basic ',
      filamentId: 'F1',
      filamentVendor: ' Vendor ',
      RFID: ' 0012300 ',
      status: 'ARCHIVED',
      inPrinter: true,
      deviceName: ' P1 ',
      amsId: 0,
      slotId: 0,
      future: { x: 1 },
    }
    expect(mapBambuStockSnapshot(source)).toEqual({
      id: 42,
      remaining_weight: 250,
      initial_weight: 1000,
      used_weight: 750,
      archived: true,
      location: 'P1 AMS 0 slot 0',
      tags: ['0012300'],
      filament: {
        id: 'F1|ABCDEF',
        name: 'Basic',
        material: 'PLA',
        color_hex: 'ABCDEF',
        diameter: 1.75,
        vendor: { name: 'Vendor' },
        weight: 1000,
      },
      ams: { printer: 'P1', unit: 0, slot: 0 },
      source,
    })
  })
  it('rejects missing, nonnumeric, boolean and nonfinite remaining weight', () => {
    for (const netWeight of [
      undefined,
      null,
      '1',
      true,
      NaN,
      Infinity,
      -Infinity,
    ])
      expect(mapBambuStockSnapshot({ netWeight })).toBeNull()
  })
  it('retains zero and negative grams, ignores invalid totals and uses first fallback color', () => {
    const source = {
      netWeight: 0,
      totalNetWeight: -1,
      colors: ['##aabbccdd', 'FFFFFF'],
      filamentType: ' PETG ',
      RFID: '000',
    }
    expect(mapBambuStockSnapshot(source)).toEqual({
      id: null,
      remaining_weight: 0,
      archived: false,
      location: null,
      tags: [],
      filament: {
        id: 'PETG|AABBCC',
        name: 'PETG',
        material: 'PETG',
        color_hex: 'AABBCC',
        diameter: 1.75,
        vendor: { name: '' },
      },
      source,
    })
    expect(
      mapBambuStockSnapshot({ netWeight: -1, totalNetWeight: 1 })?.used_weight,
    ).toBe(2)
    expect(
      mapBambuStockSnapshot({ netWeight: 2, totalNetWeight: 1 })?.used_weight,
    ).toBe(0)
    expect(
      mapBambuStockSnapshot({
        netWeight: 0,
        totalNetWeight: true,
        color: 'invalid',
        colors: ['FFFFFF'],
      })?.filament,
    ).toEqual({
      id: '|',
      name: '',
      material: '',
      color_hex: '',
      diameter: 1.75,
      vendor: { name: '' },
    })
  })
})
