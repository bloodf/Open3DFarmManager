import { farmSlotViews } from '../../../apps/farm/app/utils/slot-spools.ts'
import { spoolInventoryStale } from '../../../apps/farm/app/utils/farm-view.ts'
import { describe, expect, it } from 'vitest'
import {
  spoolMatches,
  stockState,
} from '../../../apps/farm/app/utils/orca-stock-browser/stock.ts'

const spool = {
  spoolId: 12,
  name: 'Polymaker Black',
  material: 'PLA',
  location: 'Shelf B',
  colorHex: '111111',
  remainingGrams: 80,
  archived: false,
}
describe('Spooler inventory parity', () => {
  it('matches accents, missing letters, separated words and exact IDs', () => {
    expect(spoolMatches(spool, 'plmk blck')).toBe(true)
    expect(spoolMatches(spool, 'shelf-b')).toBe(true)
    expect(spoolMatches({ ...spool, name: 'Azul' }, 'azúl')).toBe(true)
    expect(spoolMatches(spool, '#12')).toBe(true)
    expect(spoolMatches(spool, '13')).toBe(false)
    expect(spoolMatches(spool, 'shelf a')).toBe(false)
    expect(spoolMatches({ ...spool, spoolId: undefined }, '12')).toBe(false)
  })
  it('keeps unknown weight distinct from empty', () => {
    expect([
      stockState(null),
      stockState(Number.NaN),
      stockState(-1),
      stockState(0),
      stockState(1),
    ]).toEqual(['unknown', 'unknown', 'empty', 'empty', 'available'])
  })
})

it('keeps stale inventory and unknown live slots distinct from empty stock', () => {
  const item = {
    agentId: 'a',
    inventory: { observedAt: 0, stale: false, total: 0, spools: [] },
    received: { wall: 0, mono: 0 },
    historical: false,
  }
  expect(spoolInventoryStale(item, { wall: 0, mono: 29999 })).toBe(false)
  expect(spoolInventoryStale(item, { wall: 0, mono: 30000 })).toBe(true)
  expect(
    spoolInventoryStale({ ...item, historical: true }, { wall: 0, mono: 1 }),
  ).toBe(true)
  expect(farmSlotViews(undefined)).toBeUndefined()
  expect(
    farmSlotViews(undefined, undefined, [{ slot: '0:0', spoolId: 12 }])?.[0],
  ).toMatchObject({ label: 'ACE 1', level: { kind: 'unknown' }, low: false })
})
