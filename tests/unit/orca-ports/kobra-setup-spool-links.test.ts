// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  pageData,
  pageSlots,
  spoolLinks,
} from '../../../packages/shared/src/orca-kobra/kobra-setup-spool-links.ts'

const slot = {
  global_index: 8,
  box_id: 3,
  box_pos: 2,
  index: 1,
  type: 'pla_plus',
  color: [1, 128, 255, 0],
  usable: true,
  percent: 30,
}

describe('Kobra setup observations', () => {
  it('links explicit IDs, retaining last duplicate and clamping fractions', () => {
    expect(
      spoolLinks(
        [
          { id: 7, vendor: 'Old', remaining: 2, initial: 4 },
          {
            id: 7,
            vendor: 'Vendor',
            name: 'Blue',
            remaining: 120,
            initial: 100,
          },
          { id: '7', material: 'PETG', remaining: -1, initial: 10 },
          { id: 9, remaining: 10, initial: 0 },
        ],
        [
          { globalIndex: 8, spoolId: 7 },
          { globalIndex: 9, spoolId: '7' },
          { globalIndex: 10, spoolId: 9 },
          { globalIndex: 11, spoolId: 99 },
        ],
      ),
    ).toEqual({
      ok: true,
      value: {
        8: { name: 'Vendor Blue', fraction: 1 },
        9: { name: 'PETG', fraction: 0 },
        10: { name: 'Spoolman', fraction: null },
      },
    })
  })

  it('derives slots in source order, preferring link fraction and hiding unusable amounts', () => {
    expect(
      pageSlots(
        [
          slot,
          { ...slot, global_index: 9, type: 'TPE', usable: false },
          { ...slot, global_index: 10, type: 'other', percent: 120 },
        ],
        {
          8: { name: 'Blue', fraction: 0.5 },
          9: { name: 'Other', fraction: 0.7 },
        },
      ),
    ).toEqual({
      ok: true,
      value: [
        {
          tray: 9,
          global_index: 8,
          box_id: 3,
          index: 1,
          type: 'pla_plus',
          family: 'PLA',
          material: 'PLA+',
          colour: '#0180FF',
          usable: true,
          spool: 'Blue',
          fraction: 0.5,
        },
        {
          tray: 9,
          global_index: 9,
          box_id: 3,
          index: 1,
          type: 'TPE',
          family: 'TPU',
          material: 'TPU',
          colour: '#0180FF',
          usable: false,
          spool: 'Other',
          fraction: null,
        },
        {
          tray: 9,
          global_index: 10,
          box_id: 3,
          index: 1,
          type: 'other',
          family: 'OTHER',
          material: 'OTHER',
          colour: '#0180FF',
          usable: true,
          spool: '',
          fraction: 1,
        },
      ],
    })
  })

  it('falls back from an unknown linked amount and preserves page data and job identity', () => {
    expect(
      pageData({
        printer: 'p',
        job: { id: 'j', unknown: 4 },
        filaments: [{ type: 'PLA' }],
        slots: [slot],
        links: { 8: { name: 'spool', fraction: null } },
        trays: { 0: 9 },
        options: [{ key: 'x' }],
        auto_feed: null,
        remember: true,
      }),
    ).toEqual({
      ok: true,
      value: {
        printer: 'p',
        job: { id: 'j', unknown: 4 },
        filaments: [{ type: 'PLA' }],
        slots: [
          {
            tray: 9,
            global_index: 8,
            box_id: 3,
            index: 1,
            type: 'pla_plus',
            family: 'PLA',
            material: 'PLA+',
            colour: '#0180FF',
            usable: true,
            spool: 'spool',
            fraction: 0.3,
          },
        ],
        trays: { 0: 9 },
        options: [{ key: 'x' }],
        auto_feed: null,
        remember: true,
      },
    })
  })

  it('refuses malformed slots and oversized input explicitly', () => {
    expect(pageSlots([{ ...slot, color: [1, 2] }], {})).toEqual({
      ok: false,
      reason: 'invalid-input',
    })
    expect(
      spoolLinks(
        [],
        Array.from({ length: 4097 }, () => ({ globalIndex: 0, spoolId: 1 })),
      ),
    ).toEqual({ ok: false, reason: 'limit-exceeded' })
    expect(pageSlots([{ ...slot, percent: Number.NaN }], {})).toEqual({
      ok: true,
      value: [
        {
          tray: 9,
          global_index: 8,
          box_id: 3,
          index: 1,
          type: 'pla_plus',
          family: 'PLA',
          material: 'PLA+',
          colour: '#0180FF',
          usable: true,
          spool: '',
          fraction: null,
        },
      ],
    })
  })
})
