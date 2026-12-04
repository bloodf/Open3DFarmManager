// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest'
import { storedPressureAdvance } from '../../../packages/shared/src/orca-u1/u1-gcode-pressure-advance'

describe('storedPressureAdvance', () => {
  it('inserts sorted commands after the first start, preserving existing commands', () => {
    expect(
      storedPressureAdvance(
        [
          '; header',
          ' print_start X=1',
          'SET_PRESSURE_ADVANCE ADVANCE=0.2',
          'PRINT_START',
        ],
        new Map([
          [3, 0.034567],
          [0, 0.04],
          [1, 0],
        ]),
      ),
    ).toEqual([
      '; header',
      ' print_start X=1',
      'SET_PRESSURE_ADVANCE EXTRUDER=extruder ADVANCE=0.0400 ; u1control: spool pressure advance',
      'SET_PRESSURE_ADVANCE EXTRUDER=extruder1 ADVANCE=0.0000 ; u1control: spool pressure advance',
      'SET_PRESSURE_ADVANCE EXTRUDER=extruder3 ADVANCE=0.0346 ; u1control: spool pressure advance',
      'SET_PRESSURE_ADVANCE ADVANCE=0.2',
      'PRINT_START',
    ])
  })
  it('leaves lines unchanged without a start or values', () => {
    const lines = ['PRINT_START_EXTRA', '; PRINT_START']
    expect(storedPressureAdvance(lines, new Map([[4, 1]]))).toBe(lines)
    const start = ['PRINT_START']
    expect(storedPressureAdvance(start, new Map())).toBe(start)
  })
  it('preserves Python rounding, negative indices and unknown numeric values', () => {
    expect(
      storedPressureAdvance(
        ['PRINT_START'],
        new Map([
          [-4, 0.03125],
          [-1, -0],
          [1, Infinity],
          [2, NaN],
        ]),
      ),
    ).toEqual([
      'PRINT_START',
      'SET_PRESSURE_ADVANCE EXTRUDER=extruder ADVANCE=0.0312 ; u1control: spool pressure advance',
      'SET_PRESSURE_ADVANCE EXTRUDER=extruder3 ADVANCE=-0.0000 ; u1control: spool pressure advance',
      'SET_PRESSURE_ADVANCE EXTRUDER=extruder1 ADVANCE=inf ; u1control: spool pressure advance',
      'SET_PRESSURE_ADVANCE EXTRUDER=extruder2 ADVANCE=nan ; u1control: spool pressure advance',
    ])
  })
  it('rejects invalid head indices when insertion is attempted', () => {
    expect(() =>
      storedPressureAdvance(['PRINT_START'], new Map([[4, 0.1]])),
    ).toThrow()
    expect(() =>
      storedPressureAdvance(['PRINT_START'], new Map([[-5, 0.1]])),
    ).toThrow()
  })
})
