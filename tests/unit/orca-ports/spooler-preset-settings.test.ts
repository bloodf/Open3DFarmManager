// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import { parsePresetSettings } from '../../../packages/shared/src/orca-spooler/spooler-preset-settings'

describe('parsePresetSettings', () => {
  it('uses defaults for malformed input and Python flag semantics', () => {
    expect(parsePresetSettings(null)).toEqual({
      per_spool: false,
      tuning: false,
      materials: {},
      ofd: false,
    })
    expect(
      parsePresetSettings({
        per_spool: '\u0085 YES\u001c',
        tuning: [],
        ofd: { x: 1 },
        materials: [],
      }),
    ).toEqual({ per_spool: true, tuning: false, materials: {}, ofd: true })
  })

  it('cleans names and parents with Python whitespace and Unicode character limits', () => {
    expect(
      parsePresetSettings({
        materials: {
          '\u001cpla\u0085ß\u00a0cf': {
            parent: '\u0085Generic\u001cPLA\u3000',
          },
          '\ufeffpla': { parent: '😀'.repeat(121) },
          ['😀'.repeat(25)]: { parent: 'base' },
          ' \u0085 ': { parent: 'ignored' },
        },
      }),
    ).toEqual({
      per_spool: false,
      tuning: false,
      ofd: false,
      materials: {
        'PLA SS CF': { parent: 'Generic PLA' },
        '\ufeffPLA': { parent: '😀'.repeat(120) },
        ['😀'.repeat(24)]: { parent: 'base' },
      },
    })
  })

  it('keeps inclusive numeric bounds, rounds like Python, and drops invalid values', () => {
    expect(
      parsePresetSettings({
        materials: {
          pla: {
            filament_flow_ratio: 0.01,
            pressure_advance: 0.03125,
            filament_retraction_length: 50,
            filament_retraction_speed: 1,
            filament_max_volumetric_speed: 200,
            fan_min_speed: 0,
            fan_max_speed: 100,
          },
          petg: {
            filament_flow_ratio: 2,
            pressure_advance: 2,
            filament_retraction_length: 0,
            filament_retraction_speed: 500,
            filament_max_volumetric_speed: 0.1,
            fan_min_speed: 100,
            fan_max_speed: 0,
          },
          bad: {
            filament_flow_ratio: 2.001,
            pressure_advance: true,
            filament_retraction_length: -1,
            filament_retraction_speed: '1',
            filament_max_volumetric_speed: Infinity,
            fan_min_speed: NaN,
            fan_max_speed: 101,
          },
        },
      }),
    ).toEqual({
      per_spool: false,
      tuning: false,
      ofd: false,
      materials: {
        PLA: {
          filament_flow_ratio: 0.01,
          pressure_advance: 0.0312,
          filament_retraction_length: 50,
          filament_retraction_speed: 1,
          filament_max_volumetric_speed: 200,
          fan_min_speed: 0,
          fan_max_speed: 100,
        },
        PETG: {
          filament_flow_ratio: 2,
          pressure_advance: 2,
          filament_retraction_length: 0,
          filament_retraction_speed: 500,
          filament_max_volumetric_speed: 0.1,
          fan_min_speed: 100,
          fan_max_speed: 0,
        },
      },
    })
  })

  it('limits the first 40 input rows before cleaning and replaces duplicate identities', () => {
    const materials = Object.fromEntries([
      [' pla ', { parent: 'first' }],
      ['PLA', { parent: 'last' }],
      ...Array.from({ length: 38 }, (_, i) => [`row${i}`, null]),
      ['late', { parent: 'ignored' }],
    ])
    expect(parsePresetSettings({ materials })).toEqual({
      per_spool: false,
      tuning: false,
      ofd: false,
      materials: { PLA: { parent: 'last' } },
    })
  })
  it('refuses oversized text without changing the input', () => {
    const input = { materials: { PLA: { parent: 'x'.repeat(4097) } } }
    expect(parsePresetSettings(input)).toEqual({
      kind: 'refused',
      reason: 'input-too-large',
    })
    expect(input.materials.PLA.parent).toBe('x'.repeat(4097))
  })

  it('keeps special identities and ignores malformed or empty rows', () => {
    const materials = JSON.parse(
      '{"__proto__":{"parent":"base"},"constructor":{"pressure_advance":0.09375},"empty":{"parent":"  "},"bad":null}',
    )
    expect(parsePresetSettings({ materials })).toEqual({
      per_spool: false,
      tuning: false,
      ofd: false,
      materials: {
        __PROTO__: { parent: 'base' },
        CONSTRUCTOR: { pressure_advance: 0.0938 },
      },
    })
  })
})
