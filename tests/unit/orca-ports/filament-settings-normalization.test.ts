// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/filament_profiles.py
import { describe, expect, it } from 'vitest'
import {
  orcaSettings,
  orcaSettingsData,
} from '../../../packages/shared/src/orca-spooler/filament-settings-normalization'

describe('filament settings normalization', () => {
  it('decodes flat and twice-encoded settings', () => {
    expect(orcaSettingsData({})).toEqual({})
    expect(
      orcaSettingsData({
        extra: {
          orca_settings: JSON.stringify(
            JSON.stringify({ filament_flow_ratio: 0.95 }),
          ),
        },
      }),
    ).toEqual({ '*': { filament_flow_ratio: 0.95 } })
    expect(orcaSettingsData({ extra: { orca_settings: '{bad' } })).toBeNull()
    expect(orcaSettingsData({ extra: { orca_settings: '[]' } })).toBeNull()
  })
  it('applies matching sections in order and converts scalar and list values', () => {
    const filament = {
      extra: {
        orca_settings: {
          '*': {
            filament_flow_ratio: 0.987654,
            nozzle_temperature: [200, '210'],
            filament_notes: 'hello',
            filament_ironing_flow: '15%',
          },
          U1: { filament_flow_ratio: 1, cool_plate_temp: 45 },
          other: { nozzle_temperature: 300 },
        },
      },
    }
    expect(orcaSettings(filament, 'Snapmaker U1')).toEqual({
      filament_flow_ratio: ['1'],
      nozzle_temperature: ['200', '210'],
      filament_notes: ['hello'],
      filament_ironing_flow: ['15%'],
      cool_plate_temp: ['45'],
    })
  })
  it('ignores unknown keys and invalid entire values without replacing valid values', () => {
    expect(
      orcaSettings(
        {
          extra: {
            orca_settings: {
              '*': {
                pressure_advance: 'nil',
                fan_min_speed: 0,
                filament_diameter: 1.23456,
              },
              U1: {
                pressure_advance: ['0.1', false],
                fan_min_speed: [],
                filament_diameter: '0,95',
                unknown: 12,
              },
            },
          },
        },
        'U1',
      ),
    ).toEqual({
      pressure_advance: ['nil'],
      fan_min_speed: ['0'],
      filament_diameter: ['1.235'],
    })
  })
})
