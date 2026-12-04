import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { organizerBaseRaster } from '../../../packages/shared/src/orca-organizer/organizer-base-raster'

const triangle = [
  [
    [-2.25, 0.25],
    [1.5, -1],
    [0.5, 2.25],
  ],
]

/** Expand literal rows from the pinned Python reference into an L-mode image. */
function referencePixels(
  blankRow: string,
  before: number,
  occupied: string[],
  after: number,
) {
  const rows = [
    ...Array<string>(before).fill(blankRow),
    ...occupied,
    ...Array<string>(after).fill(blankRow),
  ]
  return Uint8Array.from(rows.join(''), (pixel) => (pixel === '#' ? 255 : 0))
}

describe('organizerBaseRaster', () => {
  it('keeps the centered origin, fine step, pooling alignment and inclusive boundaries', () => {
    expect(organizerBaseRaster(triangle, 0.75, { pooling: 3 })).toEqual({
      kind: 'raster',
      half: 12,
      size: 24,
      fine: 0.75,
      pixels: referencePixels(
        '........................',
        8,
        [
          '.............##.........',
          '...........#####........',
          '........########........',
          '.......#########........',
          '.......#########........',
          '.......#########........',
          '........#######.........',
          '.........######.........',
          '...........####.........',
          '............##..........',
        ],
        6,
      ),
    })
  })

  it('preserves the opening in a triangulated ring after applying the drawn edge sweeps', () => {
    const ring = [
      [
        [-5, -4],
        [5, -4],
        [2, -2],
      ],
      [
        [-5, -4],
        [2, -2],
        [-2, -2],
      ],
      [
        [5, -4],
        [5, 4],
        [2, 2],
      ],
      [
        [5, -4],
        [2, 2],
        [2, -2],
      ],
      [
        [5, 4],
        [-5, 4],
        [-2, 2],
      ],
      [
        [5, 4],
        [-2, 2],
        [2, 2],
      ],
      [
        [-5, 4],
        [-5, -4],
        [-2, -2],
      ],
      [
        [-5, 4],
        [-2, -2],
        [-2, 2],
      ],
    ]
    const solidRow = '........######################........'
    const holeRow = '........########......########........'
    expect(organizerBaseRaster(ring, 0.5, { slop: 'drawn' })).toEqual({
      kind: 'raster',
      half: 19,
      size: 38,
      fine: 0.5,
      pixels: referencePixels(
        '......................................',
        9,
        [
          ...Array<string>(8).fill(solidRow),
          ...Array<string>(4).fill(holeRow),
          ...Array<string>(8).fill(solidRow),
        ],
        9,
      ),
    })
  })

  it('draws subpixel triangles with the same sweep and collapsed horizontal edges', () => {
    expect(
      organizerBaseRaster(
        [
          [
            [0, 0],
            [1, 0],
            [1, 1],
          ],
        ],
        2,
        { slop: 'drawn' },
      ),
    ).toEqual({
      kind: 'raster',
      half: 7,
      size: 14,
      fine: 2,
      pixels: referencePixels(
        '..............',
        5,
        [
          '......##......',
          '......###.....',
          '......###.....',
          '......###.....',
        ],
        5,
      ),
    })
  })

  it('retains the scanline boundary for a diagonal sweep with tied extrema', () => {
    const result = organizerBaseRaster(
      [
        [
          [4.75, 7.625],
          [-2.375, -5.625],
          [-6.875, -1.125],
        ],
        [
          [5.75, -5.625],
          [4.375, -5.75],
          [5.625, -0.125],
        ],
        [
          [0.125, 3.25],
          [-7.125, -4.875],
          [2.125, 1.875],
        ],
      ],
      0.37,
      { slop: 'drawn' },
    )
    expect(result).toMatchObject({
      kind: 'raster',
      half: 30,
      size: 60,
      fine: 0.37,
    })
    if (result.kind !== 'raster') return
    expect(createHash('sha256').update(result.pixels).digest('hex')).toBe(
      'aec9db258a22e8ffa44afaeb630854bfe7e9e8bb3d486abd9da230c61062bd39',
    )
  })

  it.each([
    { name: 'empty geometry', geometry: [] },
    {
      name: 'untriangulated ring',
      geometry: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ],
      ],
    },
    {
      name: 'vertices with Z',
      geometry: [
        [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
        ],
      ],
    },
    {
      name: 'collinear vertices',
      geometry: [
        [
          [0, 0],
          [1, 1],
          [2, 2],
        ],
      ],
    },
    {
      name: 'non-finite vertices',
      geometry: [
        [
          [0, 0],
          [1, 0],
          [Infinity, 1],
        ],
      ],
    },
    { name: 'sparse input', geometry: new Array<unknown>(2) },
  ])('refuses $name', ({ geometry }) => {
    expect(organizerBaseRaster(geometry, 1)).toEqual({
      kind: 'refused',
      reason: 'unsupported-geometry',
    })
  })

  it('refuses invalid fine steps and alignments', () => {
    expect(organizerBaseRaster(triangle, 0)).toEqual({
      kind: 'refused',
      reason: 'invalid-options',
    })
    expect(organizerBaseRaster(triangle, 1, { pooling: 1.5 })).toEqual({
      kind: 'refused',
      reason: 'invalid-options',
    })
    expect(organizerBaseRaster(triangle, 1, null)).toEqual({
      kind: 'refused',
      reason: 'invalid-options',
    })
    // @ts-expect-error Custom slop arrays can arrive from untyped callers.
    expect(organizerBaseRaster(triangle, 1, { slop: [[0, 0]] })).toEqual({
      kind: 'refused',
      reason: 'invalid-options',
    })
  })

  it('refuses coordinate, allocation and drawing limits', () => {
    expect(
      organizerBaseRaster(
        [
          [
            [0, 0],
            [1_000_001, 0],
            [0, 1],
          ],
        ],
        1,
      ),
    ).toEqual({
      kind: 'refused',
      reason: 'coordinate-limit',
    })
    expect(organizerBaseRaster(triangle, 0.001)).toEqual({
      kind: 'refused',
      reason: 'raster-limit',
    })
    expect(organizerBaseRaster(triangle, 1, { pooling: 513 })).toEqual({
      kind: 'refused',
      reason: 'raster-limit',
    })

    const tooMany = Array.from({ length: 4_097 }, () => triangle[0])
    expect(organizerBaseRaster(tooMany, 1)).toEqual({
      kind: 'refused',
      reason: 'raster-limit',
    })

    const repeated = Array.from({ length: 100 }, () => [
      [-443, 0],
      [10, 0],
      [10, 1],
    ])
    expect(organizerBaseRaster(repeated, 1)).toEqual({
      kind: 'refused',
      reason: 'raster-limit',
    })
  })
})
