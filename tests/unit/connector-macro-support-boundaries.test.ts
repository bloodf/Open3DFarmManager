// Pure boundary coverage for the macro advertisement: no client, driver,
// socket or printer. Commands are only built, never sent.
import { describe, expect, it } from 'vitest'
import { advertisedMoonrakerMacros } from '../../packages/connector/src/control/macro-support.ts'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import {
  buildMoonrakerCommand,
  supportedMoonrakerActions,
} from '../../packages/connector/src/moonraker/commands.ts'
import { listMoonrakerMacros } from '../../packages/connector/src/moonraker/macros.ts'

const declare = (...names: string[]) =>
  names.map((name) => `gcode_macro ${name}`)

function refusal(
  action: string,
  args: Record<string, unknown>,
  objects: readonly string[],
) {
  try {
    buildMoonrakerCommand(action, args, objects)
  } catch (error) {
    expect(error).toBeInstanceOf(DriverRefusalError)
    return (error as DriverRefusalError).refusal
  }
  throw new Error(`${action} ${JSON.stringify(args)} was built`)
}

const script = (line: string) => ({
  method: 'printer.gcode.script',
  params: { script: line },
})

const LONGEST = `A${'b'.repeat(63)}`
const UNSAFE_NAMES = [
  '',
  ' ',
  `${LONGEST}b`,
  '_PRIVATE',
  '9PARK',
  ' PARK',
  'PARK ',
  'PARK X=1',
  'PARK\n',
  'PARK\r\nM112',
  'PARK\tX',
  'PARK\u0000',
  'PARK;M112',
  'PARK#',
  'PARK*71',
  'PARK=1',
  'PARK-2',
  'PARK.2',
  '{PARK}',
  'PÁRK',
]

describe('advertised macro identity', () => {
  it('keeps unknown objects apart from a known list without macros', () => {
    expect(advertisedMoonrakerMacros(undefined)).toBeUndefined()
    expect(advertisedMoonrakerMacros([])).toEqual([])
    expect(advertisedMoonrakerMacros(['extruder', 'toolhead'])).toEqual([])
  })

  it('bounds a name to 1 to 64 safe characters', () => {
    expect(advertisedMoonrakerMacros(declare('a', LONGEST))).toEqual([
      LONGEST,
      'a',
    ])
    for (const name of UNSAFE_NAMES)
      expect(
        advertisedMoonrakerMacros(declare(name, 'SAFE')),
        JSON.stringify(name),
      ).toEqual(['SAFE'])
  })

  it('reads only the exact gcode_macro section prefix', () => {
    expect(
      advertisedMoonrakerMacros([
        'PARK',
        'gcode_macro',
        'gcode_macroPARK',
        'gcode_macro  PARK',
        'gcode_macro\tPARK',
        ' gcode_macro PARK',
        'GCODE_MACRO PARK',
        'delayed_gcode PARK',
      ]),
    ).toEqual([])
  })

  it('reserves the filament macros in any case but not their look-alikes', () => {
    expect(
      advertisedMoonrakerMacros(
        declare(
          'LOAD_FILAMENT',
          'Load_Filament',
          'unload_filament',
          'LOAD_FILAMENT_2',
          'MY_UNLOAD_FILAMENT',
        ),
      ),
    ).toEqual(['LOAD_FILAMENT_2', 'MY_UNLOAD_FILAMENT'])
  })

  it('keeps case, drops repeats and ignores the order of the object list', () => {
    const objects = declare('park', 'T0', 'PARK', 'M600', 'park')
    const expected = ['M600', 'PARK', 'T0', 'park']
    expect(advertisedMoonrakerMacros(objects)).toEqual(expected)
    expect(advertisedMoonrakerMacros([...objects].reverse())).toEqual(expected)
  })

  it('returns a frozen copy and leaves the object list untouched', () => {
    const objects = Object.freeze(declare('Z', 'A'))
    const listed = advertisedMoonrakerMacros(objects)
    expect(Object.isFrozen(listed)).toBe(true)
    expect(objects).toEqual(declare('Z', 'A'))
  })

  it('caps at 50 only after rejected and repeated entries are removed', () => {
    const names = Array.from(
      { length: 51 },
      (_, i) => `M${String(i).padStart(2, '0')}`,
    )
    const noise = Array.from({ length: 50 }, (_, i) => `A${'0'.repeat(64)}${i}`)
    const objects = declare(
      ...noise,
      '_A',
      'LOAD_FILAMENT',
      ...[...names].reverse(),
      ...names,
    )
    expect(advertisedMoonrakerMacros(objects)).toEqual(names.slice(0, 50))
  })

  it('matches the list the integration API reports', () => {
    const objects = [
      'extruder',
      'GCODE_MACRO NOPE',
      ...declare(...UNSAFE_NAMES, LONGEST, 'park', 'PARK', 'PARK'),
      ...declare('Load_Filament', 'UNLOAD_FILAMENT', 'LOAD_FILAMENT_2'),
      ...declare(...Array.from({ length: 60 }, (_, i) => `N${i}`)),
    ]
    expect(advertisedMoonrakerMacros(objects)).toEqual(
      listMoonrakerMacros(objects),
    )
  })
})

describe('run_macro capability', () => {
  it('is offered only when a public macro is advertised', () => {
    expect(supportedMoonrakerActions(declare('PARK'))).toContain('run_macro')
    for (const objects of [
      [],
      ['extruder'],
      declare('_PRIVATE', `${LONGEST}b`),
      declare('LOAD_FILAMENT', 'UNLOAD_FILAMENT'),
    ])
      expect(supportedMoonrakerActions(objects)).not.toContain('run_macro')
    expect(supportedMoonrakerActions()).not.toContain('run_macro')
  })

  it('builds the advertised name exactly, with no case fallback', () => {
    const objects = declare('Park', LONGEST)
    for (const name of ['Park', LONGEST])
      expect(buildMoonrakerCommand('run_macro', { name }, objects)).toEqual(
        script(name),
      )
    for (const name of ['PARK', 'park'])
      expect(refusal('run_macro', { name }, objects)).toBe('unsupported-action')
  })

  it('refuses a name outside the advertisement even if declared', () => {
    const beyondCap = Array.from(
      { length: 51 },
      (_, i) => `M${String(i).padStart(2, '0')}`,
    )
    for (const [name, objects] of [
      ['PARK', []],
      ['PARK', declare('OTHER')],
      ['M50', declare(...beyondCap)],
      ['LOAD_FILAMENT', declare('LOAD_FILAMENT', 'PARK')],
      ['_PRIVATE', declare('_PRIVATE', 'PARK')],
      ['PARK\nM112', declare('PARK\nM112', 'PARK')],
      ['PARK X=1', declare('PARK X=1', 'PARK')],
    ] as const)
      expect(
        refusal('run_macro', { name }, objects),
        JSON.stringify(name),
      ).toBe('unsupported-action')
  })

  it('does not coerce a missing or non-string name', () => {
    const objects = declare('PARK', 'undefined', 'null')
    for (const name of [
      undefined,
      null,
      1,
      ['PARK'],
      { toString: () => 'PARK' },
    ])
      expect(refusal('run_macro', { name }, objects)).toBe('unsupported-action')
  })

  it('bounds parameters and rejects extra arguments as invalid', () => {
    const objects = declare('PARK')
    const name = 'PARK'
    const keys = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [`K${i}`, '1']),
      )
    expect(
      buildMoonrakerCommand(
        'run_macro',
        { name, params: { [`K${'k'.repeat(31)}`]: 'v'.repeat(64) } },
        objects,
      ),
    ).toEqual(script(`PARK K${'k'.repeat(31)}=${'v'.repeat(64)}`))
    expect(() =>
      buildMoonrakerCommand('run_macro', { name, params: keys(16) }, objects),
    ).not.toThrow()
    for (const args of [
      { name, params: keys(17) },
      { name, params: { [`K${'k'.repeat(32)}`]: '1' } },
      { name, params: { X: 'v'.repeat(65) } },
      { name, params: { X: '' } },
      { name, params: { X: '1 M112' } },
      { name, params: { X: '1\nM112' } },
      { name, params: { X: '1;M112' } },
      { name, params: { 'X=1 Y': '1' } },
      { name, params: 'X=1' },
      { name, script: 'M112' },
    ])
      expect(refusal('run_macro', args, objects), JSON.stringify(args)).toBe(
        'invalid-command',
      )
  })
})

describe('filament actions beside advertised macros', () => {
  it('never fall back to another macro when theirs is missing', () => {
    const objects = declare('PARK', 'LOAD_FILAMENT_2', 'MY_UNLOAD_FILAMENT')
    const supported = supportedMoonrakerActions(objects)
    for (const action of ['load_filament', 'unload_filament']) {
      expect(supported).not.toContain(action)
      expect(refusal(action, {}, objects)).toBe('unsupported-action')
    }
  })
})
