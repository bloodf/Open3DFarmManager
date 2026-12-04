// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  checkPause,
  pauseItems,
  pauses,
  pauseText,
} from '../../../packages/shared/src/orca-embedder/embedder-pauses'

const pockets = [
  { pauseZ: 1.2000001, insert: { label: 'magnet' }, polarity: 'N' },
  { pauseZ: 0.8, insert: { label: 'nut' }, polarity: null },
  { pauseZ: 1.2, insert: { label: 'magnet' }, polarity: 'N' },
  { pauseZ: null, insert: { label: 'ignored' }, polarity: null },
  { pauseZ: 1.2, insert: { label: 'magnet' }, polarity: '' },
]
describe('embedder pause parity', () => {
  it('checks the second layer with the upstream tolerance', () => {
    expect(() => checkPause(0.399998, { first: 0.2, height: 0.2 })).toThrow(
      'the pause would come before the second layer',
    )
    expect(() =>
      checkPause(0.4 - 0.000001, { first: 0.2, height: 0.2 }),
    ).not.toThrow()
  })
  it('counts labels in first-seen order', () => {
    expect(pauseText(['nut', 'magnet', 'nut'])).toBe(
      'Embedder: insert 2 x nut, 1 x magnet',
    )
    expect(pauseText([])).toBe('Embedder: insert ')
  })
  it('groups items and preserves polarity and copy counts', () => {
    expect([...pauseItems(pockets, [2, 1, 3, 9, 0])]).toEqual([
      [
        1.2,
        [
          { label: 'magnet', polarity: 'N', n: 5 },
          { label: 'magnet', polarity: null, n: 0 },
        ],
      ],
      [0.8, [{ label: 'nut', polarity: null, n: 1 }]],
    ])
    expect(() => pauseItems(pockets, [1])).toThrow(RangeError)
  })
  it('sorts heights and warns about occupied layers', () => {
    expect(pauses(pockets, [0.8009], [2, 1, 3, 9, 0])).toEqual([
      [[1.2, 'Embedder: insert 5 x magnet (N up)']],
      [['existing_gcode_at_layer', 0.8]],
    ])
    expect(pauses([pockets[1]!], [0.801])).toEqual([
      [[0.8, 'Embedder: insert 1 x nut']],
      [],
    ])
    expect(pauses([pockets[1]!], [], [-1])).toEqual([
      [[0.8, 'Embedder: insert ']],
      [],
    ])
  })
})
