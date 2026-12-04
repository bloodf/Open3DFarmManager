// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee src/u1control/gcode.py
import { describe, expect, it } from 'vitest'
import fixtures from '../../../third_party/orca-ports/u1-gcode-process-plan/source-fixtures.json'
import {
  prepareU1Gcode,
  U1GcodeRefusal,
} from '../../../packages/shared/src/orca-u1/u1-gcode-process-plan'

describe('U1 G-code preparation', () => {
  it('applies requested policies in source order', () => {
    expect(
      prepareU1Gcode(
        [
          'PRINT_START',
          'M190 S60',
          'BED_MESH_CALIBRATE MESH_MIN=0,0 Z_OFFSET=-0.2',
          'SET_PRINT_STATS_INFO TOTAL_LAYER=9',
          '; CHANGE_LAYER',
          '; filament_colour = #111111;#222222',
        ],
        {
          purifier: 'weak',
          exhaustFanPercent: 55,
          chamberWait: true,
          wholeBedMesh: true,
          realTotalLayers: true,
          fanOffProbing: true,
          recolour: {
            mapping: { 1: 0 },
            heads: [{ loaded: true, colour: '#ABCDEF' }],
          },
          version: '1',
        },
      ),
    ).toEqual({
      purifier: 'weak',
      lines: [
        '; u1control: version 1',
        'PRINT_START',
        '; u1control: purifier weak',
        'SET_PURIFIER_MODE MODE=1 DESIRE_TEMP=45 ALARM_TEMP=51 FAN_SPEED=0.55 DELAY_OFF=0',
        'M190 S60',
        '; u1control: chamber wait',
        'WAIT_CHAMBER_TEMP TIMEOUT=180',
        '; u1control: whole-bed mesh (was: BED_MESH_CALIBRATE MESH_MIN=0,0 Z_OFFSET=-0.2)',
        'M107 ; u1control: fan off while probing',
        'BED_MESH_CALIBRATE PROBE_COUNT=11,11 Z_OFFSET=-0.2',
        'SET_PRINT_STATS_INFO TOTAL_LAYER=1',
        '; CHANGE_LAYER',
        '; filament_colour = #111111;#ABCDEF',
      ],
    })
  })
  it('rewrites by-object lift only when safe', () => {
    const policy = {
      purifier: 'off' as const,
      byObjectLiftFix: true,
      version: '0',
    }
    expect(
      prepareU1Gcode(
        [
          '; print_sequence = by object',
          '; max_print_height = 12.5',
          '; Change Tool0 -> 1',
          'G91',
          'G1 Z1.5 F600',
          'G90',
          'T1',
        ],
        policy,
      ).lines,
    ).toEqual([
      '; u1control: version 0',
      '; print_sequence = by object',
      '; max_print_height = 12.5',
      '; Change Tool0 -> 1',
      '; u1control: absolute tool-change lift (Snapmaker Orca #958)',
      'G90',
      'G1 Z12.5 F600',
      'T1',
    ])
    expect(
      prepareU1Gcode(
        [
          '; print_sequence = by_object',
          '; Change Tool0 -> 1',
          'G91',
          'G1 Z1.5 F600',
          'G90',
        ],
        policy,
      ).lines.slice(-3),
    ).toEqual(['G91', 'G1 Z1.5 F600', 'G90'])
  })
  it('restores an original purifier and reports no insertion point', () => {
    const p = { purifier: 'strong' as const, version: '0' }
    const first = prepareU1Gcode(['PRINT_START', 'SET_PURIFIER_MODE MODE=7'], p)
    expect(
      prepareU1Gcode(first.lines, { ...p, purifier: 'off' }).lines,
    ).toEqual([
      '; u1control: version 0',
      'PRINT_START',
      'SET_PURIFIER_MODE MODE=7',
    ])
    expect(prepareU1Gcode(['G1 X1'], p)).toEqual({
      purifier: 'off',
      lines: ['; u1control: version 0', 'G1 X1'],
    })
  })
  it('uses configured filament properties for automatic purifier mode and sequence override', () => {
    const result = prepareU1Gcode(
      [
        'PRINT_START',
        'T1',
        '; print_sequence = by object',
        '; CHANGE_LAYER',
        'SET_PRINT_STATS_INFO TOTAL_LAYER=9',
      ],
      {
        purifier: 'auto',
        config: { filament_type: 'PLA;PETG', print_sequence: 'by layer' },
        realTotalLayers: true,
        version: '0',
      },
    )
    expect(result.purifier).toBe('weak')
    expect(result.lines.at(-1)).toBe('SET_PRINT_STATS_INFO TOTAL_LAYER=1')
    expect(
      prepareU1Gcode(['PRINT_START', 'T0'], {
        purifier: 'auto',
        config: { filament_type: 'ABS', temperature_vitrification: '50' },
        version: '0',
      }).purifier,
    ).toBe('strong')
  })
  it('matches pinned upstream boundary fixtures', () => {
    for (const fixture of fixtures) {
      const auto = 'config' in fixture
      const result = prepareU1Gcode(fixture.input, {
        purifier: auto ? 'auto' : 'off',
        ...(fixture.config ? { config: fixture.config } : {}),
        byObjectLiftFix: !auto,
        version: '0',
      })
      expect(result).toEqual({ lines: fixture.output, purifier: fixture.mode })
    }
  })
  it('only applies selected policies and is stable on repetition', () => {
    const input = [
      'PRINT_START',
      'M190 S60',
      'BED_MESH_CALIBRATE MESH_MIN=0,0',
      'G28 Z',
      '; unknown = data',
    ]
    const policy = {
      purifier: 'weak' as const,
      chamberWait: true,
      wholeBedMesh: true,
      fanOffProbing: true,
      version: '1',
    }
    expect(
      prepareU1Gcode(input, { purifier: 'off', version: '1' }).lines,
    ).toEqual(['; u1control: version 1', ...input])
    const first = prepareU1Gcode(input, policy)
    expect(prepareU1Gcode(first.lines, policy)).toEqual(first)
  })
  it('does not colour an empty filament list', () => {
    expect(
      prepareU1Gcode(['; filament_colour = '], {
        purifier: 'off',
        version: '0',
        recolour: {
          mapping: { 0: 0 },
          heads: [{ loaded: true, colour: '#ABCDEF' }],
        },
      }).lines,
    ).toEqual(['; u1control: version 0', '; filament_colour = '])
  })
  it('rejects malformed inputs and preserves unknown lines', () => {
    expect(() =>
      prepareU1Gcode(['G1 X0\nM112'], { purifier: 'off', version: '0' }),
    ).toThrow(U1GcodeRefusal)
    expect(() =>
      prepareU1Gcode(['x'], {
        purifier: 'weak',
        exhaustFanPercent: 101,
        version: '0',
      }),
    ).toThrow()
    expect(() =>
      prepareU1Gcode(['x'], {
        purifier: 'off',
        version: '0',
        config: { filament_type: 'x'.repeat(65537) },
      }),
    ).toThrow(U1GcodeRefusal)
    expect(
      prepareU1Gcode(['UNKNOWN ; bytes'], { purifier: 'off', version: '0' })
        .lines,
    ).toEqual(['; u1control: version 0', 'UNKNOWN ; bytes'])
  })
})
