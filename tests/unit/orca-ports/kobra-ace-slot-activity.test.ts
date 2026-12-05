// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  slotActivityMap,
  slotUsableForPrint,
} from '../../../packages/shared/src/orca-kobra/kobra-ace-slot-activity'

describe('ACE slot activity', () => {
  it('applies readiness and source mode rules, including unknown modes', () => {
    expect(slotUsableForPrint({ status: 5, box_id: -1 }, 'ace_hub')).toBe(true)
    expect(slotUsableForPrint({ status: 5, box_id: -1 }, 'ace_direct')).toBe(
      false,
    )
    expect(slotUsableForPrint({ status: 5, box_id: 0 }, 'ace_direct')).toBe(
      true,
    )
    expect(slotUsableForPrint({ status: 5, box_id: -1 }, 'unknown')).toBe(true)
    expect(slotUsableForPrint({ status: 4, box_id: 0 }, 'ace_hub')).toBe(false)
  })
  it('marks a swap, pending mismatch, and completion', () => {
    const box = {
      id: 1,
      slots: [{ status: 5 }, { status: 5 }],
      feed_status: { current_status: 1, slot_index: 1, type: 1 },
    }
    expect(slotActivityMap([box], 2, 'ace_direct')).toEqual({
      2: 'unloading',
      5: 'loading',
    })
    expect(slotActivityMap([box], 2, 'ace_direct', 6)).toEqual({
      2: 'unloading',
    })
    expect(
      slotActivityMap(
        [{ ...box, feed_status: { ...box.feed_status, current_status: 10 } }],
        2,
        'ace_direct',
      ),
    ).toEqual({ 2: 'loaded' })
    expect(slotActivityMap([], -1, 'toolhead')).toEqual({})
  })
  it('uses reported indices, ignores invalid slots and maps the hub head after the last ACE', () => {
    const head = {
      id: -1,
      slots: [
        { index: 1, status: '5' },
        { index: 0, status: 0 },
      ],
      feed_status: { current_status: '0', slot_index: '1', type: '2' },
    }
    expect(slotActivityMap([{ id: 3 }, head], -1, 'ace_hub')).toEqual({
      17: 'unloading',
    })
    expect(
      slotActivityMap(
        [
          {
            ...head,
            slots: [
              { index: 2, status: 5 },
              { index: 2, status: 5 },
            ],
          },
        ],
        -1,
        'toolhead',
      ),
    ).toEqual({})
    expect(
      slotActivityMap(
        [
          {
            ...head,
            feed_status: { current_status: 'bad', slot_index: 1, type: 1 },
          },
        ],
        0,
        'toolhead',
      ),
    ).toEqual({ 0: 'loaded' })
  })
})
