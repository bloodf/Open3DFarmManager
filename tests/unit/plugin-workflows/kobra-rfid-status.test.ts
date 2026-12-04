// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import { createKobraXStatus } from '../../../packages/connector/src/kobra-x/status.ts'

describe('Kobra slot observations', () => {
  it('keeps box identity and partial observations without retaining stale RFID', () => {
    const state = createKobraXStatus('printer-a', '127.0.0.1')
    state.report('multiColorBox', {
      data: {
        multi_color_box: [
          {
            id: 0,
            slots: [
              {
                index: 0,
                type: 'PLA+',
                color: [255, 0, 0],
                rfid: 'tag-a',
                consumables_percent: 25,
              },
            ],
          },
          { id: 1, slots: [{ index: 0, type: 'pla_plus', rfid: 'tag-b' }] },
        ],
      },
    })
    expect(state.snapshot().materials).toEqual([
      {
        slot: '0:0',
        materialType: 'PLA+',
        colorHex: 'FF0000FF',
        remainingPercent: 25,
        rfid: { tag: 'tag-a' },
      },
      { slot: '1:0', materialType: 'PLA+', rfid: { tag: 'tag-b' } },
    ])
    state.report('multiColorBox', {
      data: { multi_color_box: [{ id: 0, slots: [{ index: 0, rfid: {} }] }] },
    })
    expect(state.snapshot().materials).toEqual([
      {
        slot: '0:0',
        materialType: 'PLA+',
        colorHex: 'FF0000FF',
        remainingPercent: 25,
      },
      { slot: '1:0', materialType: 'PLA+', rfid: { tag: 'tag-b' } },
    ])
    state.report('multiColorBox', {
      data: {
        multi_color_box: [
          { id: 0, slots: [{ index: 0, consumables_percent: 20 }] },
        ],
      },
    })
    expect(state.snapshot().materials).toEqual([
      {
        slot: '0:0',
        materialType: 'PLA+',
        colorHex: 'FF0000FF',
        remainingPercent: 20,
      },
      { slot: '1:0', materialType: 'PLA+', rfid: { tag: 'tag-b' } },
    ])
    state.report('multiColorBox', {
      data: {
        multi_color_box: [
          { id: 0, slots: [{ index: 0, type: 'x'.repeat(65), rfid: null }] },
        ],
      },
    })
    expect(state.snapshot().materials).toEqual([
      {
        slot: '0:0',
        materialType: 'PLA+',
        colorHex: 'FF0000FF',
        remainingPercent: 20,
      },
      { slot: '1:0', materialType: 'PLA+', rfid: { tag: 'tag-b' } },
    ])
    state.report('multiColorBox', {
      data: { multi_color_box: [{ id: 0, slots: [{ index: 0, status: 0 }] }] },
    })
    expect(state.snapshot().materials).toEqual([
      { slot: '0:0' },
      { slot: '1:0', materialType: 'PLA+', rfid: { tag: 'tag-b' } },
    ])
    state.report('multiColorBox', { data: { multi_color_box: [] } })
    expect(state.snapshot().materials).toEqual([])
  })
  it('clears observations on disconnect and isolates printers', () => {
    const first = createKobraXStatus('first', '127.0.0.1')
    const second = createKobraXStatus('second', '127.0.0.1')
    first.report('multiColorBox', {
      data: {
        multi_color_box: [{ id: 0, slots: [{ type: 'PLA', rfid: {} }] }],
      },
    })
    expect(first.snapshot().materials).toEqual([
      { slot: '0:0', materialType: 'PLA' },
    ])
    expect(second.snapshot().materials).toBeUndefined()
    first.disconnect()
    expect(first.snapshot().materials).toBeUndefined()
  })
})
