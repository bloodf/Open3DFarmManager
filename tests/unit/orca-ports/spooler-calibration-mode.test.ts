// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  calibrationAsks,
  parseCalibrationMode,
  saveCalibrationMode,
} from '../../../packages/shared/src/orca-spooler/spooler-calibration-mode'

describe('Spooler calibration settings', () => {
  it('defaults invalid modes and preserves unrelated settings on an explicit save', () => {
    expect(
      ['ask', 'auto', 'never', 'AUTO', null].map(parseCalibrationMode),
    ).toEqual(['ask', 'auto', 'never', 'ask', 'ask'])
    expect(
      saveCalibrationMode(
        { unknown: { x: 1 }, save_calibration: 'ask' },
        'auto',
      ),
    ).toEqual({
      kind: 'saved',
      settings: { unknown: { x: 1 }, save_calibration: 'auto' },
    })
    expect(saveCalibrationMode({ save_calibration: 'never' }, 'bad')).toEqual({
      kind: 'refused',
      reason: 'invalid-mode',
      settings: { save_calibration: 'never' },
    })
  })

  it('returns saved asks in preset order with sorted keys and source units', () => {
    expect(
      calibrationAsks({
        second: {
          pressure_advance: [0.04, 0.02],
          hot_plate_temp: [60, 55],
          ignored: ['x', 'y'],
        },
        first: {
          filament_max_volumetric_speed: ['20', '15'],
          filament_notes: ['new', 'old'],
        },
      }),
    ).toEqual({
      kind: 'ok',
      asks: [
        {
          name: 'second',
          changes: [
            { key: 'hot_plate_temp', old: '55', new: '60', unit: '°C' },
            { key: 'pressure_advance', old: '0.02', new: '0.04', unit: '' },
          ],
        },
        {
          name: 'first',
          changes: [
            {
              key: 'filament_max_volumetric_speed',
              old: '15',
              new: '20',
              unit: 'mm³/s',
            },
            { key: 'filament_notes', old: 'old', new: 'new', unit: '' },
          ],
        },
      ],
    })
  })

  it('filters malformed asks and explicitly refuses values outside its bounded scalar domain', () => {
    expect(
      calibrationAsks({
        empty: { pressure_advance: ['one'] },
        invalid: null,
        valid: { fan_min_speed: [true, null] },
      }),
    ).toEqual({
      kind: 'ok',
      asks: [
        {
          name: 'valid',
          changes: [
            { key: 'fan_min_speed', old: 'None', new: 'True', unit: '%' },
          ],
        },
      ],
    })
    expect(calibrationAsks({ x: { pressure_advance: [{}, 'old'] } })).toEqual({
      kind: 'refused',
      reason: 'unsupported-value',
    })
    expect(
      calibrationAsks({ x: { pressure_advance: ['x'.repeat(4097), 'old'] } }),
    ).toEqual({ kind: 'refused', reason: 'input-too-large' })
    expect(calibrationAsks(null)).toEqual({ kind: 'ok', asks: [] })
  })
})
