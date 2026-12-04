// Spooler - Spoolman inventory for OrcaSlicer, a fork of Spoolio
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import { prepareFilamentProfilePreset } from '../../../packages/shared/src/orca-spooler/filament-profile-preset'

describe('Spooler filament profile preset', () => {
  it('uses filament price per kilogram and applies parent plate and setting precedence', () => {
    expect(
      prepareFilamentProfilePreset({
        filament: {
          id: 7,
          vendor: { name: ' Acme ' },
          color_hex: 'aabbccff',
          settings_extruder_temp: 210,
          settings_bed_temp: 60,
          density: 1.24,
          diameter: 1.75,
          price: 25,
          weight: 500,
          extra: {
            orca_pressure_advance: '0',
            orca_settings:
              '{"*":{"filament_flow_ratio":"0.95"},"X1":{"filament_flow_ratio":"1.02","filament_notes":"test"}}',
          },
        },
        spools: [{ filament: { id: 7, weight: 1000 }, price: 20 }],
        name: 'PLA',
        parent: 'Generic PLA',
        target: 'X1 Carbon',
        tune: { pressure_advance: 0.1, filament_flow_ratio: 0.98 },
        parentConfig: {
          hot_plate_temp: '60',
          cool_plate_temp: '60',
          eng_plate_temp: '0',
          hot_plate_temp_initial_layer: '65',
          cool_plate_temp_initial_layer: '65',
        },
      }),
    ).toEqual({
      ok: true,
      spoolCostPerKg: 20,
      preset: {
        type: 'filament',
        name: 'PLA',
        from: 'User',
        instantiation: 'true',
        inherits: 'Generic PLA',
        version: '1.0.0',
        compatible_printers: ['X1 Carbon'],
        compatible_printers_condition: '',
        filament_settings_id: ['PLA'],
        default_filament_colour: ['#AABBCC'],
        filament_vendor: ['Acme'],
        nozzle_temperature: ['210'],
        nozzle_temperature_initial_layer: ['210'],
        cool_plate_temp: ['60'],
        cool_plate_temp_initial_layer: ['60'],
        hot_plate_temp: ['60'],
        hot_plate_temp_initial_layer: ['60'],
        filament_density: ['1.24'],
        filament_diameter: ['1.75'],
        filament_cost: ['50'],
        pressure_advance: ['0'],
        enable_pressure_advance: ['1'],
        filament_flow_ratio: ['1.02'],
        filament_notes: ['test'],
      },
    })
  })
  it('averages eligible spool prices and distinguishes missing from zero', () => {
    expect(
      prepareFilamentProfilePreset({
        filament: {
          id: 3,
          price: 0,
          weight: 0,
          multi_color_hexes: ' 123abc,ffffff',
          settings_bed_temp: 0,
        },
        spools: [
          { filament: { id: 3, weight: 1000 }, price: 20 },
          { filament: { id: 3, weight: 500 }, price: 15 },
          { filament: { id: '3', weight: 1000 }, price: 999 },
          {
            filament: { id: 3 },
            initial_weight: 1000,
            price: 100,
            archived: true,
          },
          { filament: { id: 3 }, price: 0, initial_weight: 1000 },
          null,
        ],
        name: 'A',
        parent: 'B',
        target: 'C',
      }),
    ).toEqual({
      ok: true,
      spoolCostPerKg: 25,
      preset: {
        type: 'filament',
        name: 'A',
        from: 'User',
        instantiation: 'true',
        inherits: 'B',
        version: '1.0.0',
        compatible_printers: ['C'],
        compatible_printers_condition: '',
        filament_settings_id: ['A'],
        default_filament_colour: ['#123ABC'],
        filament_cost: ['25'],
      },
    })
    expect(
      prepareFilamentProfilePreset({
        filament: {},
        spools: [{ filament: {}, price: 10, initial_weight: 1000 }],
        name: '',
        parent: '',
        target: '',
      }),
    ).toEqual({
      ok: true,
      spoolCostPerKg: null,
      preset: {
        type: 'filament',
        name: '',
        from: 'User',
        instantiation: 'true',
        inherits: '',
        version: '1.0.0',
        compatible_printers: [''],
        compatible_printers_condition: '',
        filament_settings_id: [''],
        default_filament_colour: ['#FFFFFF'],
      },
    })
  })
  it('ignores malformed settings and rejects oversize inputs', () => {
    expect(
      prepareFilamentProfilePreset({
        filament: {
          extra: { orca_settings: '{bad', orca_flow_ratio: 'invalid' },
          settings_bed_temp: 55,
        },
        spools: [],
        name: 'A',
        parent: 'B',
        target: 'C',
      }),
    ).toEqual({
      ok: true,
      spoolCostPerKg: null,
      preset: {
        type: 'filament',
        name: 'A',
        from: 'User',
        instantiation: 'true',
        inherits: 'B',
        version: '1.0.0',
        compatible_printers: ['C'],
        compatible_printers_condition: '',
        filament_settings_id: ['A'],
        default_filament_colour: ['#FFFFFF'],
        hot_plate_temp: ['55'],
        hot_plate_temp_initial_layer: ['55'],
      },
    })
    expect(
      prepareFilamentProfilePreset({
        filament: {},
        spools: Array(1001).fill(null),
        name: 'A',
        parent: 'B',
        target: 'C',
      }),
    ).toEqual({ ok: false, reason: 'input-limit' })
  })
  it('matches reference rounding, scientific notation, and zero tuning', () => {
    const result = prepareFilamentProfilePreset({
      filament: {
        id: 1,
        price: 2.675,
        weight: 1000,
        density: 0.000012345,
        settings_extruder_temp: 1.234375,
      },
      spools: [],
      name: 'A',
      parent: 'B',
      target: 'C',
      tune: { pressure_advance: 0, fan_min_speed: 0 },
    })
    expect(result).toEqual({
      ok: true,
      spoolCostPerKg: null,
      preset: {
        type: 'filament',
        name: 'A',
        from: 'User',
        instantiation: 'true',
        inherits: 'B',
        version: '1.0.0',
        compatible_printers: ['C'],
        compatible_printers_condition: '',
        filament_settings_id: ['A'],
        default_filament_colour: ['#FFFFFF'],
        nozzle_temperature: ['1.234'],
        nozzle_temperature_initial_layer: ['1.234'],
        filament_density: ['1.234e-05'],
        filament_cost: ['2.67'],
        pressure_advance: ['0'],
        enable_pressure_advance: ['1'],
        fan_min_speed: ['0'],
      },
    })
    expect(
      prepareFilamentProfilePreset({
        filament: { id: 1, price: 1e308, weight: 1e-308 },
        spools: [],
        name: 'A',
        parent: 'B',
        target: 'C',
      }),
    ).toEqual({ ok: false, reason: 'invalid-input' })
  })
})
