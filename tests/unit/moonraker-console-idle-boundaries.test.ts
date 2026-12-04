/**
 * Boundaries of the idle Moonraker console guard (issues #576 and #668).
 *
 * The guard is called directly with hand-built evidence, so no socket is
 * opened, no command is sent and no printer is contacted. The cases follow the
 * documented idle console policy: a linear move is limited to 50 mm at
 * 150 mm/s and 10 mm of filament, extrusion needs a hot and extrusion-enabled
 * tool, a heater target respects the configured `max_temp`, unhomed axes are
 * always refused and the bounds come from the Klipper `configfile`. Unknown or
 * malformed evidence never produces an executable script.
 */
import { describe, expect, it } from 'vitest'
import {
  guardIdleConsole,
  idleConsoleQueryWire,
} from '../../packages/connector/src/moonraker/console-idle.ts'
import {
  buildConsoleScript,
  ConsoleRefusal,
  type ConsoleRefusalCode,
} from '../../packages/connector/src/moonraker/control-console.ts'

/** The live evidence of an idle printer, as the guard expects to read it. */
const idleStatus = (): Record<string, unknown> => ({
  webhooks: { state: 'ready' },
  print_stats: { state: 'standby' },
  toolhead: {
    homed_axes: 'xyz',
    position: [100, 100, 100, 0],
    extruder: 'extruder',
  },
  gcode_move: {
    absolute_coordinates: true,
    absolute_extrude: true,
    gcode_position: [100, 100, 100, 0],
    speed: 50,
    speed_factor: 1,
    extrude_factor: 1,
  },
  extruder: { temperature: 200, can_extrude: true },
})

/** The live evidence, with one status field replaced per case. */
const live = (status: Record<string, unknown> = {}) => ({
  status: { ...idleStatus(), ...status },
})

/** The configfile evidence, with one section replaced per case. */
const config = (settings: Record<string, unknown> = {}) => ({
  status: {
    configfile: {
      settings: {
        stepper_x: { position_min: 0, position_max: 200 },
        stepper_y: { position_min: 0, position_max: 200 },
        stepper_z: { position_min: 0, position_max: 200 },
        extruder: { max_temp: 250 },
        heater_bed: { max_temp: 120 },
        ...settings,
      },
    },
  },
})

/** The refusal code of a line, or 'sent' when the guard allows it. */
const decision = (
  line: string,
  state: unknown = live(),
  settings: unknown = config(),
): ConsoleRefusalCode | 'sent' => {
  try {
    guardIdleConsole(line, state, settings)
    return 'sent'
  } catch (error) {
    if (error instanceof ConsoleRefusal) return error.code
    throw error
  }
}

/** The refusal code of a line that must be refused. */
const refused = (
  line: string,
  state: unknown,
  settings: unknown,
): ConsoleRefusalCode => {
  try {
    guardIdleConsole(line, state, settings)
  } catch (error) {
    if (error instanceof ConsoleRefusal) return error.code
    throw error
  }
  throw new Error(`expected "${line}" to be refused`)
}

const toolhead = (overrides: Record<string, unknown> = {}) => ({
  homed_axes: 'xyz',
  position: [100, 100, 100, 0],
  extruder: 'extruder',
  ...overrides,
})

const gcodeMove = (overrides: Record<string, unknown> = {}) => ({
  absolute_coordinates: true,
  absolute_extrude: true,
  gcode_position: [100, 100, 100, 0],
  speed: 50,
  speed_factor: 1,
  extrude_factor: 1,
  ...overrides,
})

describe('the idle evidence query', () => {
  it('asks only for the objects the guard needs, plus the real extruders', () => {
    const wire = JSON.parse(
      idleConsoleQueryWire(12, [
        'webhooks',
        'print_stats',
        'toolhead',
        'gcode_move',
        'extruder',
        'extruder1',
        'configfile',
        'gcode_macro PRINT',
      ]),
    )
    expect(wire).toEqual({
      jsonrpc: '2.0',
      id: 12,
      method: 'printer.objects.query',
      params: {
        objects: {
          webhooks: ['state'],
          print_stats: ['state'],
          toolhead: ['homed_axes', 'position', 'extruder'],
          gcode_move: [
            'absolute_coordinates',
            'absolute_extrude',
            'gcode_position',
            'speed',
            'speed_factor',
            'extrude_factor',
          ],
          extruder: ['temperature', 'can_extrude'],
          extruder1: ['temperature', 'can_extrude'],
        },
      },
    })
  })

  it('never puts an unknown object name into the query', () => {
    for (const name of [
      'extruder0',
      'Extruder',
      'extruder;RESTART',
      'my_macro',
      '__proto__',
      'constructor',
    ])
      expect(idleConsoleQueryWire(12, [name])).not.toContain(name)
  })
})

describe('a printer that is not idle', () => {
  it('refuses every guarded command while the printer is printing or paused', () => {
    for (const state of ['printing', 'paused', 'error'])
      for (const line of [
        'G28',
        'G1 X110 F3000',
        'M104 S200',
        'M140 S60',
        'BED_MESH_CALIBRATE',
      ])
        expect(refused(line, live({ print_stats: { state } }), config())).toBe(
          'unknown-state',
        )
  })

  it('refuses while the printer is not ready', () => {
    for (const state of ['startup', 'shutdown', 'error'])
      expect(
        refused('G1 X110 F3000', live({ webhooks: { state } }), config()),
      ).toBe('unknown-state')
  })

  it('refuses a state it cannot read', () => {
    for (const state of [
      undefined,
      null,
      {},
      { status: {} },
      live({ webhooks: undefined }),
      live({ print_stats: undefined }),
      live({ toolhead: undefined }),
      live({
        toolhead: { position: [100, 100, 100, 0], extruder: 'extruder' },
      }),
    ])
      expect(refused('G1 X110 F3000', state, config())).toBe('unknown-state')
    // Homing needs a fresh state too, even without configured bounds.
    expect(refused('G28', undefined, config())).toBe('unknown-state')
  })

  it('refuses a move whose motion evidence is missing', () => {
    for (const gcode of [undefined, null, {}, 'standby', []])
      expect(
        refused('G1 X110 F3000', live({ gcode_move: gcode }), config()),
      ).toBe('unknown-state')
  })
})

describe('missing homing', () => {
  it('refuses a move on an axis that is not homed', () => {
    for (const axes of ['', 'z', 'yz'])
      expect(
        refused(
          'G1 X110 F3000',
          live({ toolhead: toolhead({ homed_axes: axes }) }),
          config(),
        ),
      ).toBe('unhomed')
    expect(
      refused(
        'G1 Z110 F3000',
        live({ toolhead: toolhead({ homed_axes: 'xy' }) }),
        config(),
      ),
    ).toBe('unhomed')
    expect(
      refused(
        'BED_MESH_CALIBRATE',
        live({ toolhead: toolhead({ homed_axes: 'xy' }) }),
        config(),
      ),
    ).toBe('unhomed')
  })

  it('keeps the user-facing reason of an unhomed axis', () => {
    expect(() =>
      guardIdleConsole(
        'G1 X110 F3000',
        live({ toolhead: toolhead({ homed_axes: 'yz' }) }),
        config(),
      ),
    ).toThrow('Eixo não referenciado')
  })

  it('refuses a homing report it cannot read', () => {
    for (const axes of ['XY', 'xyxz', 'x y', 'x,y', 3, null])
      expect(
        refused(
          'G1 X110 F3000',
          live({ toolhead: toolhead({ homed_axes: axes }) }),
          config(),
        ),
      ).toBe('unknown-state')
  })

  it('allows a move of an axis that is homed', () => {
    expect(
      decision(
        'G1 X110 F3000',
        live({ toolhead: toolhead({ homed_axes: 'xy' }) }),
        config(),
      ),
    ).toBe('sent')
  })
})

describe('missing configuration', () => {
  it('refuses a guarded command when the configfile cannot be read', () => {
    for (const settings of [
      undefined,
      null,
      {},
      { status: {} },
      { status: { configfile: {} } },
      { status: { configfile: { settings: null } } },
      { status: { configfile: { settings: [] } } },
      { status: { configfile: { settings: 'stepper_x' } } },
    ])
      expect(refused('G1 X110 F3000', live(), settings)).toBe('unknown-state')
  })

  it('homes without configured bounds', () => {
    // Homing is the structured `home` action: it needs no travel bounds.
    expect(() => guardIdleConsole('G28', live(), undefined)).not.toThrow()
    expect(() => guardIdleConsole('G28 X Y', live(), undefined)).not.toThrow()
  })

  it('denies a move whose axis has no bounds', () => {
    for (const [section, axis] of [
      ['stepper_x', 'X'],
      ['stepper_y', 'Y'],
      ['stepper_z', 'Z'],
    ] as const) {
      expect(
        refused(
          `G1 ${axis}110 F3000`,
          live(),
          config({ [section]: undefined }),
        ),
      ).toBe('limit')
      expect(
        refused(
          `G1 ${axis}110 F3000`,
          live(),
          config({ [section]: { position_min: 0 } }),
        ),
      ).toBe('limit')
    }
  })

  it('denies bounds that are not an increasing range', () => {
    for (const bounds of [
      { position_min: 200, position_max: 0 },
      { position_min: 100, position_max: 100 },
      { position_min: 0, position_max: '200' },
      { position_min: null, position_max: 200 },
    ])
      expect(
        refused('G1 X110 F3000', live(), config({ stepper_x: bounds })),
      ).toBe('limit')
  })

  it('denies a heater with no configured limit', () => {
    expect(refused('M104 S200', live(), config({ extruder: undefined }))).toBe(
      'limit',
    )
    expect(refused('M140 S60', live(), config({ heater_bed: undefined }))).toBe(
      'limit',
    )
  })
})

describe('nonfinite boundaries', () => {
  it('denies a move whose bounds are not finite numbers', () => {
    for (const bounds of [
      { position_min: 0, position_max: Number.POSITIVE_INFINITY },
      { position_min: 0, position_max: Number.NEGATIVE_INFINITY },
      { position_min: Number.NaN, position_max: 200 },
      { position_min: 0, position_max: Number.NaN },
      {
        position_min: Number.POSITIVE_INFINITY,
        position_max: Number.POSITIVE_INFINITY,
      },
      { position_min: 0 },
    ])
      expect(
        refused('G1 X110 F3000', live(), config({ stepper_x: bounds })),
      ).toBe('limit')
  })

  it('denies a heater limit that is not a finite positive number', () => {
    for (const limit of [
      { max_temp: Number.POSITIVE_INFINITY },
      { max_temp: Number.NEGATIVE_INFINITY },
      { max_temp: Number.NaN },
      { max_temp: 0 },
      { max_temp: -1 },
      { max_temp: '250' },
    ])
      expect(refused('M104 S200', live(), config({ extruder: limit }))).toBe(
        'limit',
      )
  })

  it('denies a mesh area that is not finite', () => {
    for (const mesh of [
      { mesh_min: [0, 0], mesh_max: [Number.POSITIVE_INFINITY, 180] },
      { mesh_min: '0, NaN', mesh_max: [180, 180] },
      { mesh_min: [0, 0], mesh_max: '180, Infinity' },
      { mesh_min: [0], mesh_max: [180, 180] },
      { mesh_min: [0, 0], mesh_max: [180, 180, 180] },
      { mesh_min: [0, 0] },
    ])
      expect(
        refused('BED_MESH_CALIBRATE', live(), config({ bed_mesh: mesh })),
      ).toBe('limit')
  })

  it('denies a motion evidence that is not finite', () => {
    for (const gcode of [
      gcodeMove({ speed: Number.POSITIVE_INFINITY }),
      gcodeMove({ speed: Number.NaN }),
      gcodeMove({ speed: 0 }),
      gcodeMove({ speed_factor: Number.POSITIVE_INFINITY }),
      gcodeMove({ speed_factor: 0 }),
      gcodeMove({ extrude_factor: Number.POSITIVE_INFINITY }),
      gcodeMove({ gcode_position: [100, 100, 100, Number.NaN] }),
      gcodeMove({ gcode_position: [100, 100, 100] }),
    ])
      expect(
        refused('G1 X110 F3000', live({ gcode_move: gcode }), config()),
      ).toBe('unknown-state')
  })

  it('denies a position that is not finite', () => {
    expect(
      refused(
        'G1 X110 F3000',
        live({
          toolhead: toolhead({
            position: [100, Number.POSITIVE_INFINITY, 100, 0],
          }),
        }),
        config(),
      ),
    ).toBe('unknown-state')
    expect(
      refused(
        'G1 X110 F3000',
        live({ toolhead: toolhead({ position: [100, 100] }) }),
        config(),
      ),
    ).toBe('unknown-state')
  })
})

describe('the documented idle limits', () => {
  it('allows a move of exactly 50 mm and denies more', () => {
    expect(decision('G1 X150 F3000')).toBe('sent')
    expect(refused('G1 X151 F3000', live(), config())).toBe('limit')
    expect(decision('G1 X130 Y130 F3000')).toBe('sent')
    expect(refused('G1 X140 Y140 F3000', live(), config())).toBe('limit')
  })

  it('allows a feed of exactly 150 mm/s and denies more', () => {
    expect(decision('G1 X110 F9000')).toBe('sent')
    expect(refused('G1 X110 F9001', live(), config())).toBe('limit')
    expect(
      decision(
        'G1 X110',
        live({ gcode_move: gcodeMove({ speed: 150 }) }),
        config(),
      ),
    ).toBe('sent')
    expect(
      refused(
        'G1 X110',
        live({ gcode_move: gcodeMove({ speed: 150.5 }) }),
        config(),
      ),
    ).toBe('limit')
    expect(
      decision(
        'G1 X110',
        live({ gcode_move: gcodeMove({ speed: 100, speed_factor: 1.5 }) }),
        config(),
      ),
    ).toBe('sent')
    expect(
      refused(
        'G1 X110',
        live({ gcode_move: gcodeMove({ speed: 100, speed_factor: 1.6 }) }),
        config(),
      ),
    ).toBe('limit')
  })

  it('allows exactly 10 mm of filament and denies more', () => {
    expect(decision('G1 E10 F3000')).toBe('sent')
    expect(refused('G1 E11 F3000', live(), config())).toBe('limit')
  })

  it('applies the extrusion factor to the filament limit', () => {
    const scaled = live({ gcode_move: gcodeMove({ extrude_factor: 2 }) })
    expect(decision('G1 E5 F3000', scaled, config())).toBe('sent')
    expect(refused('G1 E6 F3000', scaled, config())).toBe('limit')
  })

  it('allows a heater target equal to the configured maximum', () => {
    expect(decision('M104 S250')).toBe('sent')
    expect(decision('M109 S250')).toBe('sent')
    expect(decision('M140 S120')).toBe('sent')
    expect(decision('M190 S120')).toBe('sent')
    expect(refused('M104 S251', live(), config())).toBe('limit')
    expect(refused('M109 S251', live(), config())).toBe('limit')
    expect(refused('M140 S121', live(), config())).toBe('limit')
    expect(refused('M190 S121', live(), config())).toBe('limit')
  })

  it('allows a heater target of zero', () => {
    expect(decision('M104 S0')).toBe('sent')
    expect(decision('M140 S0')).toBe('sent')
  })

  it('keeps a mesh area inside the axis bounds', () => {
    const mesh = (min: [number, number], max: [number, number]) => ({
      mesh_min: min,
      mesh_max: max,
    })
    expect(
      decision(
        'BED_MESH_CALIBRATE',
        live(),
        config({ bed_mesh: mesh([0, 0], [200, 200]) }),
      ),
    ).toBe('sent')
    expect(
      refused(
        'BED_MESH_CALIBRATE',
        live(),
        config({ bed_mesh: mesh([-10, -10], [180, 180]) }),
      ),
    ).toBe('limit')
    expect(
      refused(
        'BED_MESH_CALIBRATE',
        live(),
        config({ bed_mesh: mesh([20, 20], [20, 180]) }),
      ),
    ).toBe('limit')
    expect(
      decision(
        'BED_MESH_CALIBRATE',
        live(),
        config({ bed_mesh: mesh([20, 20], [180, 180]) }),
      ),
    ).toBe('sent')
  })
})

describe('the two position reports', () => {
  it('bounds the target it derives from the toolhead position', () => {
    // The guard applies the requested change to the reported position, the
    // same model the structured `jog` action uses. While the toolhead settles
    // the commanded and the reported position can disagree, and the derived
    // target is then the one that is bounded.
    const settling = live({
      toolhead: toolhead({ position: [190, 100, 100, 0] }),
      gcode_move: gcodeMove({ gcode_position: [200, 100, 100, 0] }),
    })
    expect(decision('G1 X195 F3000', settling, config())).toBe('sent')
    expect(refused('G1 X301 F3000', settling, config())).toBe('limit')
    // Known limitation, referred to the coordinator: the absolute coordinate
    // the operator asked for is not bounded on its own while the two reports
    // disagree, so it can sit outside the configured travel. Klipper refuses
    // such a move itself; the Connector does not see that refusal.
    expect(decision('G1 X205 F3000', settling, config())).toBe('sent')
  })

  it('refuses a position outside the configured travel', () => {
    const outside = live({
      toolhead: toolhead({ position: [250, 100, 100, 0] }),
      gcode_move: gcodeMove({ gcode_position: [250, 100, 100, 0] }),
    })
    expect(refused('G1 X110 F3000', outside, config())).toBe('limit')
  })
})

describe('a smuggled command', () => {
  it('never turns a smuggled command into a script', () => {
    for (const line of [
      'G1 X110;M112',
      'G1 X110 ;M112',
      'G1 X110;RESTART',
      'G1 X110"M112"',
      'M104 S200;M112',
      'M140 S60;RESTART',
      'G28;M112',
      'G28 X;M112',
      'G28 X Y;M112',
      'G1 X110\nM112',
      'G1 X110*42',
      'M104 S200*42',
      'G1 X110 X110;M112',
      'G1 X110 E5;M112',
    ]) {
      expect(refused(line, live(), config())).toBe('invalid')
      expect(() => buildConsoleScript({ line })).toThrow(ConsoleRefusal)
    }
  })

  it('keeps a well-formed line as the only script it can produce', () => {
    expect(buildConsoleScript({ line: 'G1 X110 F3000' })).toBe('G1 X110 F3000')
  })
})

describe('the extrusion evidence', () => {
  it('refuses an extrusion without a hot, extrusion-enabled tool', () => {
    expect(
      refused(
        'G1 E5 F3000',
        live({ extruder: { temperature: 200, can_extrude: false } }),
        config(),
      ),
    ).toBe('unknown-state')
    expect(
      refused(
        'G1 E5 F3000',
        live({ extruder: { temperature: 400, can_extrude: true } }),
        config(),
      ),
    ).toBe('unknown-state')
    expect(
      refused('G1 E5 F3000', live({ extruder: undefined }), config()),
    ).toBe('unknown-state')
    expect(
      refused(
        'G1 E5 F3000',
        live({ extruder: { temperature: '200', can_extrude: true } }),
        config(),
      ),
    ).toBe('unknown-state')
  })

  it('names the tool the printer reports', () => {
    const tool = live({
      toolhead: toolhead({ extruder: 'extruder1' }),
      extruder1: { temperature: 200, can_extrude: true },
    })
    expect(refused('M104 S200', tool, config())).toBe('limit')
    expect(
      decision('M104 S200', tool, config({ extruder1: { max_temp: 250 } })),
    ).toBe('sent')
  })

  it('refuses a tool name the guard cannot bound', () => {
    expect(
      refused(
        'M104 S200',
        live({ toolhead: toolhead({ extruder: 'my_tool' }) }),
        config(),
      ),
    ).toBe('unknown-state')
  })
})
