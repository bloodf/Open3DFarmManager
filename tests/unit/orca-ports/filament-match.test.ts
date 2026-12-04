// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import {
  matchFilament,
  normalizeColour,
} from '../../../apps/farm/app/utils/filament-match.ts'

describe('filament source parity and assignment boundaries', () => {
  it.each([
    ['#FF0000', 'ff0000'],
    ['00ff00', '00ff00'],
    ['#0000FFAA', '0000ff'],
    ['#808080', '808080'],
    ['bad', undefined],
  ])('normalizes source colour %s', (input, expected) => {
    expect(normalizeColour(input)).toBe(expected)
  })

  it('keeps variants and incompatible material as warnings', () => {
    expect(
      matchFilament(
        { type: 'PLA+', colour: '#FF0000' },
        { materialType: 'PLA', colorHex: 'FF0000FF' },
      ),
    ).toEqual({
      kind: 'material-differs',
      tone: 'warn',
      text: 'Variante de material: o arquivo pede PLA+, o slot tem PLA. Confira antes de usar.',
    })
    expect(matchFilament({ type: 'PLA' }, { materialType: 'PETG' }).kind).toBe(
      'material-differs',
    )
    expect(matchFilament({ type: 'PLA' }, {}).kind).toBe('material-unknown')
    expect(matchFilament({ type: 'PLA' }, { materialType: 'PLA' }).kind).toBe(
      'colour-unknown',
    )
    expect(matchFilament({ type: 'PLA' }, null).kind).toBe('no-slot')
  })
})
