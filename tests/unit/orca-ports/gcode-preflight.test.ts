// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  parseGcodeMetadata,
  preflightGcode,
  preflightGcodePreset,
} from '../../../packages/shared/src/print-file/gcode-meta.ts'

const bytes = (text: string) => new TextEncoder().encode(text)
const source = (text: string) => {
  const data = bytes(text)
  return {
    size: data.length,
    read: async (offset: number, length: number) =>
      data.slice(offset, offset + length),
  }
}
const good =
  '; thumbnail begin 8x8 4\n; abcd\n; thumbnail end\n; CONFIG_BLOCK_END\n'

describe('source-derived G-code preflight', () => {
  it('reports source structural findings in order', async () => {
    expect(await preflightGcode(source(good))).toEqual({
      status: 'checked',
      findings: [],
    })
    expect(await preflightGcode(source(''))).toEqual({
      status: 'checked',
      findings: [
        { code: 'missing_config_block' },
        { code: 'missing_thumbnail' },
      ],
    })
    expect(
      await preflightGcode(source(good.replace('; CONFIG_BLOCK_END', ''))),
    ).toEqual({
      status: 'checked',
      findings: [{ code: 'missing_config_block' }],
    })
    expect(await preflightGcode(source('; CONFIG_BLOCK_END\n'))).toEqual({
      status: 'checked',
      findings: [{ code: 'missing_thumbnail' }],
    })
    for (const tag of ['thumbnail_JPG', 'thumbnail_QOI']) {
      expect(
        await preflightGcode(
          source(good.replace('thumbnail begin', `${tag} begin`)),
        ),
      ).toEqual({
        status: 'checked',
        findings: [{ code: 'thumbnail_not_png' }],
      })
    }
    expect(
      await preflightGcode(source(good + '; thumbnail_JPG begin 8x8 4\n')),
    ).toEqual({ status: 'checked', findings: [] })
  })

  it('reads bounded windows and reports incomplete reads instead of guessing', async () => {
    const data = bytes(
      '; thumbnail begin 8x8 4\n' +
        'x'.repeat(2 * 1024 * 1024) +
        '; CONFIG_BLOCK_END',
    )
    const reads: number[] = []
    expect(
      await preflightGcode({
        size: data.length,
        read: async (offset, length) => {
          reads.push(length)
          return data.slice(offset, offset + length)
        },
      }),
    ).toEqual({ status: 'checked', findings: [] })
    expect(reads).toEqual([1048576, 262144])
    expect(
      await preflightGcode({ size: 10, read: async () => new Uint8Array() }),
    ).toEqual({ status: 'unavailable', reason: 'short_read' })
    expect(
      await preflightGcode({
        size: 1,
        read: async () => {
          throw new Error('read')
        },
      }),
    ).toEqual({ status: 'unavailable', reason: 'read_failed' })
    expect(
      await preflightGcode({ size: -1, read: async () => new Uint8Array() }),
    ).toEqual({ status: 'unavailable', reason: 'invalid_size' })
  })

  it('honors window edges and exact source markers', async () => {
    const crossing =
      '; thumbnail begin 8x8 4\n' +
      'x'.repeat(1048576 - 29) +
      '; CONFIG_BLOCK_END'
    expect(await preflightGcode(source(crossing))).toEqual({
      status: 'checked',
      findings: [],
    })
    const middle =
      '; thumbnail begin 8x8 4\n' +
      'x'.repeat(1048576) +
      '; CONFIG_BLOCK_END' +
      'x'.repeat(1048576)
    expect(await preflightGcode(source(middle))).toEqual({
      status: 'checked',
      findings: [{ code: 'missing_config_block' }],
    })
    expect(
      await preflightGcode(
        source('; Thumbnail begin 8x8 4\n; CONFIG_BLOCK_END'),
      ),
    ).toEqual({ status: 'checked', findings: [{ code: 'missing_thumbnail' }] })
  })

  it('retains preset uncertainty and source PNG rules', () => {
    expect(
      preflightGcodePreset({
        skipConfigBlock: '0',
        thumbnails: '32x32/PNG, 300x300/PNG',
      }),
    ).toEqual([])
    expect(
      preflightGcodePreset({
        skipConfigBlock: true,
        thumbnails: '300x300/JPG',
      }),
    ).toEqual([
      { code: 'preset_skips_config_block' },
      { code: 'preset_no_png', thumbnails: '300x300/JPG' },
    ])
    expect(preflightGcodePreset({ thumbnails: '' })).toEqual([
      { code: 'preset_no_png', thumbnails: '-' },
    ])
    expect(
      preflightGcodePreset({ thumbnails: '96x96/QOI, 300x300/png' }),
    ).toEqual([])
    expect(preflightGcodePreset({ thumbnails: '300x300' })).toEqual([])
    expect(preflightGcodePreset({})).toEqual([])
    expect(parseGcodeMetadata('; layer_height = 0.2\n').layerHeightMm).toBe(0.2)
  })
})
