// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it, vi } from 'vitest'
import {
  timelapseCover,
  timelapseVideos,
  U1_TIMELAPSE_COVER_MAX,
} from '../../../packages/shared/src/orca-u1/u1-timelapse-files'

describe('U1 timelapse files', () => {
  it('pairs exact names before covers, orders covers before frames and keeps source units', () => {
    expect(
      timelapseVideos([
        { path: 'a_20260102030405.mp4', size: 123, modified: 20 },
        { path: 'a_20260102030405.jpg' },
        { path: 'a_20260102030405_cover.jpeg' },
        { path: 'a_20260102030405_cover.mp4', modified: 10 },
        { path: 'a_20260102030405_cover.jpg' },
        { path: 'z.mp4', size: true, modified: '22' },
      ]),
    ).toEqual([
      {
        path: 'timelapse/a_20260102030405.mp4',
        file: 'a_20260102030405.mp4',
        name: 'a',
        size: 123,
        modified: 20,
        cover: 'timelapse/a_20260102030405.jpg',
        pictures: ['timelapse/a_20260102030405.jpg'],
      },
      {
        path: 'timelapse/a_20260102030405_cover.mp4',
        file: 'a_20260102030405_cover.mp4',
        name: 'a_20260102030405_cover',
        size: null,
        modified: 10,
        cover: 'timelapse/a_20260102030405_cover.jpeg',
        pictures: [
          'timelapse/a_20260102030405_cover.jpeg',
          'timelapse/a_20260102030405_cover.jpg',
        ],
      },
      {
        path: 'timelapse/z.mp4',
        file: 'z.mp4',
        name: 'z',
        size: null,
        modified: null,
        cover: null,
        pictures: [],
      },
    ])
  })
  it('prefers a cover to a last frame when there is no exact video owner', () => {
    expect(
      timelapseVideos([
        { path: 'b.mp4' },
        { path: 'b.jpg' },
        { path: 'b_cover.jpg' },
      ])[0]?.pictures,
    ).toEqual(['timelapse/b_cover.jpg', 'timelapse/b.jpg'])
  })
  it('ignores malformed paths and prevents ambiguous video ownership', () => {
    expect(timelapseVideos(null)).toEqual([])
    expect(
      timelapseVideos([
        null,
        {},
        { path: '.hidden.mp4' },
        { path: 'x/../bad.mp4' },
        { path: 'x//bad.mp4' },
        { path: 'a.mp4', modified: -1 },
        { path: 'a.MP4' },
        { path: 'a.jpg' },
        { path: 'a_cover.jpg' },
      ]),
    ).toEqual([
      {
        path: 'timelapse/a.MP4',
        file: 'a.MP4',
        name: 'a',
        size: null,
        modified: null,
        cover: null,
        pictures: [],
      },
      {
        path: 'timelapse/a.mp4',
        file: 'a.mp4',
        name: 'a',
        size: null,
        modified: -1,
        cover: null,
        pictures: [],
      },
    ])
  })
  it('normalizes the cover path and returns JPEG data', async () => {
    const read = vi.fn(async () => new Uint8Array([255, 216, 0]))
    await expect(timelapseCover(' /timelapse//./a.JPEG/ ', read)).resolves.toBe(
      'data:image/jpeg;base64,/9gA',
    )
    expect(read).toHaveBeenCalledWith('timelapse/a.JPEG', 1048576)
  })
  it('rejects traversal, wrong roots, extensions, non-JPEG and oversized data', async () => {
    const read = vi.fn(async () => new Uint8Array([255, 216]))
    for (const path of [
      'camera/a.jpg',
      'timelapse/../a.jpg',
      'timelapse/a.png',
    ])
      await expect(timelapseCover(path, read)).rejects.toThrow()
    expect(read).not.toHaveBeenCalled()
    await expect(
      timelapseCover('timelapse/a.jpg', async () => new Uint8Array([255])),
    ).rejects.toThrow('not JPEG')
    await expect(
      timelapseCover(
        'timelapse/a.jpg',
        async () => new Uint8Array(U1_TIMELAPSE_COVER_MAX + 1),
      ),
    ).rejects.toThrow('too large')
    const max = new Uint8Array(U1_TIMELAPSE_COVER_MAX)
    max.set([255, 216])
    expect(
      (await timelapseCover('timelapse/a.jpg', async () => max)).startsWith(
        'data:image/jpeg;base64,/9g',
      ),
    ).toBe(true)
  })
})
