// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import { recolourU1Metadata } from '../../../packages/shared/src/orca-u1/u1-gcode-colour-metadata'

describe('U1 filament colour metadata', () => {
  it('matches upstream list rewriting while preserving executable lines and unrelated comments', () => {
    expect(
      recolourU1Metadata({
        lines: [
          'G1 X1 ; filament_colour = keep',
          '; filament_colour = "#111111; #222222; #333333"',
          'T1',
          '; other = filament_colour',
          ';filament_colour=#abc;#def',
          'M104 S200',
        ],
        mapping: [
          { filamentIndex: 0, headIndex: 1 },
          { filamentIndex: 1, headIndex: 0 },
          { filamentIndex: 9, headIndex: 0 },
        ],
        heads: [
          { loaded: false, colour: '#FFFFFF' },
          { loaded: true, colour: '#AABBCC' },
        ],
      }),
    ).toEqual({
      kind: 'ok',
      lines: [
        'G1 X1 ; filament_colour = keep',
        '; filament_colour = #AABBCC;#222222;#333333',
        'T1',
        '; other = filament_colour',
        '; filament_colour = #AABBCC;#def',
        'M104 S200',
      ],
    })
  })

  it('matches empty, quoted and missing values and skips absent heads', () => {
    expect(
      recolourU1Metadata({
        lines: [
          '; filament_colour = ',
          '; filament_colour = "red"; "blue"',
          '; filament_colourish = red',
        ],
        mapping: [{ filamentIndex: 0, headIndex: 4 }],
        heads: [],
      }),
    ).toEqual({
      kind: 'ok',
      lines: [
        '; filament_colour = ',
        '; filament_colour = red;blue',
        '; filament_colourish = red',
      ],
    })
  })

  it('refuses embedded commands, invalid indices and ambiguous mappings', () => {
    expect(
      recolourU1Metadata({
        lines: ['; filament_colour = red\nG28'],
        mapping: [],
        heads: [],
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-line' })
    expect(
      recolourU1Metadata({
        lines: ['; filament_colour = red'],
        mapping: [{ filamentIndex: -1, headIndex: 0 }],
        heads: [],
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-mapping' })
    expect(
      recolourU1Metadata({
        lines: [],
        mapping: [
          { filamentIndex: 0, headIndex: 0 },
          { filamentIndex: 0, headIndex: 1 },
        ],
        heads: [],
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-mapping' })
    expect(
      recolourU1Metadata({
        lines: ['; filament_colour = red'],
        mapping: [{ filamentIndex: 0, headIndex: 0 }],
        heads: [{ loaded: true, colour: 'red\nG28' }],
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-colour' })
  })

  it('refuses bounded input overflow', () => {
    expect(
      recolourU1Metadata({
        lines: ['x'.repeat(64 * 1024 * 1024 + 1)],
        mapping: [],
        heads: [],
      }),
    ).toEqual({ kind: 'refused', reason: 'input-limit' })
  })
})
