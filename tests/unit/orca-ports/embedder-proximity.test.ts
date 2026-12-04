// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  breaksSurface,
  proximityWarnings,
  type Matrix4,
  type Mesh,
  type Pocket,
} from '../../../packages/shared/src/orca-embedder/embedder-proximity'

const move = (x: number, y = 0, z = 0): Matrix4 => [
  1,
  0,
  0,
  x,
  0,
  1,
  0,
  y,
  0,
  0,
  1,
  z,
  0,
  0,
  0,
  1,
]
const pocket = (
  kind: string,
  x = 0,
): Extract<Pocket, { mode: 'embedded' }> => ({
  insert: { kind },
  mode: 'embedded',
  face: 'top',
  shape: 'circle',
  size: [2, 2, 1],
  transform: move(x),
  floor: 2,
  top: 3,
  turned: false,
})
const box: Mesh = {
  vertices: [
    [-5, -5, 0],
    [5, -5, 0],
    [5, 5, 0],
    [-5, 5, 0],
    [-5, -5, 5],
    [5, -5, 5],
    [5, 5, 5],
    [-5, 5, 5],
  ],
  triangles: [
    [0, 2, 1],
    [0, 3, 2],
    [4, 5, 6],
    [4, 6, 7],
    [0, 1, 5],
    [0, 5, 4],
    [1, 2, 6],
    [1, 6, 5],
    [2, 3, 7],
    [2, 7, 6],
    [3, 0, 4],
    [3, 4, 7],
  ],
}
describe('Embedder proximity and containment', () => {
  it('reports ordered NFC and magnet pairs strictly closer than 10 mm between footprints', () => {
    expect(
      proximityWarnings([
        pocket('nfc'),
        pocket('magnet', 11.999),
        pocket('magnet', 12),
        pocket('nfc', 1),
      ]),
    ).toEqual([
      ['nfc_near_magnet', 0, 1],
      ['nfc_near_magnet', 1, 3],
      ['nfc_near_magnet', 2, 3],
    ])
  })
  it('uses three-dimensional centre distance and the vented footprint', () => {
    const square: Pocket = {
      ...pocket('magnet'),
      shape: 'square',
      size: [2, 2, 1],
      transform: move(12.5),
    }
    expect(
      proximityWarnings([
        pocket('nfc'),
        square,
        { ...pocket('magnet'), transform: move(0, 0, 12) },
      ]),
    ).toEqual([['nfc_near_magnet', 0, 1]])
  })
  it('detects missing cover and accepts a cavity inside a closed box', () => {
    const inside = pocket('magnet')
    expect(breaksSurface(inside, box)).toBe(false)
    expect(breaksSurface({ ...inside, floor: 4, top: 5 }, box)).toBe(true)
    expect(breaksSurface({ ...inside, transform: move(4.5) }, box)).toBe(true)
  })
  it('does not require a floor or cover for side slots and skips open cavities', () => {
    const side: Pocket = {
      ...pocket('magnet'),
      face: 'side',
      shape: 'slot',
      transform: move(0, 0.013),
      floor: 0,
      top: 5,
    }
    expect(breaksSurface(side, box)).toBe(false)
    expect(breaksSurface({ ...side, face: 'top' }, box)).toBe(true)
    expect(
      breaksSurface({ ...side, mode: 'open' }, { vertices: [], triangles: [] }),
    ).toBe(false)
  })
  it('rejects malformed geometry and detects an empty mesh', () => {
    expect(() =>
      proximityWarnings([{ ...pocket('nfc'), size: [0, 2, 1] }]),
    ).toThrow(RangeError)
    expect(() =>
      breaksSurface(pocket('nfc'), {
        vertices: [[0, 0, 0]],
        triangles: [[0, 1, 2]],
      }),
    ).toThrow(RangeError)
    expect(breaksSurface(pocket('nfc'), { vertices: [], triangles: [] })).toBe(
      true,
    )
  })
})
