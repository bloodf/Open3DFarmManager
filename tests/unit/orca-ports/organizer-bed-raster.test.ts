import { describe, expect, it } from 'vitest'
import { organizerBedRaster } from '../../../packages/shared/src/orca-organizer/organizer-bed-raster'

describe('organizer bed raster', () => {
  it('rasterizes a non-rectangular plate with the source edge and dilation rules', () => {
    expect(
      organizerBedRaster({
        bed: [
          [0, 0],
          [6, 0],
          [0, 6],
        ],
        resolution: 1,
      }),
    ).toEqual({
      kind: 'ok',
      origin: [0, 0],
      blocked: [
        [false, false, false, false, false, true],
        [false, false, false, false, true, true],
        [false, false, false, true, true, true],
        [false, false, true, true, true, true],
        [false, true, true, true, true, true],
        [true, true, true, true, true, true],
      ],
    })
  })
  it('clears exclusions using a negative origin', () => {
    expect(
      organizerBedRaster({
        bed: [
          [-2, -1],
          [4, -1],
          [4, 5],
          [-2, 5],
        ],
        excludes: [
          [
            [0, 1],
            [1, 1],
            [1, 2],
            [0, 2],
          ],
        ],
        resolution: 1,
      }),
    ).toEqual({
      kind: 'ok',
      origin: [-2, -1],
      blocked: [
        [false, true, true, false, false, false],
        [true, true, true, true, false, false],
        [true, true, true, true, false, false],
        [false, true, true, false, false, false],
        [false, false, false, false, false, false],
        [false, false, false, false, false, false],
      ],
    })
  })
  it('clears obstacle triangles', () => {
    expect(
      organizerBedRaster({
        bed: [
          [0, 0],
          [5, 0],
          [5, 5],
          [0, 5],
        ],
        obstacles: [
          [
            [
              [2, 1],
              [4, 1],
              [3, 3],
            ],
          ],
        ],
        resolution: 1,
      }),
    ).toEqual({
      kind: 'ok',
      origin: [0, 0],
      blocked: [
        [true, true, true, true, true],
        [false, true, true, true, false],
        [false, true, true, true, false],
        [false, false, true, false, false],
        [false, false, false, false, false],
      ],
    })
  })
  it('refuses missing and malformed public input', () => {
    expect(organizerBedRaster(undefined)).toEqual({
      kind: 'invalid',
      reason: 'Invalid input',
    })
    expect(organizerBedRaster({ resolution: 1 })).toEqual({
      kind: 'invalid',
      reason: 'Invalid polygon',
    })
    expect(
      organizerBedRaster({
        bed: [
          [0, 0],
          [2, 0],
          [0, 2],
        ],
        resolution: 1,
        excludes: null,
      }),
    ).toEqual({ kind: 'invalid', reason: 'Invalid exclusions' })
    expect(
      organizerBedRaster({
        bed: [
          [0, 0],
          [2, 0],
          [0, 2],
        ],
        resolution: 1,
        obstacles: [null],
      }),
    ).toEqual({ kind: 'invalid', reason: 'Invalid obstacles' })
  })
  it('preserves a fully printable rectangular grid', () => {
    expect(
      organizerBedRaster({
        bed: [
          [1, 2],
          [3, 2],
          [3, 4],
          [1, 4],
        ],
        resolution: 1,
      }),
    ).toEqual({
      kind: 'ok',
      origin: [1, 2],
      blocked: [
        [false, false],
        [false, false],
      ],
    })
  })
  it('uses the requested resolution and floors partial cells', () => {
    expect(
      organizerBedRaster({
        bed: [
          [-1, 3],
          [4, 3],
          [4, 8],
          [-1, 8],
        ],
        resolution: 2,
      }),
    ).toEqual({
      kind: 'ok',
      origin: [-1, 3],
      blocked: [
        [false, false],
        [false, false],
      ],
    })
  })
  it('refuses malformed and oversized grids', () => {
    expect(organizerBedRaster({ bed: [], resolution: 1 })).toEqual({
      kind: 'invalid',
      reason: 'Invalid polygon',
    })
    expect(
      organizerBedRaster({
        bed: [
          [0, 0],
          [2, 0],
          [0, 2],
        ],
        resolution: 0,
      }),
    ).toEqual({ kind: 'invalid', reason: 'Invalid resolution' })
    expect(
      organizerBedRaster({
        bed: [
          [0, 0],
          [1001, 0],
          [0, 1001],
        ],
        resolution: 1,
      }),
    ).toEqual({ kind: 'limit', reason: 'Grid is too large' })
  })
})
