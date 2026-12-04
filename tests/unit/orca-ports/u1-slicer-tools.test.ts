// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import { readU1SlicerTools } from '../../../packages/shared/src/orca-u1/u1-slicer-tools.ts'
import { parseGcodeMetadata } from '../../../packages/shared/src/print-file/gcode-meta.ts'

describe('U1 slicer metadata', () => {
  it('preserves first use order and maps 1-based physical nozzles to logical filaments', () => {
    const lines = [
      'T2',
      ' G1 X1',
      '  T0 ; first',
      'T2',
      'T31',
      'T32',
      't1',
      'T1 X1',
    ]
    const cfg = {
      printer_model: 'Snapmaker U1',
      filament_type: 'PLA;PETG;ABS',
      filament_colour: '#abcdef12;FFFFFF;bad',
      temperature_vitrification: '45,70,100',
      filament_used_g: '1.5,2,3.25',
      filament_settings_id: 'Fine PLA;PETG;ABS',
      nozzle_volume_type: 'Standard;High Flow;Experimental Type',
      filament_map: '2;3;1',
      'estimated printing time (normal mode)': '2h 4m',
      'total filament weight [g]': '6.75',
      'total layer number': '123',
      printer_settings_id: 'U1 profile',
      print_settings_id: '0.2 mm',
      curr_bed_type: 'Textured',
    }
    expect(readU1SlicerTools(lines, cfg)).toEqual({
      kind: 'ok',
      metadata: {
        isU1: true,
        usedTools: [2, 0, 31],
        slicedNozzles: [
          'high_flow',
          'experimental_type',
          'standard',
          ...Array(29).fill(''),
        ],
        filaments: [
          {
            index: 2,
            type: 'ABS',
            colour: null,
            softening: 100,
            weight: 3.25,
            name: 'ABS',
            nozzle: 'standard',
          },
          {
            index: 0,
            type: 'PLA',
            colour: '#ABCDEF',
            softening: 45,
            weight: 1.5,
            name: 'Fine PLA',
            nozzle: 'high_flow',
          },
          {
            index: 31,
            type: 'PLA',
            colour: null,
            softening: null,
            weight: null,
            name: '',
            nozzle: '',
          },
        ],
        summary: {
          time: '2h 4m',
          weight: '6.75',
          layers: '123',
          printer: 'U1 profile',
          process: '0.2 mm',
          plate: 'Textured',
        },
      },
    })
  })

  it('uses source defaults and retains unknown nozzle kinds when mapping is malformed', () => {
    expect(
      readU1SlicerTools([], {
        inherits: 'custom u1',
        filament_type: 'PLA;PETG;ASA;ABS;TPU',
        filament_colour: '123456;#123456FF;wrong',
        filament_map: '0;bad;4;9',
        nozzle_volume_type: 'Standard,Custom Flow,,High Flow',
        temperature_vitrification: 'bad; 52.5; ;100',
        'filament used [g]': 'bad;2.5;3;4',
        'total estimated time': '42m',
        'total filament used [g]': '9',
        total_layer_count: '10',
      }),
    ).toEqual({
      kind: 'ok',
      metadata: {
        isU1: true,
        usedTools: [],
        slicedNozzles: [
          'standard',
          'custom_flow',
          'high_flow',
          'high_flow',
          ...Array(28).fill(''),
        ],
        filaments: [
          {
            index: 0,
            type: 'PLA',
            colour: '#123456',
            softening: null,
            weight: null,
            name: '',
            nozzle: 'standard',
          },
          {
            index: 1,
            type: 'PETG',
            colour: '#123456',
            softening: 52.5,
            weight: 2.5,
            name: '',
            nozzle: 'custom_flow',
          },
          {
            index: 2,
            type: 'ASA',
            colour: null,
            softening: null,
            weight: 3,
            name: '',
            nozzle: 'high_flow',
          },
          {
            index: 3,
            type: 'ABS',
            colour: null,
            softening: 100,
            weight: 4,
            name: '',
            nozzle: 'high_flow',
          },
        ],
        summary: {
          time: '42m',
          weight: '9',
          layers: '10',
          printer: '',
          process: '',
          plate: '',
        },
      },
    })
    expect(readU1SlicerTools([], {})).toEqual({
      kind: 'ok',
      metadata: {
        isU1: false,
        usedTools: [],
        slicedNozzles: Array(32).fill(''),
        filaments: [
          {
            index: 0,
            type: 'PLA',
            colour: null,
            softening: null,
            weight: null,
            name: '',
            nozzle: '',
          },
        ],
        summary: {
          time: '',
          weight: '',
          layers: '',
          printer: '',
          process: '',
          plate: '',
        },
      },
    })
  })

  it('refuses oversized input explicitly', () => {
    expect(readU1SlicerTools(['x'.repeat(65537)], {})).toEqual({
      kind: 'refused',
      reason: 'input-too-large',
    })
    expect(readU1SlicerTools(['T0'], { filament_type: 'PLA' }).kind).toBe('ok')
  })

  it('covers the U1 tool and volume-type gap in the generic metadata parser', () => {
    const text =
      'T1\n; nozzle_volume_type = Standard;High Flow\n; filament_map = 2;1'
    expect(parseGcodeMetadata(text)).toEqual({ tools: [] })
    const result = readU1SlicerTools(text.split('\n'), {
      nozzle_volume_type: 'Standard;High Flow',
      filament_map: '2;1',
    })
    expect(result.kind).toBe('ok')
    if (result.kind === 'ok') {
      expect(result.metadata.usedTools).toEqual([1])
      expect(result.metadata.filaments).toEqual([
        {
          index: 1,
          type: 'PLA',
          colour: null,
          softening: null,
          weight: null,
          name: '',
          nozzle: 'standard',
        },
      ])
    }
  })
})
