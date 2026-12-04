// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import {
  normalizeDetail,
  selectDetailObjects,
  type Fields,
} from '../../packages/connector/src/moonraker/detail-normalize.ts'
import { PrinterDetailStreamUpdate } from '../../packages/farm-protocol/src/printer-detail-stream.ts'

/** What `JSON.parse` yields for an overflowing literal such as `1e999`. */
const overflow = JSON.parse('1e999') as number
const unknowns: [string, unknown][] = [
  ['missing', undefined],
  ['null', null],
  ['text', '1'],
  ['boolean', true],
  ['object', {}],
  ['NaN', Number.NaN],
  ['+Infinity', overflow],
  ['-Infinity', -overflow],
]

const run = (name: string, value: Fields) =>
  normalizeDetail(new Map([[name, value]]))

/** The strict wire schema drops the whole frame on one bad value. */
function accepted({ detail, capabilities }: ReturnType<typeof run>) {
  return PrinterDetailStreamUpdate.safeParse({
    v: 1,
    t: 'detail.update',
    printerKey: 'printer-bounds',
    seq: 0,
    capabilities,
    detail,
  }).success
}

describe.each(unknowns)('%s readings stay unknown', (_, bad) => {
  it('omits a speed or flow factor and keeps the frame valid', () => {
    const result = run('gcode_move', {
      speed_factor: bad,
      extrude_factor: bad,
    })
    expect(result.detail).not.toHaveProperty('speedFactor')
    expect(result.detail).not.toHaveProperty('flowFactor')
    expect(result.capabilities).not.toContain('speed')
    expect(result.capabilities).not.toContain('flow')
    expect(accepted(result)).toBe(true)
  })

  it('never reports a heater temperature, target or power as zero', () => {
    const unread = run('extruder', { temperature: bad, target: 200 })
    expect(unread.detail).not.toHaveProperty('heaters')
    expect(unread.capabilities).not.toContain('heaters')

    const partial = run('temperature_sensor chamber', {
      temperature: 31.5,
      target: bad,
      power: bad,
    })
    expect(partial.detail.heaters).toStrictEqual([
      { name: 'chamber', temperature: 31.5 },
    ])
    expect(accepted(partial)).toBe(true)
  })

  it('never reports an unread fan, light or output as off', () => {
    for (const result of [
      run('fan', { speed: bad }),
      run('output_pin caselight', { value: bad }),
      run('neopixel bar', { color_data: [[1, bad, 0, 0]] }),
    ]) {
      expect(result.detail).toStrictEqual({})
      expect(accepted(result)).toBe(true)
    }
    expect(run('fan', { speed: 0.5, rpm: bad }).detail.fans).toStrictEqual([
      { name: 'fan', speed: 0.5 },
    ])
    expect(
      run('led bar', { color_data: [[1, 0, 0, bad]] }).detail.lights,
    ).toStrictEqual([{ name: 'bar', red: 1, green: 0, blue: 0 }])
  })

  it('omits a position or offset with an unread coordinate', () => {
    const position = run('toolhead', {
      position: [10, bad, 5, 0],
      homed_axes: 'xyz',
    })
    expect(position.detail).not.toHaveProperty('toolhead')
    expect(position.capabilities).not.toContain('motion')

    const offsets = run('gcode_move', { homing_origin: [0, 0, bad, 0] })
    expect(offsets.detail).not.toHaveProperty('offsets')
    expect(offsets.capabilities).not.toContain('offsets')
  })

  it('omits unread job counters', () => {
    const result = run('print_stats', {
      state: 'printing',
      filament_used: bad,
      print_duration: bad,
      info: { current_layer: bad, total_layer: bad },
    })
    expect(result.detail.print).toStrictEqual({
      state: 'printing',
      message: '',
    })
    expect(accepted(result)).toBe(true)
  })

  it('never invents a flat bed mesh point or bound', () => {
    const mesh = {
      mesh_min: [0, 0],
      mesh_max: [200, 200],
      mesh_matrix: [
        [0.1, 0.2],
        [0.3, 0.4],
      ],
    }
    for (const broken of [
      { mesh_min: [0, bad] },
      { mesh_max: [bad, 200] },
      {
        mesh_matrix: [
          [0.1, bad],
          [0.3, 0.4],
        ],
      },
    ]) {
      const result = run('bed_mesh', { ...mesh, ...broken })
      expect(result.detail).not.toHaveProperty('bedMesh')
      expect(accepted(result)).toBe(true)
    }
    const probed = run('bed_mesh', { ...mesh, probed_matrix: [[0.1, bad]] })
    expect(probed.detail.bedMesh).toMatchObject({ rows: mesh.mesh_matrix })
    expect(probed.detail.bedMesh).not.toHaveProperty('probed')
    expect(accepted(probed)).toBe(true)
  })
})

describe('valid readings are unchanged', () => {
  it('keeps real zeros and the existing clamps', () => {
    const result = normalizeDetail(
      new Map<string, Fields>([
        ['extruder', { temperature: 0, target: 0, power: 1.5 }],
        ['fan', { speed: -1, rpm: 0 }],
        ['output_pin beeper', { value: 0 }],
        ['led bar', { color_data: [[0, 0, 2, 0]] }],
        [
          'gcode_move',
          {
            speed_factor: -1,
            extrude_factor: 0,
            homing_origin: [0, 0, -0.5, 0],
          },
        ],
        ['toolhead', { position: [0, 0, 0, 0], homed_axes: '' }],
        [
          'print_stats',
          {
            state: 'standby',
            filament_used: 0,
            print_duration: 0,
            info: { current_layer: 0, total_layer: 0 },
          },
        ],
      ]),
    )
    expect(result.detail).toMatchObject({
      heaters: [{ name: 'extruder', temperature: 0, target: 0, power: 1 }],
      fans: [{ name: 'fan', speed: 0, rpm: 0 }],
      outputs: [{ name: 'beeper', value: 0 }],
      lights: [{ name: 'bar', red: 0, green: 0, blue: 1, white: 0 }],
      speedFactor: 0,
      flowFactor: 0,
      offsets: [0, 0, -0.5],
      toolhead: { position: [0, 0, 0, 0], homedAxes: [] },
      print: {
        filamentUsedMm: 0,
        elapsedSeconds: 0,
        currentLayer: 0,
        totalLayers: 0,
      },
    })
    expect(accepted(result)).toBe(true)
  })
})

describe('heater object names', () => {
  it('does not treat an extruder stepper as a heater', () => {
    expect(
      selectDetailObjects([
        'extruder',
        'extruder1',
        'extruder_stepper belted',
        'heater_bed',
      ]),
    ).toStrictEqual(['extruder', 'extruder1', 'heater_bed'])
    const result = run('extruder_stepper belted', { pressure_advance: 0.04 })
    expect(result.detail).toStrictEqual({})
    expect(result.capabilities).not.toContain('heaters')
  })
})
