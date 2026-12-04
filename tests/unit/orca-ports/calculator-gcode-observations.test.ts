// SPDX-License-Identifier: MIT
// Copyright (c) 2026 bloodf
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc
// Expected values are literals from the source tests/test_core.py or from
// running the source parse_gcode on the same literal input.
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import {
  CALCULATOR_GCODE_HEAD_MAX_CHARS,
  CALCULATOR_GCODE_TAIL_MAX_CHARS,
  consumptionState,
  parseCalculatorGcode,
  parseDuration,
  type CalculatorGcodeObservations,
  type CalculatorGcodeSnapshot,
} from '../../../packages/shared/src/orca-calculator/calculator-gcode-observations.ts'

const fixture = (name: string): string =>
  readFileSync(
    new URL(
      `../../../third_party/orca-ports/calculator-gcode-observations/fixtures/${name}`,
      import.meta.url,
    ),
    'utf8',
  )

function parse(snapshot: CalculatorGcodeSnapshot): CalculatorGcodeObservations {
  const result = parseCalculatorGcode(snapshot)
  if (!result.ok) throw new Error(`unexpected refusal ${result.code}`)
  return result.observations
}

const EMPTY = {
  seconds: null,
  modelSeconds: null,
  slots: [],
  consumption: 'missing',
  totalGrams: null,
  printerModel: null,
  filamentPresets: null,
  filamentCost: null,
  filamentDensity: null,
  filamentNotes: null,
  filamentColour: null,
  filamentType: null,
  flavour: 'orca',
} as const

describe('parseDuration', () => {
  test('source formats', () => {
    expect(parseDuration('1d 2h 3m 4s')).toBe(93784)
    expect(parseDuration('2h 3m')).toBe(7380)
    expect(parseDuration('45s')).toBe(45)
    expect(parseDuration('10m 7s')).toBe(607)
    expect(parseDuration(' 3m ')).toBe(180)
    expect(parseDuration('2h3m')).toBe(7380)
  })

  test('garbage is null', () => {
    for (const bad of ['', 'abc', '1x', null, '5', '1H', '1.5h', '1m x', 42])
      expect(parseDuration(bad)).toBeNull()
  })
})

describe('parseCalculatorGcode, Orca layout (Snapmaker U1 export excerpt)', () => {
  // Lines copied from source tests/fixtures/snapmaker_u1_export_5h.tail.txt.
  const tail = [
    '; filament_colour = #FFFFFF;#000000;#0000FF;#FFFFFF',
    '; filament_cost = 83.1,83.1,83.1,83.1',
    '; filament_density = 1.24,1.24,1.24,1.24',
    '; filament_notes = ;;;',
    '; filament_settings_id = "_local/spooler/3D Procer PLA Branco @Snapmaker U1";"_local/spooler/3D Procer PLA Preto @Snapmaker U1";"_local/spooler/3D Procer PLA Azul @Snapmaker U1";"_local/spooler/3D Procer PLA Branco @Snapmaker U1"',
    '; filament_type = PLA;PLA;PLA;PLA',
    '; printer_model = Snapmaker U1',
    '; filament used [mm] = 17796.96, 6386.29, 12398.01, 168.12',
    '; filament used [cm3] = 42.81, 15.36, 29.82, 0.40',
    '; filament used [g] = 53.08, 19.05, 36.98, 0.50',
    '; total filament used [g] = 109.61',
    '; total filament cost = 9.11',
    '; estimated printing time (normal mode) = 5h 5m 15s',
    '; estimated first layer printing time (normal mode) = 19s',
    '',
  ].join('\n')

  test('time, slots in order, totals and config lists', () => {
    expect(parse({ head: '; HEADER_BLOCK_START\n', tail })).toEqual({
      seconds: 18315,
      modelSeconds: null,
      slots: [
        { n: 1, grams: 53.08, mm: 17796.96, cm3: 42.81 },
        { n: 2, grams: 19.05, mm: 6386.29, cm3: 15.36 },
        { n: 3, grams: 36.98, mm: 12398.01, cm3: 29.82 },
        { n: 4, grams: 0.5, mm: 168.12, cm3: 0.4 },
      ],
      consumption: 'known',
      totalGrams: 109.61,
      printerModel: 'Snapmaker U1',
      filamentPresets: [
        '_local/spooler/3D Procer PLA Branco @Snapmaker U1',
        '_local/spooler/3D Procer PLA Preto @Snapmaker U1',
        '_local/spooler/3D Procer PLA Azul @Snapmaker U1',
        '_local/spooler/3D Procer PLA Branco @Snapmaker U1',
      ],
      filamentCost: [83.1, 83.1, 83.1, 83.1],
      filamentDensity: [1.24, 1.24, 1.24, 1.24],
      filamentNotes: ['', '', '', ''],
      filamentColour: ['#FFFFFF', '#000000', '#0000FF', '#FFFFFF'],
      filamentType: ['PLA', 'PLA', 'PLA', 'PLA'],
      flavour: 'orca',
    })
  })
})

describe('parseCalculatorGcode, Bambu layout (source synthetic fixtures)', () => {
  const r = parse({
    head: fixture('synthetic_bbl_head.txt'),
    tail: fixture('synthetic_bbl_tail.txt'),
  })

  test('time uses total estimated; model time kept apart', () => {
    expect(r.flavour).toBe('bbl')
    expect(r.seconds).toBe(4180)
    expect(r.modelSeconds).toBe(3723)
  })

  test('usage and config', () => {
    expect(r.slots.map((s) => s.grams)).toEqual([14.92, 3.67])
    expect(r.totalGrams).toBe(18.59)
    expect(r.printerModel).toBe('Bambu Lab X1 Carbon')
    expect(r.filamentCost).toEqual([25.5, 30])
    expect(r.filamentDensity).toEqual([1.24, 1.27])
    expect(r.filamentColour).toEqual(['#FF0000', '#00FF00'])
    expect(r.filamentType).toEqual(['PLA', 'PETG'])
  })

  test('quoted values keep separators and escapes', () => {
    expect(r.filamentPresets).toEqual([
      'Bambu PLA Basic @BBL X1C',
      'Generic PETG; special @BBL X1C',
    ])
    expect(r.filamentNotes).toEqual([
      'Spoolman filament 7',
      'line one\nline two; with semicolon',
    ])
  })
})

describe('parseCalculatorGcode, missing and malformed', () => {
  test('empty gives nulls, never guesses', () => {
    expect(parse({ head: '', tail: '' })).toEqual(EMPTY)
    expect(parse({})).toEqual(EMPTY)
    expect(parse({ head: null, tail: null })).toEqual(EMPTY)
  })

  test.each([
    ['', 'missing'],
    ['; total filament used [g] = 12.5\n', 'missing'],
    ['; total filament used [g] = 0.00\n', 'zero'],
    ['; filament used [g] = 0.00, 0.00\n', 'zero'],
    ['; filament used [g] = 0.00, x\n', 'missing'],
    ['; filament used [mm] = 0.00\n', 'missing'],
    ['; filament used [g] = 1.5, 0.00\n', 'known'],
    ['; filament used [cm3] = 0.0\n; total filament used [g] = 0\n', 'zero'],
  ])('consumption for tail %j is %s', (tail, want) => {
    expect(parse({ head: '', tail }).consumption).toBe(want)
  })

  test('total from rounded sum when the total line is missing', () => {
    const at = (tail: string) => parse({ head: '', tail }).totalGrams
    expect(at('; filament used [g] = 1.50, 0.00, 2.25\n')).toBe(3.75)
    expect(at('; filament used [g] = 0.125\n')).toBe(0.12)
    expect(at('; filament used [g] = 0.375, 0.25\n')).toBe(0.62)
    expect(at('; filament used [g] = 0.1,0.2,0.3,0.4,0.005\n')).toBe(1.01)
    expect(at('; filament used [mm] = 1\n; filament used [g] = -0.125\n')).toBe(
      -0.12,
    )
  })

  test('total line: first value, unreadable is null', () => {
    const tail1 = '; total filament used [g] = 4.5, 9\n'
    expect(parse({ head: '', tail: tail1 })).toEqual({
      ...EMPTY,
      totalGrams: 4.5,
    })
    const tail2 = '; total filament used [g] = abc\n'
    expect(parse({ head: '', tail: tail2 })).toEqual(EMPTY)
  })

  test('negative or zero weight beside use is unknown, never free', () => {
    const neg = parse({
      head: '',
      tail: '; filament used [mm] = 100, 50\n; filament used [g] = -2.0, 1.5\n',
    })
    expect(neg.slots.map((s) => [s.n, s.grams])).toEqual([
      [1, null],
      [2, 1.5],
    ])
    const zero = parse({
      head: '',
      tail: '; filament used [mm] = 100, 50\n; filament used [g] = 0.00, 1.5\n',
    })
    expect(zero.slots.map((s) => [s.n, s.grams])).toEqual([
      [1, null],
      [2, 1.5],
    ])
  })

  test('number parsing follows Python float()', () => {
    const r = parse({
      head: '',
      tail: '; filament used [g] = 1_0.5, , 0x10, nan, inf, -3, .5, 5., 1e1\n',
    })
    expect(r.slots).toEqual([
      { n: 1, grams: 10.5, mm: null, cm3: null },
      { n: 7, grams: 0.5, mm: null, cm3: null },
      { n: 8, grams: 5, mm: null, cm3: null },
      { n: 9, grams: 10, mm: null, cm3: null },
    ])
    expect(r.totalGrams).toBe(23)
    expect(r.consumption).toBe('known')
  })

  test('unequal series lengths keep slot numbers', () => {
    const r = parse({
      head: '',
      tail: '; filament used [mm] = 0,0,10\n; filament used [g] = 0\n',
    })
    expect(r.slots).toEqual([{ n: 3, grams: null, mm: 10, cm3: null }])
    expect(r.totalGrams).toBe(0)
  })

  test('bad duration in Bambu line stays bbl with unknown times', () => {
    expect(
      parse({
        head: '; model printing time: soon; total estimated time: 2x\n',
        tail: '; estimated printing time (normal mode) = 1h\n',
      }),
    ).toEqual({ ...EMPTY, flavour: 'bbl' })
  })

  test('only exact `; key = value` lines count', () => {
    expect(
      parse({
        head: ' ; printer_model = X\n;printer_model = Y\n; printer_model: Z\n',
        tail: '',
      }),
    ).toEqual(EMPTY)
    expect(parse({ head: '', tail: '; printer_model =    \n' })).toEqual(EMPTY)
  })

  test('escape only inside quotes; unclosed quote runs to the end', () => {
    expect(
      parse({ head: '; filament_notes = a\\nb;"x\\"y";"un;closed\n', tail: '' })
        .filamentNotes,
    ).toEqual(['a\\nb', 'x"y', 'un;closed'])
  })
})

describe('parseCalculatorGcode, order and identity', () => {
  test('CRLF lines: values trimmed of \\r, durations still read', () => {
    const r = parse({
      head: '; printer_model = Snapmaker U1\r\n; filament_type = PLA;PETG\r\r\n',
      tail: '; filament used [g] = 1.5,2.25\r\n; estimated printing time (normal mode) = 1h 2m\r\n',
    })
    expect(r).toEqual({
      ...EMPTY,
      seconds: 3720,
      slots: [
        { n: 1, grams: 1.5, mm: null, cm3: null },
        { n: 2, grams: 2.25, mm: null, cm3: null },
      ],
      consumption: 'known',
      totalGrams: 3.75,
      printerModel: 'Snapmaker U1',
      filamentType: ['PLA', 'PETG'],
    })
  })

  test('config: tail wins over head, later lines win', () => {
    const r = parse({
      head: '; printer_model = Head\n; filament_cost = 1,2\n',
      tail: '; printer_model =   \n; printer_model = Tail X  \n',
    })
    expect(r.printerModel).toBe('Tail X')
    expect(r.filamentCost).toEqual([1, 2])
  })

  test('usage: tail wins over head; total line found in head', () => {
    const r = parse({
      head: '; filament used [g] = 9\n; total filament used [g] = 9\n',
      tail: '; filament used [g] = 1,0,2\n',
    })
    expect(r.slots).toEqual([
      { n: 1, grams: 1, mm: null, cm3: null },
      { n: 3, grams: 2, mm: null, cm3: null },
    ])
    expect(r.totalGrams).toBe(9)
  })

  test('times: Bambu line found in tail beats Orca line', () => {
    const r = parse({
      head: '',
      tail: '; model printing time: 5m; total estimated time: 7m 1s\n; estimated printing time (normal mode) = 1h\n',
    })
    expect([r.seconds, r.modelSeconds, r.flavour]).toEqual([421, 300, 'bbl'])
  })

  test('times: Orca line falls back to the head', () => {
    const r = parse({
      head: '; estimated printing time (normal mode) = 2h\n',
      tail: '',
    })
    expect([r.seconds, r.modelSeconds, r.flavour]).toEqual([7200, null, 'orca'])
    expect(
      parse({
        head: '',
        tail: '; estimated printing time (normal mode) =  1d2h 3 m\n',
      }).seconds,
    ).toBe(93780)
  })
})

describe('consumptionState', () => {
  test('source rules', () => {
    const slot = { n: 1, grams: 1, mm: null, cm3: null }
    expect(consumptionState([slot], null, null)).toBe('known')
    expect(consumptionState([], null, null)).toBe('missing')
    expect(consumptionState([], 0, null)).toBe('zero')
    expect(consumptionState([], 0, [0, 0])).toBe('zero')
    expect(consumptionState([], 2, [0])).toBe('missing')
    expect(consumptionState([], null, [0, null])).toBe('missing')
  })
})

describe('parseCalculatorGcode refusals and limits', () => {
  test('non-text input is refused in pt-BR', () => {
    for (const bad of [null, 'x', { head: 1 }, { tail: ['a'] }]) {
      const result = parseCalculatorGcode(bad as never)
      expect(result).toEqual({
        ok: false,
        code: 'invalid-input',
        message:
          'Não foi possível ler o G-code: o início e o fim do arquivo precisam ser texto.',
      })
    }
  })

  test('head and tail caps match source HEAD_CAP and TAIL_BYTES', () => {
    expect(CALCULATOR_GCODE_HEAD_MAX_CHARS).toBe(524288)
    expect(CALCULATOR_GCODE_TAIL_MAX_CHARS).toBe(196608)
    expect(parseCalculatorGcode({ head: 'a'.repeat(524288) }).ok).toBe(true)
    expect(parseCalculatorGcode({ tail: 'a'.repeat(196608) }).ok).toBe(true)
    expect(parseCalculatorGcode({ head: 'a'.repeat(524289) })).toMatchObject({
      ok: false,
      code: 'head-too-large',
    })
    expect(parseCalculatorGcode({ tail: 'a'.repeat(196609) })).toMatchObject({
      ok: false,
      code: 'tail-too-large',
    })
  })
})
