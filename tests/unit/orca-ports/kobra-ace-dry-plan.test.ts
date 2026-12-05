// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import { setDryPayload } from '../../../packages/connector/src/kobra-x/orca-ace.ts'

describe('ACE dry payload', () => {
  it('preserves order, duplicates and minute units at both boundaries', () => {
    expect(setDryPayload([3, 0, 3], 30, 10)).toEqual({
      multi_color_box: [
        {
          id: 3,
          drying_status: {
            status: 1,
            target_temp: 30,
            duration: 10,
            remain_time: 10,
          },
        },
        {
          id: 0,
          drying_status: {
            status: 1,
            target_temp: 30,
            duration: 10,
            remain_time: 10,
          },
        },
        {
          id: 3,
          drying_status: {
            status: 1,
            target_temp: 30,
            duration: 10,
            remain_time: 10,
          },
        },
      ],
    })
    expect(setDryPayload([1], 80, 1440)).toEqual({
      multi_color_box: [
        {
          id: 1,
          drying_status: {
            status: 1,
            target_temp: 80,
            duration: 1440,
            remain_time: 1440,
          },
        },
      ],
    })
  })

  it('stops when both values are omitted or null', () => {
    const expected = {
      multi_color_box: [{ id: 2, drying_status: { status: 0 } }],
    }
    expect(setDryPayload([2])).toEqual(expected)
    expect(setDryPayload([2], null, null)).toEqual(expected)
    expect(setDryPayload([2], undefined, null)).toEqual(expected)
  })

  it('refuses invalid identifiers and incomplete or invalid settings', () => {
    for (const ids of [[], [-1], [4], [1.5], [true], ['0'], null]) {
      expect(setDryPayload(ids as number[], 45, 240)).toBeUndefined()
    }
    for (const [temp, duration] of [
      [29, 10],
      [81, 10],
      [30, 9],
      [80, 1441],
      [30.5, 10],
      [30, 10.5],
      [true, 10],
      ['30', 10],
      [null, 10],
      [30, null],
      [NaN, 10],
    ]) {
      expect(
        setDryPayload([0], temp as number, duration as number),
      ).toBeUndefined()
    }
  })
})
