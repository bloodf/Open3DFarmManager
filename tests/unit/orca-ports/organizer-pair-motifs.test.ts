// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac

import { describe, expect, it } from 'vitest'
import {
  organizerHalfTurnSymmetric,
  organizerPairMotifs,
  type OrganizerRasterMask,
  type OrganizerRasterShape,
} from '../../../packages/shared/src/orca-organizer/organizer-pair-motifs.ts'

function mask(...rows: string[]): OrganizerRasterMask {
  return rows.map((row) => Array.from(row, (cell) => cell === '#'))
}

const a: OrganizerRasterShape = {
  angle: 23,
  raw: mask('..#', '.#.', '#.#'),
  kernel: mask('..###', '.####', '#####', '#####', '#####'),
  pad: 1,
  cx: 4,
  cy: 5,
}
const b: OrganizerRasterShape = {
  angle: 203,
  raw: mask('#.#', '.#.', '#..'),
  kernel: mask('#####', '#####', '#####', '####.', '###..'),
  pad: 1,
  cx: 4,
  cy: 5,
}
const pixel = { ...a, raw: mask('#'), kernel: mask('#'), pad: 0 }

describe('organizerHalfTurnSymmetric', () => {
  it('uses 1% of the first raw mask’s occupied cells, inclusive', () => {
    const full = { raw: mask(...Array<string>(10).fill('##########')) }
    const one = {
      raw: mask('#########.', ...Array<string>(9).fill('##########')),
    }
    const two = {
      raw: mask('########..', ...Array<string>(9).fill('##########')),
    }

    expect(organizerHalfTurnSymmetric(full, one)).toEqual({
      kind: 'success',
      symmetric: true,
    })
    expect(organizerHalfTurnSymmetric(one, full)).toEqual({
      kind: 'success',
      symmetric: false,
    })
    expect(organizerHalfTurnSymmetric(full, two)).toEqual({
      kind: 'success',
      symmetric: false,
    })
    expect(organizerHalfTurnSymmetric(a, b)).toEqual({
      kind: 'success',
      symmetric: false,
    })
    const sameRawDifferentKernel = { ...a, kernel: b.kernel }
    expect(organizerHalfTurnSymmetric(a, sameRawDifferentKernel)).toEqual({
      kind: 'success',
      symmetric: true,
    })
  })

  it('distinguishes asymmetry from malformed, missing and oversized footprints', () => {
    expect(organizerHalfTurnSymmetric(undefined, a)).toEqual({
      kind: 'refused',
      reason: 'invalid-shape',
    })
    expect(organizerHalfTurnSymmetric({ raw: mask('##', '#') }, a)).toEqual({
      kind: 'refused',
      reason: 'invalid-shape',
    })
    expect(organizerHalfTurnSymmetric(a, pixel)).toEqual({
      kind: 'success',
      symmetric: false,
    })
    expect(
      organizerHalfTurnSymmetric(a, { raw: mask('#'.repeat(65_537)) }),
    ).toEqual({
      kind: 'refused',
      reason: 'work-budget',
    })
  })
})

describe('organizerPairMotifs', () => {
  it('returns the pinned source’s box and halo winners with their cropped masks and corners', () => {
    expect(organizerPairMotifs(a, b, [30, 30])).toEqual({
      kind: 'success',
      motifs: [
        {
          shape: {
            angle: 23,
            pad: 1,
            cx: 0,
            cy: 0,
            raw: mask('#.#', '.#.', '#..', '..#', '.#.', '#.#'),
            kernel: mask(
              '#####',
              '#####',
              '#####',
              '#####',
              '#####',
              '#####',
              '#####',
              '#####',
            ),
          },
          aCorner: [3, 0],
          bCorner: [0, 0],
        },
        {
          shape: {
            angle: 23,
            pad: 1,
            cx: 0,
            cy: 0,
            raw: mask('#.#..#', '.#..#.', '#..#.#'),
            kernel: mask(
              '########',
              '########',
              '########',
              '########',
              '########',
            ),
          },
          aCorner: [0, 3],
          bCorner: [0, 0],
        },
        {
          shape: {
            angle: 23,
            pad: 1,
            cx: 0,
            cy: 0,
            raw: mask('#.#.', '.#..', '#..#', '..#.', '.#.#'),
            kernel: mask(
              '#####.',
              '#####.',
              '######',
              '######',
              '######',
              '.#####',
              '.#####',
            ),
          },
          aCorner: [2, 1],
          bCorner: [0, 0],
        },
        {
          shape: {
            angle: 23,
            pad: 1,
            cx: 0,
            cy: 0,
            raw: mask('#.#..', '.#..#', '#..#.', '..#.#'),
            kernel: mask(
              '#####..',
              '#######',
              '#######',
              '#######',
              '#######',
              '..#####',
            ),
          },
          aCorner: [1, 2],
          bCorner: [0, 0],
        },
      ],
    })
  })

  it('keeps stable row-major ties and deduplicates repeated winners', () => {
    expect(organizerPairMotifs(pixel, pixel, [2, 4])).toEqual({
      kind: 'success',
      motifs: [
        {
          shape: {
            angle: 23,
            pad: 0,
            cx: 0,
            cy: 0,
            raw: mask('#', '#'),
            kernel: mask('#', '#'),
          },
          aCorner: [1, 0],
          bCorner: [0, 0],
        },
        {
          shape: {
            angle: 23,
            pad: 0,
            cx: 0,
            cy: 0,
            raw: mask('##'),
            kernel: mask('##'),
          },
          aCorner: [0, 1],
          bCorner: [0, 0],
        },
      ],
    })
  })

  it('applies the area gate and filters selected winners at the bed edge', () => {
    expect(organizerPairMotifs(pixel, pixel, [1, 7])).toEqual({
      kind: 'success',
      motifs: [],
    })
    expect(organizerPairMotifs(pixel, pixel, [1, 8])).toEqual({
      kind: 'success',
      motifs: [
        {
          shape: {
            angle: 23,
            pad: 0,
            cx: 0,
            cy: 0,
            raw: mask('##'),
            kernel: mask('##'),
          },
          aCorner: [0, 1],
          bCorner: [0, 0],
        },
      ],
    })
    expect(organizerPairMotifs(a, b, [4, 256])).toEqual({
      kind: 'success',
      motifs: [],
    })
    expect(organizerPairMotifs(a, pixel, [30, 30])).toEqual({
      kind: 'success',
      motifs: [],
    })
  })

  it('refuses missing shapes, malformed masks, inconsistent padding and invalid beds', () => {
    expect(organizerPairMotifs(a, null, [30, 30])).toEqual({
      kind: 'refused',
      reason: 'invalid-shape',
    })
    expect(
      organizerPairMotifs({ ...a, raw: mask('##', '#') }, b, [30, 30]),
    ).toEqual({
      kind: 'refused',
      reason: 'invalid-shape',
    })
    expect(organizerPairMotifs({ ...a, pad: 0 }, b, [30, 30])).toEqual({
      kind: 'refused',
      reason: 'invalid-shape',
    })
    expect(
      organizerPairMotifs({ ...pixel, kernel: mask('.') }, pixel, [30, 30]),
    ).toEqual({
      kind: 'refused',
      reason: 'invalid-shape',
    })
    expect(organizerPairMotifs(a, b, undefined)).toEqual({
      kind: 'refused',
      reason: 'invalid-bed',
    })
    expect(organizerPairMotifs(a, b, [1.5, 30])).toEqual({
      kind: 'refused',
      reason: 'invalid-bed',
    })
  })

  it('refuses before correlation when either the raster or the offset work exceeds its cap', () => {
    const wide = mask('#'.repeat(65_537))
    const square = mask(...Array<string>(40).fill('#'.repeat(40)))
    expect(
      organizerPairMotifs(
        { ...pixel, raw: wide, kernel: wide },
        pixel,
        [1000, 1000],
      ),
    ).toEqual({ kind: 'refused', reason: 'work-budget' })
    const large = { ...pixel, raw: square, kernel: square }
    expect(organizerPairMotifs(large, large, [1000, 1000])).toEqual({
      kind: 'refused',
      reason: 'work-budget',
    })
  })
})
