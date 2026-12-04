import { describe, expect, test } from 'vitest'
import {
  controlEffectMatches,
  type ControlObservation,
} from '../../packages/connector/src/control/pause-dispatcher.ts'
import { MotionRefusal } from '../../packages/connector/src/moonraker/control-motion.ts'
import {
  requireU1HeaterLimit,
  U1ConfigRefusal,
  u1ConfigSettings,
  u1ConsoleAudit,
  u1HomeAudit,
  u1JogAudit,
  u1TemperatureAudit,
  type U1Audit,
} from '../../packages/connector/src/moonraker/u1-audit.ts'
import { U1_TOOL_OBJECTS } from '../../packages/connector/src/moonraker/u1-marker.ts'
import type { ExtendedControlAction } from '../../packages/farm-protocol/src/control-actions.ts'

// Pure audit evidence only: no socket, simulator or printer is involved.
const SENT = 10
const OBSERVED = 11
const TOOLS = [0, 1, 2, 3] as const

/** The dispatcher's own judgement of what an acknowledged command left behind. */
function confirms(
  action: ExtendedControlAction,
  args: Record<string, unknown>,
  effect: ControlObservation['effect'],
) {
  return controlEffectMatches(
    action,
    args,
    {
      assignmentId: 'assignment',
      printerKey: 'printer',
      connectionGeneration: 1,
      sequence: 2,
      ready: true,
      printState: 'idle',
      readyObservedMono: OBSERVED,
      printStateObservedMono: OBSERVED,
      receivedMono: OBSERVED + 1,
      ...(effect ? { effect } : {}),
    },
    SENT,
  )
}

const NOT_A_TARGET: unknown[] = [
  undefined,
  null,
  '200',
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -1,
  200.5,
]

const unreadableStatus = (object: string): unknown[] => [
  undefined,
  null,
  'ok',
  [],
  {},
  { [object]: null },
  { [object]: {} },
  // A measured temperature is not the commanded target.
  { [object]: { temperature: 200 } },
]

describe('U1 heater command evidence', () => {
  const heaters = [
    ...TOOLS.map((tool) => ({
      action: 'set_tool_temperature' as const,
      args: { tool, target_c: 200 },
      object: U1_TOOL_OBJECTS[tool],
    })),
    {
      action: 'set_temperature' as const,
      args: { heater: 'extruder', target_c: 200 },
      object: 'extruder',
    },
    {
      action: 'set_temperature' as const,
      args: { heater: 'bed', target_c: 60 },
      object: 'heater_bed',
    },
  ]

  test.each(heaters)(
    '$action reads only $object',
    ({ action, args, object }) => {
      const audit = u1TemperatureAudit(action, args)
      expect(audit.heater).toBe(object)
      expect(audit.objects).toEqual({ [object]: ['target'] })
      // Neither response text nor a bare acknowledgement is heater evidence.
      expect(audit.response).toBeUndefined()
      expect(confirms(action, args, undefined)).toBe(false)

      const others = Object.fromEntries(
        [...U1_TOOL_OBJECTS, 'heater_bed']
          .filter((name) => name !== object)
          .map((name) => [name, { target: args.target_c }]),
      )
      expect(audit.effect(others, OBSERVED)).toBeUndefined()
      for (const status of unreadableStatus(object))
        expect(
          audit.effect(status, OBSERVED),
          JSON.stringify(status),
        ).toBeUndefined()
      for (const target of NOT_A_TARGET)
        expect(
          audit.effect({ ...others, [object]: { target } }, OBSERVED),
          String(target),
        ).toBeUndefined()

      const effect = audit.effect(
        { [object]: { target: args.target_c } },
        OBSERVED,
      )
      expect(confirms(action, args, effect)).toBe(true)
    },
  )

  test.each(heaters)(
    '$action on $object stays unconfirmed with a stale target or reading',
    ({ action, args, object }) => {
      const audit = u1TemperatureAudit(action, args)
      for (const target of [0, args.target_c - 1, args.target_c + 1]) {
        const effect = audit.effect({ [object]: { target } }, OBSERVED)
        // The reading is reported as it is, never rewritten to the request.
        expect(effect).toMatchObject({ target_c: target })
        expect(confirms(action, args, effect)).toBe(false)
      }
      // A matching target observed no later than the send proves nothing.
      for (const observedMono of [SENT - 1, SENT])
        expect(
          confirms(
            action,
            args,
            audit.effect({ [object]: { target: args.target_c } }, observedMono),
          ),
        ).toBe(false)
    },
  )

  test('one tool never confirms a command for another identity', () => {
    for (const tool of TOOLS) {
      const args = { tool, target_c: 200 }
      const effect = u1TemperatureAudit('set_tool_temperature', args).effect(
        { [U1_TOOL_OBJECTS[tool]]: { target: 200 } },
        OBSERVED,
      )
      for (const other of TOOLS)
        expect(
          confirms(
            'set_tool_temperature',
            { tool: other, target_c: 200 },
            effect,
          ),
        ).toBe(other === tool)
      expect(
        confirms(
          'set_temperature',
          { heater: 'extruder', target_c: 200 },
          effect,
        ),
      ).toBe(false)
    }
  })

  test('missing or nonfinite configured limits refuse a heat request', () => {
    for (const result of [
      undefined,
      {},
      { status: {} },
      { status: { configfile: { settings: null } } },
      { status: { configfile: { settings: [] } } },
    ])
      expect(() => u1ConfigSettings(result)).toThrow(U1ConfigRefusal)
    for (const section of [
      undefined,
      {},
      { max_temp: '300' },
      { max_temp: Number.NaN },
      { max_temp: Number.POSITIVE_INFINITY },
      { max_temp: 0 },
    ])
      expect(() =>
        requireU1HeaterLimit({ extruder1: section }, 'extruder1', 1),
      ).toThrow(U1ConfigRefusal)
    // Another tool's limit is never borrowed, and the maximum is inclusive.
    const settings = {
      extruder: { max_temp: 300 },
      extruder1: { max_temp: 250 },
    }
    expect(() => requireU1HeaterLimit(settings, 'extruder1', 250)).not.toThrow()
    for (const [heater, target] of [
      ['extruder1', 251],
      ['extruder2', 1],
    ] as const)
      expect(() => requireU1HeaterLimit(settings, heater, target)).toThrow(
        U1ConfigRefusal,
      )
  })
})

const state = {
  ready: true,
  printState: 'standby' as const,
  homedAxes: 'xyz',
  position: [100, 50, 20],
  axisMinimum: [0, 0, 0],
  axisMaximum: [200, 200, 240],
}
const settings = {
  printer: { max_velocity: 40, max_z_velocity: 12 },
  stepper_x: { position_min: 0, position_max: 200 },
  stepper_y: { position_min: 0, position_max: 200 },
  stepper_z: { position_min: 0, position_max: 240 },
}
const at = (position: unknown) => ({ toolhead: { position } })

describe('U1 motion command evidence', () => {
  test.each([
    { axis: 'x', index: 0, distance_mm: 1 },
    { axis: 'y', index: 1, distance_mm: -1 },
    { axis: 'z', index: 2, distance_mm: 0.01 },
  ])(
    'a $axis jog needs its own axis at the commanded target',
    ({ axis, index, distance_mm }) => {
      const args = { axis, distance_mm, feed: 300 }
      const audit = u1JogAudit(args, state, settings)
      const target = [...state.position]
      target[index]! += distance_mm
      expect(audit.objects).toEqual({ toolhead: ['position'] })
      expect(audit.response).toBeUndefined()

      // The pre-move position, even after the acknowledgement, is no effect.
      expect(audit.effect(at(state.position), OBSERVED)).toBeUndefined()
      // The same number on any other axis does not count.
      const wrongAxis = [...state.position]
      wrongAxis[(index + 1) % 3] = target[index]!
      expect(audit.effect(at(wrongAxis), OBSERVED)).toBeUndefined()
      for (const offset of [-0.002, 0.002]) {
        const near = [...target]
        near[index]! += offset
        expect(audit.effect(at(near), OBSERVED)).toBeUndefined()
      }

      const effect = audit.effect(at(target), OBSERVED)
      expect(confirms('jog', args, effect)).toBe(true)
      expect(confirms('home', { axes: [axis] }, effect)).toBe(false)
      expect(confirms('jog', args, audit.effect(at(target), SENT))).toBe(false)
    },
  )

  test('a missing, short or nonfinite position proves no jog', () => {
    const audit = u1JogAudit(
      { axis: 'x', distance_mm: 1, feed: 300 },
      state,
      settings,
    )
    for (const status of [
      undefined,
      null,
      {},
      { toolhead: {} },
      { toolhead: { homed_axes: 'xyz' } },
      at(null),
      at([]),
      at([101, 50]),
      at(['101', 50, 20]),
      // One bad coordinate makes the whole reading unusable.
      at([101, Number.NaN, 20]),
      at([101, 50, Number.POSITIVE_INFINITY]),
      at([101, 50, 20, Number.NEGATIVE_INFINITY]),
    ])
      expect(audit.effect(status, OBSERVED), String(status)).toBeUndefined()
  })

  test('a jog without a usable position or limits is refused', () => {
    const args = { axis: 'z', distance_mm: 1, feed: 300 }
    expect(() =>
      u1JogAudit(args, { ...state, position: [100, 50] }, settings),
    ).toThrow(MotionRefusal)
    for (const broken of [
      { ...settings, printer: { max_velocity: Number.POSITIVE_INFINITY } },
      {
        ...settings,
        printer: { max_velocity: 40, max_z_velocity: Number.NaN },
      },
      { ...settings, stepper_z: { position_min: 0 } },
      {
        ...settings,
        stepper_z: {
          position_min: Number.NEGATIVE_INFINITY,
          position_max: 240,
        },
      },
      {
        ...settings,
        stepper_z: { position_min: 0, position_max: Number.NaN },
      },
    ])
      expect(() => u1JogAudit(args, state, broken)).toThrow(U1ConfigRefusal)
  })

  test('homing needs a well-formed report naming every requested axis', () => {
    const args = { axes: ['x', 'y', 'z'] }
    const audit = u1HomeAudit(args)
    expect(audit.response).toBeUndefined()
    for (const status of [
      undefined,
      {},
      { toolhead: {} },
      { toolhead: { homed_axes: null } },
      { toolhead: { homed_axes: ['x', 'y', 'z'] } },
      { toolhead: { homed_axes: 'XYZ' } },
      { toolhead: { homed_axes: 'xyz ok' } },
      { toolhead: { homed_axes: 'xxx' } },
      { toolhead: { position: [0, 0, 0] } },
    ])
      expect(
        audit.effect(status, OBSERVED),
        JSON.stringify(status),
      ).toBeUndefined()
    const homed = { toolhead: { homed_axes: 'xyz' } }
    expect(confirms('home', args, audit.effect(homed, OBSERVED))).toBe(true)
    expect(confirms('home', args, audit.effect(homed, SENT))).toBe(false)
  })
})

describe('U1 console command evidence', () => {
  const unrelated = [
    'ok',
    '// ok',
    'T0:200.0 /200.0 B:60.0 /60.0',
    'X:101.000 Y:50.000 Z:20.000 E:0.000',
    'x:TRIGGERED y:open',
    '// probe: open',
  ]
  const hear = (audit: U1Audit, messages: readonly string[]) => {
    for (const message of messages) audit.response?.(message)
  }

  test.each([
    { line: 'M140 S0' },
    { line: 'M220 S120' },
    { line: 'M104 S200' },
    { line: 'T1', tool: 'extruder1' },
    { line: 'G28', home: u1HomeAudit({ axes: ['x', 'y', 'z'] }) },
  ])(
    'response text never confirms $line without its readback',
    ({ line, tool, home }) => {
      const audit = u1ConsoleAudit(line, tool, home)
      hear(audit, unrelated)
      for (const status of [
        undefined,
        {},
        {
          heater_bed: { target: Number.NaN },
          gcode_move: { speed_factor: Number.POSITIVE_INFINITY },
          toolhead: {},
        },
      ])
        expect(audit.effect(status, OBSERVED)).toBeUndefined()
    },
  )

  test('each tool selection is proven only by its own active extruder', () => {
    const identities = [...U1_TOOL_OBJECTS, 'extruder10', 'Extruder1', '']
    for (const tool of TOOLS) {
      const object = U1_TOOL_OBJECTS[tool]
      const audit = u1ConsoleAudit(`T${tool}`, object)
      expect(audit.objects).toEqual({ toolhead: ['extruder'] })
      for (const extruder of identities)
        expect(
          audit.effect({ toolhead: { extruder } }, OBSERVED) !== undefined,
          `T${tool} ${extruder}`,
        ).toBe(extruder === object)
      const effect = audit.effect({ toolhead: { extruder: object } }, OBSERVED)
      expect(confirms('gcode', { line: `T${tool}` }, effect)).toBe(true)
      expect(confirms('gcode', { line: `T${(tool + 1) % 4}` }, effect)).toBe(
        false,
      )
    }
  })

  test.each([
    ['M105', 'T0:nan /0.0'],
    ['M105', 'B:60.0 /inf'],
    ['M114', 'X:nan Y:0.000 Z:0.000 E:0.000'],
    ['M114', 'X:0.000 Y:inf Z:0.000 E:0.000'],
    // Reports of one named object never prove the query of another.
    [
      'QUERY_ADC NAME=extruder',
      '// ADC object "extruder1" has value 0.500000 (timestamp 1.000)',
    ],
    [
      'QUERY_FILAMENT_SENSOR SENSOR=e1',
      '// Filament Sensor e10: filament detected',
    ],
    [
      'QUERY_FILAMENT_SENSOR SENSOR=e.1',
      '// Filament Sensor ex1: filament detected',
    ],
    [
      'QUERY_FILAMENT_SENSOR SENSOR=e+',
      '// Filament Sensor ee: filament detected',
    ],
    ['QUERY_FILAMENT_SENSOR', '// Filament Sensor e0: filament detected'],
  ])('%s is not proven by %s', (line, report) => {
    const audit = u1ConsoleAudit(line)
    hear(audit, [report])
    expect(audit.effect({}, OBSERVED)).toBeUndefined()
  })

  test('a report heard by one attempt does not carry into the next', () => {
    const first = u1ConsoleAudit('M114')
    hear(first, ['X:1.000 Y:2.000 Z:3.000 E:0.000'])
    expect(first.effect({}, OBSERVED)).toBeDefined()
    expect(u1ConsoleAudit('M114').effect({}, OBSERVED)).toBeUndefined()
  })
})
