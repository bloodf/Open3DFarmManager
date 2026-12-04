import { describe, expect, it } from 'vitest'
import {
  buildMacroScript,
  macroParamsAllowed,
  parseMacroParams,
  readMacroParams,
} from '../../packages/connector/src/moonraker/control-macros.ts'
import {
  MacroName,
  MacroParamName,
  MacroParamValue,
} from '../../packages/farm-protocol/src/control-actions.ts'

/**
 * Boundary coverage for the macro parameter reader.
 *
 * The reader turns a Moonraker `configfile` result into the parameters each
 * advertised macro reads. Everything it reports reaches the browser and the
 * Connector's invocation check, so the reader must fail closed: a malformed
 * config, an unsafe name or an unsafe default yields nothing rather than a
 * guess, and it never widens what a macro may be invoked with.
 */

/** A configfile query result shaped as Moonraker answers it. */
const config = (sections: Record<string, unknown>) => ({
  status: { configfile: { config: sections } },
})

/** Every default the reader may advertise, from one body per default. */
const defaultBodies = [
  '{params.A|default(60)}',
  '{params.A|default(210.5)}',
  '{params.A|default(-5)}',
  '{params.A|default(007)}',
  "{params.A|default('go')}",
  '{params.A|default("go")}',
  '{params.A|default(1)|int}',
  '{params.A|default(60)|float}',
]

describe('macro parameter reader: malformed config', () => {
  it('yields an empty map for every malformed configfile shape', () => {
    const malformed: unknown[] = [
      undefined,
      null,
      'config',
      42,
      [],
      { status: null },
      { status: 'ready' },
      { status: {} },
      { status: { configfile: null } },
      { status: { configfile: {} } },
      { status: { configfile: { config: null } } },
      { status: { configfile: { config: 'config' } } },
      { status: { configfile: { config: 1 } } },
      { status: { configfile: { config: [] } } },
      { status: { configfile: { config: { 'gcode_macro A': 'G28' } } } },
    ]
    for (const result of malformed)
      expect(readMacroParams(result, ['A'])).toEqual({})
  })

  it('never mixes a readable section with a malformed one', () => {
    // One section the reader cannot understand makes the whole result
    // unreadable. A partly understood config must not half-widen the map.
    expect(
      readMacroParams(
        config({
          'gcode_macro A': { gcode: '{params.X}' },
          'gcode_macro B': { gcode: 'G28' },
          broken: 5,
        }),
        ['A', 'B'],
      ),
    ).toEqual({})
  })

  it('reads only macro sections, never other config sections', () => {
    const map = readMacroParams(
      config({
        printer: { kinematics: 'corexy' },
        extruder: { sensor_type: 'BTT' },
        'gcode_macro A': { gcode: '{params.X}' },
      }),
      ['A', 'printer', 'extruder'],
    )
    expect(Object.keys(map)).toEqual(['A'])
    expect(map.A).toEqual([{ name: 'X' }])
  })

  it('treats a macro whose body is not a string as declaring no parameter', () => {
    for (const section of [
      { gcode: 5 },
      { gcode: null },
      { gcode: ['{params.X}'] },
      { gcode: { body: '{params.X}' } },
      {},
    ]) {
      const map = readMacroParams(config({ 'gcode_macro A': section }), ['A'])
      expect(map.A).toBeUndefined()
      // An undetected body never widens a run: no parameter is accepted.
      expect(macroParamsAllowed(map, 'A', { X: '1' })).toBe(false)
      expect(macroParamsAllowed(map, 'A', undefined)).toBe(true)
    }
  })

  it('reads a macro whose section is spelled in another case', () => {
    const map = readMacroParams(
      config({ 'gcode_macro print_start': { gcode: '{params.A}' } }),
      ['PRINT_START'],
    )
    expect(map.PRINT_START).toEqual([{ name: 'A' }])
  })

  it('gives each macro its own body when two sections differ only in case', () => {
    const map = readMacroParams(
      config({
        'gcode_macro PRINT_START': { gcode: '{params.UPPER}' },
        'gcode_macro print_start': { gcode: '{params.LOWER}' },
      }),
      ['PRINT_START', 'print_start'],
    )
    expect(map.PRINT_START).toEqual([{ name: 'UPPER' }])
    expect(map.print_start).toEqual([{ name: 'LOWER' }])
  })

  it('does not guess a body when the case-insensitive match is ambiguous', () => {
    const map = readMacroParams(
      config({
        'gcode_macro PRINT_START': { gcode: '{params.UPPER}' },
        'gcode_macro print_start': { gcode: '{params.LOWER}' },
      }),
      ['Print_Start'],
    )
    expect(map.Print_Start).toBeUndefined()
    expect(macroParamsAllowed(map, 'Print_Start', { UPPER: '1' })).toBe(false)
  })
})

describe('macro parameter reader: unsafe names', () => {
  it('never lists a macro whose name is not command safe', () => {
    for (const name of [
      '1BAD',
      'A B',
      'A;B',
      'A-B',
      'A\nB',
      '',
      '_PRIVATE',
      'A'.repeat(65),
    ]) {
      const map = readMacroParams(
        config({ [`gcode_macro ${name}`]: { gcode: '{params.X}' } }),
        [name],
      )
      expect(Object.keys(map)).toEqual([])
      expect(macroParamsAllowed(map, name, { X: '1' })).toBe(false)
    }
  })

  it('keeps a private macro out of the map and out of every invocation', () => {
    const map = readMacroParams(
      config({
        'gcode_macro PRINT_START': { gcode: '{params.X}' },
        'gcode_macro _PRIVATE': { gcode: '{params.SECRET}' },
      }),
      ['PRINT_START', '_PRIVATE'],
    )
    expect(Object.keys(map)).toEqual(['PRINT_START'])
    expect(macroParamsAllowed(map, '_PRIVATE', { SECRET: '1' })).toBe(false)
    expect(macroParamsAllowed(map, '_PRIVATE', undefined)).toBe(true)
  })

  it('never lists a parameter whose name is not command safe', () => {
    for (const body of [
      "{params['A B']}",
      "{params[';M112']}",
      "{params['__proto__']}",
      "{params['1X']}",
      "{params['_X']}",
      "{params['']}",
      '{params.1}',
    ])
      expect(parseMacroParams(body)).toEqual([])
  })

  it('lists only parameters whose name the protocol accepts', () => {
    const names = parseMacroParams(
      "{params.A}{params['B']}{params.C|default(1)}{params['D E']}",
    ).map((spec) => spec.name)
    expect(names).toEqual(['A', 'B', 'C'])
    for (const name of names)
      expect(MacroParamName.safeParse(name).success).toBe(true)
  })
})

describe('macro parameter reader: unsafe defaults', () => {
  it('drops every default that is not a safe single token', () => {
    for (const body of [
      '{params.A|default("a b")}',
      "{params.A|default('hello world')}",
      "{params.A|default('a;b')}",
      "{params.A|default('a#b')}",
      "{params.A|default('a*b')}",
      "{params.A|default('a\nb')}",
      "{params.A|default('a\tb')}",
      "{params.A|default('a\rb')}",
      "{params.A|default('')}",
      `{params.A|default('${'x'.repeat(65)}')}`,
      "{params.A|default('\uD800')}",
      '{params.A|default(1e3)}',
      '{params.A|default(A)}',
      '{params.A|default(params.B)}',
      '{params.A|default(1+1)}',
      '{params.A|int}',
    ])
      expect(parseMacroParams(body)).toEqual([{ name: 'A' }])
  })

  it('never advertises a default the protocol would reject', () => {
    for (const body of defaultBodies) {
      const specs = parseMacroParams(body)
      expect(specs).toHaveLength(1)
      expect(specs[0]?.name).toBe('A')
      expect(specs[0]?.default).toBeDefined()
      expect(MacroParamValue.safeParse(specs[0]?.default).success).toBe(true)
    }
  })

  it('keeps a safe default that the macro body states', () => {
    expect(parseMacroParams('{params.A|default(60)}')).toEqual([
      { name: 'A', default: '60' },
    ])
    expect(parseMacroParams('{params.A|default(210.5)}')).toEqual([
      { name: 'A', default: '210.5' },
    ])
    expect(parseMacroParams("{params.A|default('go')}")).toEqual([
      { name: 'A', default: 'go' },
    ])
  })

  it('never lets an unsafe default reach an invocation', () => {
    const map = readMacroParams(
      config({
        'gcode_macro A': {
          gcode: "{params.X|default('a b')}{params.Y|default('1;M112')}",
        },
      }),
      ['A'],
    )
    expect(map.A).toEqual([{ name: 'X' }, { name: 'Y' }])
    expect(buildMacroScript('A', { X: '1' })).toBe('A X=1')
  })
})

describe('macro parameter reader: duplicate extraction', () => {
  it('lists a repeated parameter once', () => {
    expect(parseMacroParams('{params.A}{params.A}{params.A}')).toEqual([
      { name: 'A' },
    ])
  })

  it('keeps the first default of a repeated parameter', () => {
    expect(
      parseMacroParams('{params.A|default(1)}{params.A|default(2)}'),
    ).toEqual([{ name: 'A', default: '1' }])
  })

  it('takes the first default a parameter states', () => {
    expect(parseMacroParams('{params.A}{params.A|default(2)}')).toEqual([
      { name: 'A', default: '2' },
    ])
  })

  it('does not replace a dropped default with a later one', () => {
    // The first default of the body is unsafe, so it is dropped. A later
    // default is not that default and must not stand in for it.
    expect(
      parseMacroParams('{params.A|default("a b")}{params.A|default(2)}'),
    ).toEqual([{ name: 'A' }])
  })

  it('keeps the parameters of one macro in the order the body reads them', () => {
    expect(
      parseMacroParams(
        '{params.B}{params.A}{params.B|default(2)}{params.C|default(3)}',
      ).map((spec) => spec.name),
    ).toEqual(['B', 'A', 'C'])
  })

  it('keeps the first parameters of a body and drops the ones past the bound', () => {
    // The bound is 16 pairs (docs/COMMAND-SECURITY.md).
    const specs = parseMacroParams(
      Array.from({ length: 20 }, (_, i) => `{params.P${i}}`).join(''),
    )
    expect(specs.map((spec) => spec.name)).toEqual(
      Array.from({ length: 16 }, (_, i) => `P${i}`),
    )
  })
})

describe('macro parameter reader: advertised invocation', () => {
  const declared = {
    A: [{ name: 'X' }, { name: 'Y', default: '1' }],
  }

  it('accepts only the parameters the macro declares', () => {
    expect(macroParamsAllowed(declared, 'A', undefined)).toBe(true)
    expect(macroParamsAllowed(declared, 'A', {})).toBe(true)
    expect(macroParamsAllowed(declared, 'A', { X: '1' })).toBe(true)
    expect(macroParamsAllowed(declared, 'A', { X: '1', Y: '2' })).toBe(true)
    expect(macroParamsAllowed(declared, 'A', { Z: '1' })).toBe(false)
    expect(macroParamsAllowed(declared, 'A', { X: '1', Z: '2' })).toBe(false)
  })

  it('refuses every parameter of a macro that declares none', () => {
    expect(macroParamsAllowed({ A: [] }, 'A', { X: '1' })).toBe(false)
    expect(macroParamsAllowed({ A: [] }, 'A', {})).toBe(true)
    expect(macroParamsAllowed(declared, 'B', { X: '1' })).toBe(false)
    expect(macroParamsAllowed(undefined, 'A', { X: '1' })).toBe(false)
    expect(macroParamsAllowed(undefined, 'A', undefined)).toBe(true)
  })

  it('refuses an unsafe parameter key or value', () => {
    for (const key of [
      'X;Y',
      '1X',
      '_X',
      'X Y',
      '',
      '__proto__',
      'constructor',
    ])
      expect(macroParamsAllowed(declared, 'A', { [key]: '1' })).toBe(false)
    for (const value of [
      '1;M112',
      'a b',
      'a\nb',
      'a#b',
      'a*b',
      '',
      'x'.repeat(65),
    ])
      expect(macroParamsAllowed(declared, 'A', { X: value })).toBe(false)
    expect(macroParamsAllowed(declared, 'A', { X: 1 })).toBe(false)
  })

  it('refuses parameters that are not a plain key and value object', () => {
    for (const params of [null, 'X', 1, ['X'], { X: null }])
      expect(macroParamsAllowed(declared, 'A', params)).toBe(false)
  })

  it('refuses more parameters than the bound allows', () => {
    const many = Object.fromEntries(
      Array.from({ length: 17 }, (_, i) => [`P${i}`, '1']),
    )
    const names = Object.keys(many).map((name) => ({ name }))
    expect(macroParamsAllowed({ A: names }, 'A', many)).toBe(false)
  })

  it('never reads a declaration from the object prototype', () => {
    for (const name of ['__proto__', 'constructor', 'toString', 'valueOf'])
      expect(macroParamsAllowed(declared, name, { X: '1' })).toBe(false)
  })

  it('checks the invocation against the macro it names', () => {
    const map = readMacroParams(
      config({
        'gcode_macro PRINT_START': { gcode: '{params.BED}' },
        'gcode_macro PARK': { gcode: 'G28' },
      }),
      ['PRINT_START', 'PARK'],
    )
    expect(macroParamsAllowed(map, 'PRINT_START', { BED: '55' })).toBe(true)
    expect(macroParamsAllowed(map, 'PRINT_START', { TOOL: '200' })).toBe(false)
    expect(macroParamsAllowed(map, 'PARK', { X: '1' })).toBe(false)
    expect(macroParamsAllowed(map, 'PARK', undefined)).toBe(true)
    expect(macroParamsAllowed(map, 'print_start', { BED: '55' })).toBe(false)
  })
})

describe('macro parameter reader: script building', () => {
  it('builds a script from validated parts only', () => {
    expect(buildMacroScript('A')).toBe('A')
    expect(buildMacroScript('A', {})).toBe('A')
    expect(buildMacroScript('A', { B: '2', A: '1' })).toBe('A A=1 B=2')
    expect(buildMacroScript('A', { X: 'a=b' })).toBe('A X=a=b')
  })

  it('never builds a script from an unsafe name, key or value', () => {
    for (const name of ['A B', 'A;M112', '1A', '', '_A'])
      expect(() => buildMacroScript(name)).toThrow()
    for (const key of ['X;Y', '1X', '_X', 'X Y', '__proto__'])
      expect(() => buildMacroScript('A', { [key]: '1' })).toThrow()
    for (const value of ['1;M112', 'a b', 'a\nb', 'a#b', 'a*b', ''])
      expect(() => buildMacroScript('A', { X: value })).toThrow()
    expect(() => buildMacroScript('A', { X: 1 } as never)).toThrow()
    expect(() =>
      buildMacroScript(
        'A',
        Object.fromEntries(
          Array.from({ length: 17 }, (_, i) => [`P${i}`, '1']),
        ),
      ),
    ).toThrow()
  })

  it('builds a script whose name and parameters the protocol accepts', () => {
    const script = buildMacroScript('PRINT_START', { BED: '55', TOOL: '200' })
    const [name, ...pairs] = script.split(' ')
    expect(MacroName.safeParse(name).success).toBe(true)
    for (const pair of pairs) {
      const [key, value] = pair.split('=')
      expect(MacroParamName.safeParse(key).success).toBe(true)
      expect(MacroParamValue.safeParse(value).success).toBe(true)
    }
  })
})
