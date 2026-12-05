// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee src/u1control/gcode.py
import { describe, expect, it } from 'vitest'
import {
  prepareU1Gcode,
  U1GcodeRefusal,
} from '../../../packages/shared/src/orca-u1/u1-gcode-process-plan'

const policy = { purifier: 'off' as const, version: '1', fanOffProbing: true }
const marker = 'M107 ; u1control: fan off while probing'

describe('U1 probing fan policy', () => {
  it('inserts before matching probes after the first PRINT_START', () => {
    const input = [
      'G28 Z',
      'PRINT_START',
      'G28 X',
      'G28 Z',
      ' g28 Z',
      'detect_bed_plate',
      'BED_MESH_CALIBRATE',
      '; unknown',
    ]
    expect(prepareU1Gcode(input, policy).lines).toEqual([
      '; u1control: version 1',
      'G28 Z',
      'PRINT_START',
      'G28 X',
      marker,
      'G28 Z',
      marker,
      ' g28 Z',
      marker,
      'detect_bed_plate',
      marker,
      'BED_MESH_CALIBRATE',
      '; unknown',
    ])
  })

  it('preserves prefix boundaries, comments, and an existing M107', () => {
    const input = [
      'PRINT_START',
      '\fG28 Z',
      'G28 X ; Z',
      'BED_MESH_CALIBRATED',
      ' M1070',
      'G28 Z',
      'M107',
      'BED_MESH_CALIBRATE',
    ]
    expect(prepareU1Gcode(input, policy).lines).toEqual([
      '; u1control: version 1',
      ...input,
    ])
  })

  it('requires explicit enablement and a start marker', () => {
    expect(prepareU1Gcode(['G28 Z'], policy).lines).toEqual([
      '; u1control: version 1',
      'G28 Z',
    ])
    expect(
      prepareU1Gcode(['PRINT_START', 'G28 Z'], {
        purifier: 'off',
        version: '1',
      }).lines,
    ).toEqual(['; u1control: version 1', 'PRINT_START', 'G28 Z'])
  })

  it('rejects invalid multiline input', () => {
    expect(() => prepareU1Gcode(['PRINT_START\nG28 Z'], policy)).toThrow(
      U1GcodeRefusal,
    )
  })
})
