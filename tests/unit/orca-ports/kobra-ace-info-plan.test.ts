// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import { buildKobraAceInfoPlan } from '../../../packages/shared/src/orca-kobra/kobra-ace-info-plan.ts'

describe('Kobra ACE slot information plan', () => {
  it('matches the source payload and copies the color', () => {
    const color = [12, 34, 255]
    const result = buildKobraAceInfoPlan({
      boxId: 2,
      localSlot: 1,
      type: 'petg-cf',
      color,
    })
    color[0] = 99
    expect(result).toEqual({
      kind: 'plan',
      payload: {
        multi_color_box: [
          {
            id: 2,
            slots: [{ index: 1, type: 'PETG-CF', color: [12, 34, 255] }],
          },
        ],
      },
    })
  })

  it('preserves the holder and boundary channel values', () => {
    expect(
      buildKobraAceInfoPlan({
        boxId: -1,
        localSlot: 3,
        type: '',
        color: [0, 255, 0],
      }),
    ).toEqual({
      kind: 'plan',
      payload: {
        multi_color_box: [
          { id: -1, slots: [{ index: 3, type: '', color: [0, 255, 0] }] },
        ],
      },
    })
  })

  it('refuses malformed and out-of-bounds inputs explicitly', () => {
    const base = { boxId: 0, localSlot: 0, type: 'PLA', color: [0, 1, 2] }
    expect(buildKobraAceInfoPlan({ ...base, boxId: 4 })).toEqual({
      kind: 'refused',
      reason: 'invalid-box-id',
    })
    expect(buildKobraAceInfoPlan({ ...base, boxId: '0' })).toEqual({
      kind: 'refused',
      reason: 'invalid-box-id',
    })
    expect(buildKobraAceInfoPlan({ ...base, localSlot: -1 })).toEqual({
      kind: 'refused',
      reason: 'invalid-slot',
    })
    expect(buildKobraAceInfoPlan({ ...base, localSlot: 1.5 })).toEqual({
      kind: 'refused',
      reason: 'invalid-slot',
    })
    expect(buildKobraAceInfoPlan({ ...base, type: 'a'.repeat(65) })).toEqual({
      kind: 'refused',
      reason: 'invalid-type',
    })
    for (const color of [
      [0, 1],
      [0, 1, 256],
      [0, true, 1],
      [0, 1, 2, 3],
      [0, 1, NaN],
    ])
      expect(buildKobraAceInfoPlan({ ...base, color })).toEqual({
        kind: 'refused',
        reason: 'invalid-color',
      })
  })
})
