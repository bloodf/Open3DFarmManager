// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import { extractU1Thumbnail } from '../../../packages/shared/src/orca-u1/u1-gcode-thumbnail.ts'

describe('U1 G-code thumbnail', () => {
  it('selects the first largest completed PNG block and joins its lines', () => {
    expect(
      extractU1Thumbnail([
        '; thumbnail begin 2x2 4',
        '; YQ==',
        '; thumbnail end',
        '; thumbnail_PNG begin 3x2 999',
        ';; YW',
        '; Jj  ',
        '; thumbnail end extra',
        '; thumbnail begin 2x3 4',
        '; ZA==',
        '; thumbnail_PNG end',
      ]),
    ).toBe('YWJj')
  })

  it('validates only the selected block and preserves empty previews', () => {
    expect(
      extractU1Thumbnail([
        '; thumbnail begin 1x1 4',
        '; YQ==',
        '; thumbnail end',
        '; thumbnail begin 2x2 4',
        '; bad!',
        '; thumbnail end',
      ]),
    ).toBeNull()
    expect(
      extractU1Thumbnail(['; thumbnail begin 1x1 0', '; thumbnail end']),
    ).toBe('')
    expect(
      extractU1Thumbnail([
        '; thumbnail begin 0x1 4',
        '; YQ==',
        '; thumbnail end',
      ]),
    ).toBeNull()
    expect(
      extractU1Thumbnail([
        '; thumbnail begin 1x1 3',
        '; YQ=',
        '; thumbnail end',
      ]),
    ).toBeNull()
  })

  it('honors marker spelling, nesting and the 8000-line boundary', () => {
    expect(
      extractU1Thumbnail([
        '; thumbnail_JPG begin 9x9 4',
        '; YQ==',
        '; thumbnail end',
      ]),
    ).toBeNull()
    expect(extractU1Thumbnail(['; thumbnail begin 1x1 4', '; YQ=='])).toBeNull()
    expect(
      extractU1Thumbnail([
        '; thumbnail begin 5x5 4',
        '; YQ==',
        '; thumbnail begin 1x1 4',
        '; Yg==',
        '; thumbnail end',
      ]),
    ).toBe('Yg==')
    expect(
      extractU1Thumbnail([
        ...Array(7997).fill(''),
        '; thumbnail begin 1x1 4',
        '; YQ==',
        '; thumbnail end',
      ]),
    ).toBe('YQ==')
    expect(
      extractU1Thumbnail([
        ...Array(7998).fill(''),
        '; thumbnail begin 1x1 4',
        '; YQ==',
        '; thumbnail end',
      ]),
    ).toBeNull()
  })
})
