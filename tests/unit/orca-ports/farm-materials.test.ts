import { describe, expect, it } from 'vitest'
import {
  normHex,
  selectionForSlot,
  pickerSpools,
  selectionChange,
} from '../../../apps/farm/app/utils/orca-farm-materials/selection.ts'
import { farmSlotViews } from '../../../apps/farm/app/utils/slot-spools.ts'

describe('Orca materials parity', () => {
  it('normalizes source picker colors', () => {
    expect(normHex(' C12E1Fff ')).toBe('#c12e1f')
    expect(normHex('not a color')).toBe('')
  })
  it('matches exact slots and exposes missing, unavailable and conflicting selections', () => {
    const selected = { slot: 'ams:0:1', spoolId: 12, material: 'PLA' }
    expect(selectionForSlot('ams:0:1', [selected])).toEqual({
      kind: 'selected',
      spool: selected,
    })
    expect(selectionForSlot('ams:0:0', [selected])).toEqual({ kind: 'empty' })
    expect(
      selectionForSlot('ams:0:1', [{ slot: 'ams:0:1', spoolId: 13 }]),
    ).toEqual({ kind: 'unavailable', id: 13 })
    expect(
      selectionForSlot('ams:0:1', [selected, { ...selected, spoolId: 13 }]),
    ).toEqual({ kind: 'conflict' })
  })
  it('retains existing slot labels and missing-color display data', () => {
    expect(
      farmSlotViews(undefined, undefined, [
        { slot: 'ams:0:1', spoolId: 12, material: 'PLA' },
      ])?.[0],
    ).toMatchObject({ label: 'AMS 1, bandeja 2', material: 'PLA', color: null })
  })
  it('orders greys light to dark before hues and missing colors', () => {
    const base = {
      name: null,
      material: null,
      remainingGrams: null,
      location: null,
      archived: false,
    }
    expect(
      pickerSpools([
        { ...base, spoolId: 1, colorHex: '0000ff' },
        { ...base, spoolId: 2, colorHex: '222222' },
        { ...base, spoolId: 3, colorHex: 'ffffff' },
        { ...base, spoolId: 4, colorHex: 'ff0000' },
        { ...base, spoolId: 5, colorHex: null },
      ]).map((s) => s.spoolId),
    ).toEqual([3, 2, 4, 1, 5])
  })
  it('orders matching colors by remaining weight and rejects unavailable or conflicting choices', () => {
    const base = {
      name: null,
      material: 'PLA',
      colorHex: 'ff0000',
      remainingGrams: 100,
      location: null,
      archived: false,
    }
    const options = pickerSpools([
      { ...base, spoolId: 8 },
      { ...base, spoolId: 2, remainingGrams: 500 },
      { ...base, spoolId: 3, archived: true },
      { ...base, spoolId: 4, colorHex: null, remainingGrams: null },
    ])
    expect(options.map((s) => s.spoolId)).toEqual([2, 8, 4])
    expect(selectionChange('a', '2', {}, options)).toEqual({
      kind: 'ok',
      assignments: { a: 2 },
    })
    expect(selectionChange('a', '', { a: 2 }, options)).toEqual({
      kind: 'ok',
      assignments: {},
    })
    expect(selectionChange('a', '3', {}, options)).toEqual({ kind: 'invalid' })
    expect(selectionChange('a', '2', { b: 2 }, options)).toEqual({
      kind: 'invalid',
    })
  })
})
