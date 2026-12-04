import { describe, expect, it } from 'vitest'
import { organizerEnclosedCells } from '../../../packages/shared/src/orca-organizer/organizer-enclosed-cells'

const f = false
const t = true

describe('organizerEnclosedCells', () => {
  it.each([
    [[[f]], [[f]]],
    [[[t]], [[f]]],
    [
      [
        [f, f],
        [f, f],
      ],
      [
        [f, f],
        [f, f],
      ],
    ],
    [
      [
        [t, t],
        [t, t],
      ],
      [
        [f, f],
        [f, f],
      ],
    ],
    [
      [
        [t, t, t],
        [t, f, t],
        [t, t, t],
      ],
      [
        [f, f, f],
        [f, t, f],
        [f, f, f],
      ],
    ],
    [
      [
        [f, t, t],
        [t, f, t],
        [t, t, t],
      ],
      [
        [f, f, f],
        [f, t, f],
        [f, f, f],
      ],
    ],
    [
      [
        [t, f, t],
        [t, f, t],
        [t, t, t],
      ],
      [
        [f, f, f],
        [f, f, f],
        [f, f, f],
      ],
    ],
  ])('matches upstream boolean mask %#', (mask, cells) => {
    const before = structuredClone(mask)
    expect(organizerEnclosedCells(mask)).toEqual({ kind: 'success', cells })
    expect(mask).toEqual(before)
  })
  it('matches upstream for a rectangular cavity and a winding escape', () => {
    expect(
      organizerEnclosedCells([
        [t, t, t, t, t],
        [t, f, f, f, t],
        [t, t, t, t, t],
      ]),
    ).toEqual({
      kind: 'success',
      cells: [
        [f, f, f, f, f],
        [f, t, t, t, f],
        [f, f, f, f, f],
      ],
    })
    expect(
      organizerEnclosedCells([
        [t, f, t, t, t],
        [t, f, f, f, t],
        [t, t, t, f, t],
        [t, f, f, f, t],
        [t, t, t, t, t],
      ]),
    ).toEqual({
      kind: 'success',
      cells: [
        [f, f, f, f, f],
        [f, f, f, f, f],
        [f, f, f, f, f],
        [f, f, f, f, f],
        [f, f, f, f, f],
      ],
    })
  })
  it.each([
    null,
    [],
    [[]],
    [[true], []],
    [[-1]],
    [[0]],
    [[1]],
    [[2]],
    [[undefined]],
  ])('refuses invalid masks %#', (mask) => {
    expect(organizerEnclosedCells(mask)).toEqual({
      kind: 'refused',
      reason: 'invalid-mask',
    })
  })
  it('refuses excessively tall sparse grids', () => {
    const mask = new Array(1_000_001)
    mask[0] = [false]
    expect(organizerEnclosedCells(mask)).toEqual({
      kind: 'refused',
      reason: 'mask-too-large',
    })
  })
  it('refuses grids exceeding the cell limit', () => {
    expect(organizerEnclosedCells([new Array(1_000_001).fill(false)])).toEqual({
      kind: 'refused',
      reason: 'mask-too-large',
    })
  })
})
