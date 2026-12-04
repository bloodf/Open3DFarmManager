// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest'
import {
  check,
  offeredOptions,
  sameFamily,
  sameMaterial,
} from '../../../packages/shared/src/orca-kobra/kobra-setup-compatibility'

const slot = {
  status: 5,
  box_id: 0,
  box_pos: 0,
  index: 0,
  type: 'PLA',
  color: [0, 0, 0],
}
const filament = { index: 0, type: 'PLA', colour: [0, 0, 0] }
describe('Kobra setup compatibility', () => {
  it('compares materials and families including unknown and empty names', () => {
    expect(sameMaterial('PLA+', 'PLA PLUS')).toEqual({
      kind: 'ok',
      value: true,
    })
    expect(sameMaterial('PLA', 'PLA SILK')).toEqual({
      kind: 'ok',
      value: false,
    })
    expect(sameFamily('PLA', 'PLA SILK')).toEqual({ kind: 'ok', value: true })
    expect(sameFamily('custom', 'other')).toEqual({ kind: 'ok', value: false })
    expect(sameMaterial('', 'anything')).toEqual({ kind: 'ok', value: true })
    expect(sameMaterial('x'.repeat(1025), '')).toEqual({
      kind: 'refused',
      reason: 'input-too-long',
    })
  })
  it('classifies only the first applicable issue per filament', () => {
    expect(check([filament], [slot], 'ace_direct', {})).toEqual({
      kind: 'checked',
      blocking: [{ id: 'none:0:-1', kind: 'none', f: 0, tray: -1 }],
      warnings: [],
      hints: [],
    })
    expect(check([filament], [slot], 'external', { 0: 0 })).toEqual({
      kind: 'checked',
      blocking: [{ id: 'empty:0:0', kind: 'empty', f: 0, tray: 0 }],
      warnings: [],
      hints: [],
    })
    expect(
      check([filament], [{ ...slot, type: 'PETG' }], 'ace_hub', { 0: 0 }),
    ).toEqual({
      kind: 'checked',
      blocking: [{ id: 'material:0:0', kind: 'material', f: 0, tray: 0 }],
      warnings: [],
      hints: [],
    })
    expect(
      check(
        [filament],
        [{ ...slot, type: 'PLA SILK', color: [255, 255, 255] }],
        'ace_hub',
        { 0: 0 },
      ),
    ).toEqual({
      kind: 'checked',
      blocking: [],
      warnings: [{ id: 'variant:0:0', kind: 'variant', f: 0, tray: 0 }],
      hints: [],
    })
    expect(
      check([filament], [{ ...slot, color: [255, 255, 255] }], 'ace_hub', {
        0: 0,
      }),
    ).toEqual({
      kind: 'checked',
      blocking: [],
      warnings: [],
      hints: [{ id: 'colour:0:0', kind: 'colour', f: 0, tray: 0 }],
    })
    expect(
      check(
        [filament],
        [{ ...slot, color: [63.75, 63.75, 63.75] }],
        'ace_hub',
        { 0: 0 },
      ),
    ).toEqual({ kind: 'checked', blocking: [], warnings: [], hints: [] })
  })
  it('applies feature and setting locks before remembered and task choices', () => {
    expect(
      offeredOptions(
        {},
        null,
        {
          auto_leveling: true,
          vibration_compensation: true,
          flow_calibration: true,
        },
        {},
      ),
    ).toEqual([
      { key: 'auto_leveling', on: true, lock: '' },
      { key: 'vibration_compensation', on: true, lock: '' },
      { key: 'flow_calibration', on: false, lock: 'setting' },
      { key: 'timelapse', on: false, lock: 'setting' },
    ])
    expect(
      offeredOptions(
        { auto_leveling: false, flow_calibration: true, timelapse: true },
        { auto_leveling_support: false },
        {
          vibration_compensation: true,
          flow_calibration: [],
          timelapse: 'yes',
        },
        { vibration_compensation: false, flow_calibration: 'ignored' },
      ),
    ).toEqual([
      { key: 'auto_leveling', on: false, lock: 'unsupported' },
      { key: 'vibration_compensation', on: false, lock: '' },
      { key: 'flow_calibration', on: false, lock: '' },
      { key: 'timelapse', on: true, lock: '' },
    ])
  })
})
