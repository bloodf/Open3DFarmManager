import { describe, expect, it } from 'vitest'
import {
  normHex,
  selectionForSlot,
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
})
