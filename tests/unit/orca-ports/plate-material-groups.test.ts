import { describe, expect, it } from 'vitest'
import {
  checkGroup,
  groupSlots,
  matchSpools,
  type PlateSlot,
  type PlateSpool,
} from '../../../packages/shared/src/orca-spooler/plate-material-groups'

const slot: PlateSlot = {
  n: 1,
  grams: 100,
  preset: 'PLA',
  vendor: 'Generic',
  material: 'PLA',
  colour: '#000000',
}
const spool = (
  id: number,
  weight: number,
  material = 'PLA',
  color = '000000',
): PlateSpool => ({
  id,
  remaining_weight: weight,
  filament: { name: 'Basic', material, color_hex: color },
})

describe('Spooler plate material groups', () => {
  it('prefers exact colour before exact material and preserves spool identities', () => {
    expect(
      matchSpools(slot, [
        spool(1, 10, 'PLA', '000002'),
        spool(2, 20, 'PLA Matte'),
        spool(3, 30, 'PLA'),
      ]).map((s) => s.id),
    ).toEqual([3])
    expect(
      matchSpools(slot, [spool(1, 10, 'PLA Matte'), spool(2, 20, 'PLA+')]).map(
        (s) => s.id,
      ),
    ).toEqual([1, 2])
  })
  it('rejects archived, unknown weight, wrong vendor, support and invalid colours', () => {
    expect(
      matchSpools({ ...slot, vendor: 'Acme' }, [
        { ...spool(1, 5), archived: true },
        { ...spool(2, 5), remaining_weight: null },
        {
          ...spool(3, 5),
          filament: {
            name: 'Support',
            material: 'PLA',
            color_hex: '000000',
            vendor: { name: 'Acme' },
          },
        },
        {
          ...spool(4, 5),
          filament: {
            material: 'PLA',
            color_hex: 'bad',
            vendor: { name: 'Acme' },
          },
        },
        spool(5, 5),
      ]),
    ).toEqual([])
    expect(
      matchSpools(slot, [
        spool(6, 0, 'PLA', '280000'),
        spool(7, 0, 'PLA', '290000'),
      ]).map((s) => s.id),
    ).toEqual([6])
  })
  it('uses subtype only to break a tie', () => {
    const spools = [
      {
        ...spool(1, 20),
        filament: { ...spool(1, 20).filament, name: 'Matte Black' },
      },
      spool(2, 30),
    ]
    expect(
      matchSpools({ ...slot, sub_type: 'Matte_Black' }, spools).map(
        (s) => s.id,
      ),
    ).toEqual([1])
    expect(
      matchSpools({ ...slot, sub_type: 'missing' }, spools).map((s) => s.id),
    ).toEqual([1, 2])
  })
  it('pools unused matching slots and omits groups without usage', () => {
    const groups = groupSlots([
      slot,
      { ...slot, n: 2, grams: 0 },
      { ...slot, n: 3, grams: -1, colour: 'ffffff' },
    ])
    expect(groups).toEqual([{ slot, pool: 2, used: [slot] }])
  })
  it('reports supply states at margin boundaries and unknown supply', () => {
    const group = groupSlots([slot])[0]!
    expect(checkGroup(group, [], 10)).toMatchObject({
      status: 'unknown',
      ids: [],
      need: 100,
    })
    expect(checkGroup(group, [spool(1, 111)], 10)).toMatchObject({
      status: 'ok',
      have: 111,
      worst: 111,
    })
    expect(checkGroup(group, [spool(1, 111), spool(2, 99)], 10)).toMatchObject({
      status: 'mixed',
      have: 111,
      worst: 99,
      ids: [1, 2],
    })
    expect(checkGroup(group, [spool(1, 100)], 10)).toMatchObject({
      status: 'barely',
    })
    expect(checkGroup(group, [spool(1, 99)], 10)).toMatchObject({
      status: 'short',
    })
  })
})
