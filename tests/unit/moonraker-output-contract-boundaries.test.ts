import { describe, expect, it, vi } from 'vitest'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import {
  buildMoonrakerCommand,
  supportedMoonrakerActions,
} from '../../packages/connector/src/moonraker/commands.ts'
import {
  fanNames,
  ledNames,
  ledScript,
  namedFanScript,
  OutputRefused,
  pinNames,
  pinScript,
  type OutputRefusalReason,
} from '../../packages/connector/src/moonraker/control-outputs.ts'

// Pure builders with an in-process dispatch double; nothing is opened or sent.
const OBJECTS = [
  'fan_generic exhaust',
  'controller_fan electronics',
  'neopixel chamber_led',
  'output_pin caselight',
]
const led = { name: 'chamber_led', r: 0, g: 0, b: 0 }
const pin = { name: 'caselight', value: 1 }

/** Hands `build`'s result to a fake dispatch and expects a typed refusal. */
function expectRefused(
  build: () => unknown,
  refusal: OutputRefusalReason,
  type: typeof DriverRefusalError | typeof OutputRefused = OutputRefused,
) {
  const dispatch = vi.fn()
  let thrown: unknown
  try {
    dispatch(build())
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(type)
  expect(thrown).toMatchObject({ refusal })
  expect(dispatch).not.toHaveBeenCalled()
}

describe('missing output identity', () => {
  it('rejects a command that does not name its output', () => {
    for (const args of [undefined, null, {}, { r: 0, g: 0, b: 0 }])
      expectRefused(() => ledScript(args, OBJECTS), 'invalid-command')
    for (const args of [undefined, null, {}, { value: 1 }])
      expectRefused(() => pinScript(args, OBJECTS), 'invalid-command')
    for (const name of ['', 'a'.repeat(65), 'exhaust\nM112', 'exhaust SPEED=1'])
      expectRefused(() => namedFanScript(name, 255, OBJECTS), 'invalid-command')
  })

  it('requires the exact listed name of the matching section type', () => {
    // Prefix, different case, and names owned by another output kind.
    for (const name of ['exhaus', 'Exhaust', 'caselight', 'chamber_led'])
      expectRefused(
        () => namedFanScript(name, 255, OBJECTS),
        'unsupported-action',
      )
    for (const name of ['chamber', 'Chamber_led', 'exhaust', 'caselight'])
      expectRefused(
        () => ledScript({ ...led, name }, OBJECTS),
        'unsupported-action',
      )
    for (const name of ['case', 'CaseLight', 'electronics', 'chamber_led'])
      expectRefused(
        () => pinScript({ ...pin, name }, OBJECTS),
        'unsupported-action',
      )
  })

  it('takes no identity from nameless or malformed object entries', () => {
    const objects = [
      'fan_generic',
      'led ',
      'output_pin',
      'fan_generic two words',
      'neopixel  doubled',
      'output_pin bad;name',
      `output_pin ${'a'.repeat(65)}`,
    ]
    expect(fanNames(objects)).toEqual([])
    expect(ledNames(objects)).toEqual([])
    expect(pinNames(objects)).toEqual([])
    for (const action of ['set_led', 'set_pin'])
      expect(supportedMoonrakerActions(objects)).not.toContain(action)
  })
})

describe('invalid values', () => {
  it('rejects LED channels outside integer 0-255 on every channel', () => {
    for (const channel of ['r', 'g', 'b', 'w'])
      for (const value of [-1, 256, 0.5, NaN, Infinity, '1', null, true])
        expectRefused(
          () => ledScript({ ...led, [channel]: value }, OBJECTS),
          'invalid-command',
        )
  })

  it('rejects pin values that are not a finite number from 0 to 1', () => {
    for (const value of [
      -0.001,
      1.001,
      NaN,
      Infinity,
      -Infinity,
      '1',
      null,
      true,
      undefined,
    ])
      expectRefused(
        () => pinScript({ ...pin, value }, OBJECTS),
        'invalid-command',
      )
    expectRefused(
      () => pinScript({ ...pin, cycle_time: 1 }, OBJECTS),
      'invalid-command',
    )
  })

  it('writes the 0 and 1 limits without exponent notation', () => {
    expect(pinScript({ ...pin, value: 0 }, OBJECTS)).toBe(
      'SET_PIN PIN=caselight VALUE=0',
    )
    expect(pinScript({ ...pin, value: 1e-7 }, OBJECTS)).toBe(
      'SET_PIN PIN=caselight VALUE=0',
    )
    expect(pinScript(pin, OBJECTS)).toBe('SET_PIN PIN=caselight VALUE=1')
    expect(ledScript({ ...led, r: 255, w: 0 }, OBJECTS)).toBe(
      'SET_LED LED=chamber_led RED=1 GREEN=0 BLUE=0 WHITE=0 TRANSMIT=1 SYNC=0',
    )
  })

  it('rejects named fan arguments before building a script', () => {
    for (const args of [
      { fan: 'exhaust' },
      { fan: 'exhaust', percent: -1 },
      { fan: 'exhaust', percent: 101 },
      { fan: 'exhaust', percent: 50.5 },
      { fan: 'exhaust', percent: NaN },
      { fan: 'exhaust', percent: '50' },
      { fan: 'exhaust', percent: 50, speed: 1 },
      { percent: 50 },
    ])
      expectRefused(
        () => buildMoonrakerCommand('set_fan', args, OBJECTS),
        'invalid-command',
        DriverRefusalError,
      )
  })
})

describe('disabled capability', () => {
  it('neither advertises nor builds outputs the printer does not list', () => {
    // Unknown list, and a detected printer with only unrelated sections.
    for (const objects of [[], ['gcode', 'extruder', 'temperature_fan mcu']]) {
      expect(supportedMoonrakerActions(objects)).not.toContain('set_led')
      expect(supportedMoonrakerActions(objects)).not.toContain('set_pin')
      expectRefused(
        () => buildMoonrakerCommand('set_led', led, objects),
        'unsupported-action',
      )
      expectRefused(
        () => buildMoonrakerCommand('set_pin', pin, objects),
        'unsupported-action',
      )
      expectRefused(
        () =>
          buildMoonrakerCommand(
            'set_fan',
            { fan: 'exhaust', percent: 50 },
            objects,
          ),
        'unsupported-action',
      )
    }
  })

  it('keeps one output kind from enabling another', () => {
    expect(supportedMoonrakerActions(['led status'])).not.toContain('set_pin')
    expect(supportedMoonrakerActions(['output_pin psu'])).not.toContain(
      'set_led',
    )
    expectRefused(
      () => buildMoonrakerCommand('set_pin', pin, ['neopixel caselight']),
      'unsupported-action',
    )
    expectRefused(
      () => buildMoonrakerCommand('set_led', led, ['output_pin chamber_led']),
      'unsupported-action',
    )
  })
})
