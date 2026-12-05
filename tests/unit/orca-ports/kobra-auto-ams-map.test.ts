// SPDX-License-Identifier: GPL-3.0-only
// Fixtures derived from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  autoMappingSlots,
  buildAutoAmsBoxMapping,
  mappingFromTrays,
  type TraySlot,
} from '../../../packages/shared/src/orca-kobra/kobra-auto-ams-map'

const slot: TraySlot = {
  global_index: 2,
  box_id: 0,
  box_pos: 0,
  index: 2,
  status: 5,
  type: '',
  color: [1, 2, 3],
}
const item = (paint_index: number) => ({
  paint_index,
  ams_index: 6,
  paint_color: [255, 255, 255, 255],
  ams_color: [1, 2, 3, 255],
  material_type: 'PLA',
})
describe('Kobra automatic AMS mapping', () => {
  it('fills gaps with the highest mapped slot and skips external spools', () => {
    expect(
      buildAutoAmsBoxMapping(
        [slot, { ...slot, global_index: 3, external: true }],
        'ace_hub',
      ),
    ).toEqual({ kind: 'ok', value: [item(0), item(1), item(2)] })
    expect(buildAutoAmsBoxMapping([], 'toolhead')).toEqual({
      kind: 'ok',
      value: [],
    })
    expect(autoMappingSlots([slot, { global_index: 0 }])).toEqual({
      kind: 'ok',
      value: { 0: 0, 1: 2, 2: 2 },
    })
    expect(autoMappingSlots([])).toEqual({ kind: 'ok', value: {} })
  })
  it('maps trays and reports missing, invalid and unusable choices', () => {
    expect(
      mappingFromTrays(
        [2, 9, 2, -1],
        [{ colour: '#12345678', type: 'PETG' }, null, { colour: 'bad' }],
        [slot],
        'ace_hub',
      ),
    ).toEqual({
      kind: 'ok',
      value: {
        mapping: [
          { ...item(0), paint_color: [18, 52, 86, 120], material_type: 'PETG' },
          item(2),
        ],
        problems: [
          'filament 2: no filament description for tray 9',
          'filament 2: tray 9 does not exist',
          "filament 3: invalid colour 'bad', using white",
        ],
      },
    })
    expect(
      mappingFromTrays([2], [], [{ ...slot, status: 0 }], 'ace_hub'),
    ).toEqual({
      kind: 'ok',
      value: {
        mapping: [],
        problems: [
          'filament 1: no filament description for tray 2',
          'filament 1: tray 2 is empty (slot status 0)',
        ],
      },
    })
    expect(
      mappingFromTrays([2], [{ colour: '#ffffff' }], [slot], 'toolhead'),
    ).toEqual({
      kind: 'ok',
      value: {
        mapping: [],
        problems: [
          'filament 1: tray 2 is not usable for print in toolhead mode',
        ],
      },
    })
    expect(
      mappingFromTrays([2], [], [{ ...slot, external: true }], 'ace_hub'),
    ).toEqual({
      kind: 'ok',
      value: {
        mapping: [],
        problems: ['filament 1: no filament description for tray 2'],
      },
    })
  })
  it('bounds work and rejects malformed indices', () => {
    expect(autoMappingSlots([{ global_index: -1 }])).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
    expect(autoMappingSlots([{ global_index: 4096 }])).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
    expect(autoMappingSlots(Array.from({ length: 1025 }, () => slot))).toEqual({
      kind: 'refused',
      reason: 'limit-exceeded',
    })
    expect(mappingFromTrays([NaN], [], [], 'ace_hub')).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
  })
})
