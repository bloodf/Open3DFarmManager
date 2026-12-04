// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
import { describe, expect, it } from 'vitest'
import {
  arrangePlate,
  parseShapes,
} from '../../../apps/farm/app/utils/plate-arranger/index.ts'

const arrange = (
  text: string,
  width: number,
  height: number,
  rotate = false,
  spacing = 0,
) => arrangePlate({ text, width, height, rotate, spacing })
describe('source-derived synthetic raster parity', () => {
  it('interlocks an L and square rather than colliding their bounding boxes', () => {
    expect(arrange('###\n#..\n#..\n\n##\n##', 3, 3)).toEqual({
      placed: [
        {
          index: 0,
          angle: 0,
          cells: [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
            { x: 2, y: 0 },
            { x: 0, y: 1 },
            { x: 0, y: 2 },
          ],
        },
        {
          index: 1,
          angle: 0,
          cells: [
            { x: 1, y: 1 },
            { x: 2, y: 1 },
            { x: 1, y: 2 },
            { x: 2, y: 2 },
          ],
        },
      ],
      failed: [],
    })
  })
  it('keeps the real hole in a washer free', () => {
    expect(arrange('###\n#.#\n###\n\n#', 3, 3).placed[1]).toEqual({
      index: 1,
      angle: 0,
      cells: [{ x: 1, y: 1 }],
    })
  })
  it('preserves rotation disabled, but a quarter turn fits the bar', () => {
    expect(arrange('###', 1, 3)).toEqual({ placed: [], failed: [0] })
    expect(arrange('###', 1, 3, true)).toEqual({
      placed: [
        {
          index: 0,
          angle: 90,
          cells: [
            { x: 0, y: 0 },
            { x: 0, y: 1 },
            { x: 0, y: 2 },
          ],
        },
      ],
      failed: [],
    })
  })
  it('uses source spacing dilation and stamps only raw cells', () => {
    expect(arrange('#\n\n#', 5, 3, false, 1)).toEqual({
      placed: [
        { index: 0, angle: 0, cells: [{ x: 1, y: 1 }] },
        { index: 1, angle: 0, cells: [{ x: 3, y: 1 }] },
      ],
      failed: [],
    })
  })
  it('breaks placement ties by x+y and row-major order deterministically', () => {
    expect(arrange('#\n\n#', 2, 2).placed[1]).toEqual({
      index: 1,
      angle: 0,
      cells: [{ x: 1, y: 0 }],
    })
    expect(arrange('##', 2, 1, true).placed[0]?.angle).toBe(0)
  })
  it('rejects malformed and oversized inputs at the used page API boundary', () => {
    for (const text of [
      '',
      '..',
      '#x',
      '##\n#',
      '#'.repeat(17),
      Array(13).fill('#').join('\n\n'),
      '#'.repeat(4001),
    ])
      expect(() => parseShapes(text)).toThrow()
    for (const width of [0, 49, NaN, Infinity, 2.5])
      expect(() => arrange('#', width, 3)).toThrow()
    for (const gap of [-1, 5, NaN, Infinity])
      expect(() => arrange('#', 3, 3, false, gap)).toThrow()
  })
  it('stops expensive valid requests with a deterministic budget', () => {
    expect(() =>
      arrange(
        Array(12)
          .fill(Array(16).fill('#'.repeat(16)).join('\n'))
          .join('\n\n'),
        48,
        48,
        true,
      ),
    ).toThrow('Limite de cálculo')
  })
})
