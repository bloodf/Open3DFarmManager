import { describe, expect, it } from 'vitest'
import { readCalculatorProjectFilaments } from '../../../packages/shared/src/orca-calculator/calculator-project-filaments.ts'

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

describe('calculator project filament snapshots', () => {
  it('preserves the independent source arrays and their slot order', () => {
    expect(
      readCalculatorProjectFilaments({
        kind: 'present',
        bytes: bytes(
          '\ufeff{"filament_settings_id":["Generic PLA","PETG",null],"filament_cost":["12.5","-2","bad","1e2"],"filament_notes":["first",false],"filament_colour":["#ff0000","","#0000ff"],"filament_type":["PLA","PETG"]}',
        ),
      }),
    ).toEqual({
      kind: 'ok',
      filaments: {
        filament_presets: ['Generic PLA', 'PETG', ''],
        filament_cost: [12.5, -2, null, 100],
        filament_notes: ['first', ''],
        filament_colour: ['#ff0000', '', '#0000ff'],
        filament_type: ['PLA', 'PETG'],
      },
    })
  })

  it('distinguishes missing fields, wrong field types, and empty lists', () => {
    expect(
      readCalculatorProjectFilaments({
        kind: 'present',
        bytes: bytes(
          '{"filament_settings_id":[],"filament_cost":"1","filament_colour":[123,"#abc"]}',
        ),
      }),
    ).toEqual({
      kind: 'ok',
      filaments: {
        filament_presets: [],
        filament_cost: null,
        filament_notes: null,
        filament_colour: ['', '#abc'],
        filament_type: null,
      },
    })
  })

  it('keeps numeric identity and rejects non-finite or malformed costs', () => {
    expect(
      readCalculatorProjectFilaments({
        kind: 'present',
        bytes: bytes(
          '{"filament_cost":["0"," 1_000.25 ",".5","1e999","NaN","0x10","+.",""]}',
        ),
      }),
    ).toEqual({
      kind: 'ok',
      filaments: {
        filament_presets: null,
        filament_cost: [0, 1000.25, 0.5, null, null, null, null, null],
        filament_notes: null,
        filament_colour: null,
        filament_type: null,
      },
    })
  })

  it('reports missing and malformed snapshots', () => {
    expect(readCalculatorProjectFilaments({ kind: 'missing' })).toEqual({
      kind: 'refused',
      reason: 'missing',
    })
    expect(
      readCalculatorProjectFilaments({
        kind: 'present',
        bytes: new Uint8Array([255]),
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-utf8' })
    expect(
      readCalculatorProjectFilaments({ kind: 'present', bytes: bytes('{') }),
    ).toEqual({ kind: 'refused', reason: 'invalid-json' })
    expect(
      readCalculatorProjectFilaments({ kind: 'present', bytes: bytes('[]') }),
    ).toEqual({ kind: 'refused', reason: 'invalid-settings' })
  })

  it('accepts the source byte cap and refuses a larger snapshot', () => {
    const atLimit = bytes('{}' + ' '.repeat(5 * 1024 * 1024 - 2))
    expect(
      readCalculatorProjectFilaments({ kind: 'present', bytes: atLimit }),
    ).toEqual({
      kind: 'ok',
      filaments: {
        filament_presets: null,
        filament_cost: null,
        filament_notes: null,
        filament_colour: null,
        filament_type: null,
      },
    })
    expect(
      readCalculatorProjectFilaments({
        kind: 'present',
        bytes: new Uint8Array(5 * 1024 * 1024 + 1),
      }),
    ).toEqual({ kind: 'refused', reason: 'input-too-large' })
  })
})
