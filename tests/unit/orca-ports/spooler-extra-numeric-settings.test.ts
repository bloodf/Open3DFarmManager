// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import { parseExtraNumericSettings } from '../../../packages/shared/src/orca-spooler/spooler-extra-numeric-settings'

describe('Spooler extra numeric fields', () => {
  it('decodes source JSON numbers and strings in source field order', () => {
    expect(
      parseExtraNumericSettings({
        orca_max_volumetric_speed: '20',
        orca_pressure_advance: '"0.04"',
        orca_flow_ratio: '"95%"',
      }),
    ).toEqual({
      kind: 'success',
      settings: [
        {
          field: 'orca_flow_ratio',
          key: 'filament_flow_ratio',
          unit: '',
          value: 95,
        },
        {
          field: 'orca_pressure_advance',
          key: 'pressure_advance',
          unit: '',
          value: 0.04,
        },
        {
          field: 'orca_max_volumetric_speed',
          key: 'filament_max_volumetric_speed',
          unit: 'mm³/s',
          value: 20,
        },
      ],
      malformed: [],
    })
  })
  it('distinguishes absent values, zero and malformed values', () => {
    expect(
      parseExtraNumericSettings({
        orca_flow_ratio: 0,
        orca_pressure_advance: 'bad',
        orca_max_volumetric_speed: null,
      }),
    ).toEqual({
      kind: 'success',
      settings: [
        {
          field: 'orca_flow_ratio',
          key: 'filament_flow_ratio',
          unit: '',
          value: 0,
        },
      ],
      malformed: ['orca_pressure_advance'],
    })
    expect(
      parseExtraNumericSettings({
        orca_flow_ratio: true,
        orca_pressure_advance: '"1,2"',
        orca_max_volumetric_speed: '"2%%"',
      }),
    ).toEqual({
      kind: 'success',
      settings: [
        {
          field: 'orca_max_volumetric_speed',
          key: 'filament_max_volumetric_speed',
          unit: 'mm³/s',
          value: 2,
        },
      ],
      malformed: ['orca_flow_ratio', 'orca_pressure_advance'],
    })
  })
  it('uses the last duplicate key in a decoded JSON snapshot', () => {
    const extra: unknown = JSON.parse(
      '{"orca_flow_ratio": 1, "orca_flow_ratio": 2}',
    )
    expect(parseExtraNumericSettings(extra)).toEqual({
      kind: 'success',
      settings: [
        {
          field: 'orca_flow_ratio',
          key: 'filament_flow_ratio',
          unit: '',
          value: 2,
        },
      ],
      malformed: [],
    })
  })
  it('selects exact keys and bounds input', () => {
    expect(
      parseExtraNumericSettings({
        orca_flow_ratio_extra: 2,
        orca_flow_ratio: 1e12,
        orca_pressure_advance: 1e13,
      }),
    ).toEqual({
      kind: 'success',
      settings: [
        {
          field: 'orca_flow_ratio',
          key: 'filament_flow_ratio',
          unit: '',
          value: 1e12,
        },
      ],
      malformed: ['orca_pressure_advance'],
    })
    expect(
      parseExtraNumericSettings({ orca_flow_ratio: 'x'.repeat(4097) }),
    ).toEqual({ kind: 'refused', reason: 'value-too-large' })
    expect(
      parseExtraNumericSettings(
        Object.fromEntries(
          Array.from({ length: 129 }, (_, i) => [String(i), i]),
        ),
      ),
    ).toEqual({ kind: 'refused', reason: 'too-many-fields' })
    expect(parseExtraNumericSettings([])).toEqual({
      kind: 'refused',
      reason: 'invalid-extra',
    })
  })
})
