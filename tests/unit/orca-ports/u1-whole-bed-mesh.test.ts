// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee src/u1control/gcode.py
import { describe, expect, it } from 'vitest'
import {
  prepareU1Gcode,
  U1GcodeRefusal,
} from '../../../packages/shared/src/orca-u1/u1-gcode-process-plan'

const policy = { purifier: 'off' as const, version: '1', wholeBedMesh: true }

describe('U1 whole-bed mesh', () => {
  it('replaces adaptive meshes in order and preserves the source offset text', () => {
    expect(
      prepareU1Gcode(
        [
          ' bed_mesh_calibrate MESH_MIN=0,0 Z_OFFSET=-.25 ',
          '\tBED_MESH_CALIBRATE mesh_min=1,1 z_offset=2.0 EXTRA=3',
          'BED_MESH_CALIBRATE MESH_MIN=2,2 Z_OFFSET=+1',
          'BED_MESH_CALIBRATE MESH_MIN=3,3 Z_OFFSET=1.2.3',
        ],
        policy,
      ).lines,
    ).toEqual([
      '; u1control: version 1',
      '; u1control: whole-bed mesh (was: bed_mesh_calibrate MESH_MIN=0,0 Z_OFFSET=-.25)',
      'BED_MESH_CALIBRATE PROBE_COUNT=11,11 Z_OFFSET=-.25',
      '; u1control: whole-bed mesh (was: BED_MESH_CALIBRATE mesh_min=1,1 z_offset=2.0 EXTRA=3)',
      'BED_MESH_CALIBRATE PROBE_COUNT=11,11 Z_OFFSET=2.0',
      '; u1control: whole-bed mesh (was: BED_MESH_CALIBRATE MESH_MIN=2,2 Z_OFFSET=+1)',
      'BED_MESH_CALIBRATE PROBE_COUNT=11,11',
      '; u1control: whole-bed mesh (was: BED_MESH_CALIBRATE MESH_MIN=3,3 Z_OFFSET=1.2.3)',
      'BED_MESH_CALIBRATE PROBE_COUNT=11,11 Z_OFFSET=1.2.3',
    ])
  })

  it('leaves unknown commands, non-adaptive meshes and disabled requests unchanged', () => {
    const lines = [
      '\u00a0BED_MESH_CALIBRATE MESH_MIN=0,0',
      'BED_MESH_CALIBRATEé MESH_MIN=0,0',
      'BED_MESH_CALIBRATE PROBE_COUNT=11,11',
      '; BED_MESH_CALIBRATE MESH_MIN=0,0',
    ]
    expect(prepareU1Gcode(lines, policy).lines).toEqual([
      '; u1control: version 1',
      ...lines,
    ])
    const adaptive = ['BED_MESH_CALIBRATE MESH_MIN=0,0']
    expect(
      prepareU1Gcode(adaptive, { ...policy, wholeBedMesh: false }).lines,
    ).toEqual(['; u1control: version 1', ...adaptive])
    expect(
      prepareU1Gcode(adaptive, { purifier: 'off', version: '1' }).lines,
    ).toEqual(['; u1control: version 1', ...adaptive])
    expect(adaptive).toEqual(['BED_MESH_CALIBRATE MESH_MIN=0,0'])
  })

  it('uses Python word boundaries and whitespace for mesh and offset parsing', () => {
    expect(
      prepareU1Gcode(
        [
          ' \u0085BED_MESH_CALIBRATE MESH_MIN=0,0 éZ_OFFSET=3 Z_OFFSET=٤.٢\u0085',
        ],
        policy,
      ).lines,
    ).toEqual([
      '; u1control: version 1',
      '; u1control: whole-bed mesh (was: BED_MESH_CALIBRATE MESH_MIN=0,0 éZ_OFFSET=3 Z_OFFSET=٤.٢)',
      'BED_MESH_CALIBRATE PROBE_COUNT=11,11 Z_OFFSET=٤.٢',
    ])
  })

  it('rejects invalid split-line input at the existing API boundary', () => {
    expect(() =>
      prepareU1Gcode(['BED_MESH_CALIBRATE\nMESH_MIN=0,0'], policy),
    ).toThrow(U1GcodeRefusal)
  })
})
