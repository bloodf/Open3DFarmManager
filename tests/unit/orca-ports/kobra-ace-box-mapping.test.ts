// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  boxLocalToGlobal,
  slotToPrintAmsIndex,
  globalToBoxSlot,
  buildAssignedAmsBoxMapping,
  type AceSlot,
} from '../../../packages/shared/src/orca-kobra/kobra-ace-box-mapping.ts'

const ace: AceSlot = {
  global_index: 9,
  box_id: 2,
  index: 1,
  status: 5,
  type: 'PETG',
  color: [1, 2, 3],
}
const head: AceSlot = {
  global_index: 12,
  box_id: -1,
  index: 0,
  status: 5,
  type: '',
  color: [20, 30, 40],
}

describe('Kobra ACE mapping', () => {
  it('distinguishes global and print indices in hub mode', () => {
    expect(boxLocalToGlobal(-1, 0, 'ace_hub', 3)).toEqual({
      kind: 'ok',
      value: 12,
    })
    expect(boxLocalToGlobal(2, 1, 'ace_hub', 3)).toEqual({
      kind: 'ok',
      value: 9,
    })
    expect(slotToPrintAmsIndex(ace, 'ace_hub')).toEqual({
      kind: 'ok',
      value: 13,
    })
    expect(slotToPrintAmsIndex(head, 'ace_hub')).toEqual({
      kind: 'ok',
      value: 0,
    })
    expect(slotToPrintAmsIndex(ace, 'ace_direct')).toEqual({
      kind: 'ok',
      value: 9,
    })
  })
  it('prefers reported identities and derives unreported positions', () => {
    expect(globalToBoxSlot([ace, head], 12, 'ace_hub')).toEqual({
      kind: 'ok',
      value: { box_id: -1, index: 0 },
    })
    expect(globalToBoxSlot([ace], 14, 'ace_hub')).toEqual({
      kind: 'ok',
      value: { box_id: -1, index: 2 },
    })
    expect(globalToBoxSlot([ace], 7, 'ace_direct')).toEqual({
      kind: 'ok',
      value: { box_id: 1, index: 3 },
    })
    expect(globalToBoxSlot([], 7, 'toolhead')).toEqual({
      kind: 'ok',
      value: { box_id: -1, index: 7 },
    })
  })
  it('preserves assignment order, colors, material precedence and source counters', () => {
    expect(
      buildAssignedAmsBoxMapping(
        [
          { slot_index: 9, paint_index: 4 },
          { slot_index: '12', paint_color: [8, 7, 6, 5], material: 'ABS' },
          { slot_index: -1 },
          { slot_index: 9, is_used: false },
          { slot_index: 'bad' },
          { slot_index: 8 },
        ],
        [{ slot_index: 4, color_hex: '#11223344', material: 'PLA' }],
        [ace, head],
        'ace_hub',
      ),
    ).toEqual({
      kind: 'ok',
      value: {
        mapping: [
          {
            paint_index: 4,
            ams_index: 13,
            paint_color: [17, 34, 51, 68],
            ams_color: [1, 2, 3, 255],
            material_type: 'PETG',
          },
          {
            paint_index: 1,
            ams_index: 0,
            paint_color: [8, 7, 6, 5],
            ams_color: [20, 30, 40, 255],
            material_type: 'ABS',
          },
        ],
        unused: 2,
        invalid: 2,
      },
    })
  })
  it('handles external spools, readiness, invalid color and defaults', () => {
    expect(
      buildAssignedAmsBoxMapping(
        [{ slot_index: 0 }, { slot_index: 1 }, { slot_index: 2 }],
        [{ slot_index: 1, color_hex: 'oops' }],
        [
          { ...head, global_index: 0, external: true },
          { ...head, global_index: 1 },
          { ...head, global_index: 2, status: 0 },
        ],
        'toolhead',
      ),
    ).toEqual({
      kind: 'ok',
      value: {
        mapping: [
          {
            paint_index: 1,
            ams_index: 1,
            paint_color: [255, 255, 255, 255],
            ams_color: [20, 30, 40, 255],
            material_type: 'PLA',
          },
        ],
        unused: 0,
        invalid: 1,
      },
    })
  })
  it('refuses invalid or excessive inputs at the boundary', () => {
    expect(boxLocalToGlobal(1023, 0, 'ace_hub')).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
    expect(boxLocalToGlobal(1022, 3, 'ace_hub')).toEqual({
      kind: 'ok',
      value: 4091,
    })
    expect(globalToBoxSlot([], -1, 'ace_hub')).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
    expect(
      buildAssignedAmsBoxMapping(
        Array(1025).fill({ slot_index: 0 }),
        [],
        [],
        'toolhead',
      ),
    ).toEqual({ kind: 'refused', reason: 'limit-exceeded' })
    expect(
      slotToPrintAmsIndex({ ...ace, color: [256, 0, 0] }, 'ace_hub'),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
  })
})
