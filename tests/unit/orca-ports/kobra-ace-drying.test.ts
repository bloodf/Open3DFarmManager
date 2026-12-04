// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  aggregateAceDryingState,
  defaultAceDryPresets,
  sanitizeAceDryPresets,
} from '../../../packages/shared/src/orca-kobra/kobra-ace-drying.ts'

describe('ACE drying parity', () => {
  it('selects the first active unit and converts times above 1440', () => {
    expect(
      aggregateAceDryingState({}, [
        { id: -1, humidity: 99 },
        { id: 0, drying_status: { status: 0, duration: 1440 }, humidity: 20 },
        {
          id: 1,
          drying_status: {},
          drying_settings: {
            status: '1',
            target_temp: '55',
            duration: 1470,
            remain_time: 1441,
            current_humidity: '35',
            temp: 42,
          },
        },
      ]),
    ).toEqual({
      status: 1,
      target_temp: 55,
      duration: 25,
      remain_time: 24,
      humidity: 35,
      current_temp: 42,
      units: [
        {
          id: 0,
          status: 0,
          target_temp: 0,
          duration: 1440,
          remain_time: 0,
          humidity: 20,
          current_temp: null,
        },
        {
          id: 1,
          status: 1,
          target_temp: 55,
          duration: 25,
          remain_time: 24,
          humidity: 35,
          current_temp: 42,
        },
      ],
    })
  })
  it('applies report overrides, invalid first sensor values and prior defaults', () => {
    expect(
      aggregateAceDryingState(
        { drying_status: { status: 'bad', duration: -5, humidity: 'bad' } },
        [
          {
            id: 2,
            humidity: 44,
            drying_status: { status: 1, current_temp: 50 },
          },
        ],
        { status: 3, target_temp: 60, remain_time: 90, humidity: 12 },
      ),
    ).toEqual({
      status: 3,
      target_temp: 60,
      duration: 0,
      remain_time: 90,
      humidity: 44,
      current_temp: 50,
      units: [
        {
          id: 2,
          status: 1,
          target_temp: 0,
          duration: 0,
          remain_time: 0,
          humidity: 44,
          current_temp: 50,
        },
      ],
    })
    expect(
      aggregateAceDryingState({}, [{ id: 0 }], { status: 4, extra: 'kept' }),
    ).toEqual({ status: 4, extra: 'kept' })
    expect(aggregateAceDryingState({ drying_settings: {} }, [])).toEqual({
      status: 0,
      target_temp: 0,
      duration: 0,
      remain_time: 0,
      humidity: null,
      current_temp: null,
      units: [],
    })
  })
  it('returns the upstream defaults as independent values', () => {
    expect(defaultAceDryPresets()).toEqual({
      pla: { temp: 45, duration_sec: 14400 },
      pla_plus: { temp: 45, duration_sec: 14400 },
      petg: { temp: 50, duration_sec: 14400 },
      tpu: { temp: 55, duration_sec: 14400 },
      abs_asa: { temp: 45, duration_sec: 28800 },
      pa_pc: { temp: 55, duration_sec: 43200 },
      custom_1: { name: 'Custom 1', temp: 45, duration_sec: 14400 },
      custom_2: { name: 'Custom 2', temp: 45, duration_sec: 14400 },
      custom_3: { name: 'Custom 3', temp: 45, duration_sec: 14400 },
    })
    const first = defaultAceDryPresets()
    first.pla.temp = 1
    expect(defaultAceDryPresets().pla.temp).toBe(45)
  })
  it('clamps presets, discards unknown keys and preserves custom-name rules', () => {
    const result = sanitizeAceDryPresets({
      pla: { temp: -2, duration_sec: 999999 },
      petg: { temp: '80', duration_sec: '600' },
      tpu: { temp: '42.5', duration_sec: null },
      custom_1: { name: '  Test  ', temp: 80.9 },
      custom_2: { name: '  ' },
      custom_3: { name: null },
      extra: { temp: 1 },
    })
    expect(result.pla).toEqual({ temp: 30, duration_sec: 86400 })
    expect(result.petg).toEqual({ temp: 80, duration_sec: 600 })
    expect(result.tpu).toEqual({ temp: 55, duration_sec: 14400 })
    expect(result.custom_1).toEqual({
      name: 'Test',
      temp: 80,
      duration_sec: 14400,
    })
    expect(result.custom_2.name).toBe('Custom 2')
    expect(result.custom_3.name).toBe('None')
    expect(Object.keys(result)).toHaveLength(9)
    expect(sanitizeAceDryPresets(null)).toEqual(defaultAceDryPresets())
  })
})
