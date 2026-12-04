// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  matchProfileByVendorFamily,
  selectLoadedSlotsForPrint,
} from '../../../packages/shared/src/orca-kobra/kobra-ace-loaded-selection.ts'

describe('ACE loaded selection', () => {
  const slots = [
    { status: 5, box_id: 0, global_index: 0, color: 'red' },
    { status: 5, box_id: -1, global_index: 4, color: 'blue' },
    { status: 2, box_id: 0, global_index: 1, color: 'green' },
  ]
  it('selects ready slots by mode and preserves unknown data and order', () => {
    expect(selectLoadedSlotsForPrint(slots, 'ace_hub')).toEqual({
      kind: 'selected',
      slots: [slots[0], slots[1]],
      warning: null,
    })
    expect(selectLoadedSlotsForPrint(slots, 'ace_direct', '0')).toEqual({
      kind: 'selected',
      slots: [slots[0]],
      warning: null,
    })
    expect(selectLoadedSlotsForPrint(slots, 'external')).toEqual({
      kind: 'selected',
      slots: [slots[1]],
      warning: null,
    })
  })
  it('reports fallback rather than silently substituting', () => {
    expect(selectLoadedSlotsForPrint(slots, 'ace_direct', 1)).toEqual({
      kind: 'selected',
      slots: [slots[0]],
      warning: 'default slot 1 is empty, falling back to auto',
    })
    expect(selectLoadedSlotsForPrint(slots, 'ace_direct', 'bad')).toEqual({
      kind: 'selected',
      slots: [slots[0]],
      warning: "default slot 'bad' is not a slot number, using auto",
    })
  })
  it('refuses oversized or malformed observations', () => {
    expect(
      selectLoadedSlotsForPrint(Array(257).fill(slots[0]), 'ace_hub'),
    ).toEqual({ kind: 'invalid', reason: 'invalid or oversized input' })
    expect(
      selectLoadedSlotsForPrint(
        [{ status: NaN, box_id: 0, global_index: 0 }],
        'ace_hub',
      ),
    ).toEqual({ kind: 'invalid', reason: 'invalid or oversized input' })
  })
})

describe('ACE profile matching', () => {
  const profiles = [
    { vendor: 'Vendor', type: 'PLA+', name: 'PLA Basic', id: 1 },
    { vendor: 'vendor', type: 'PLA silk', name: 'PLA Silk Basic', id: 2 },
    { vendor: 'Vendor', type: 'PETG', name: 'PETG Basic', id: 3 },
  ]
  it('ranks word prefixes, keeps first ties and preserves extra fields', () => {
    expect(
      matchProfileByVendorFamily(profiles, 'VENDOR', 'PLA', ['sil']),
    ).toEqual({
      kind: 'matched',
      profile: {
        vendor: 'vendor',
        type: 'PLA silk',
        name: 'PLA Silk Basic',
        id: 2,
      },
    })
    expect(
      matchProfileByVendorFamily(profiles, 'vendor', 'PLA', ['basic']),
    ).toEqual({
      kind: 'matched',
      profile: { vendor: 'Vendor', type: 'PLA+', name: 'PLA Basic', id: 1 },
    })
    expect(matchProfileByVendorFamily(profiles, 'vendor', 'ABS')).toEqual({
      kind: 'not-found',
    })
  })
  it('normalizes families and rejects oversized input', () => {
    expect(
      matchProfileByVendorFamily(
        [{ vendor: 'v', type: 'petg-plus' }],
        'v',
        'PETG',
      ),
    ).toEqual({ kind: 'matched', profile: { vendor: 'v', type: 'petg-plus' } })
    expect(
      matchProfileByVendorFamily([{ vendor: 'v', type: 'TPE' }], 'v', 'TPU'),
    ).toEqual({ kind: 'matched', profile: { vendor: 'v', type: 'TPE' } })
    expect(
      matchProfileByVendorFamily([{ vendor: 'v', type: 'PA12' }], 'v', 'PA'),
    ).toEqual({ kind: 'matched', profile: { vendor: 'v', type: 'PA12' } })
    expect(
      matchProfileByVendorFamily(
        [{ vendor: 'v', type: 'other' }],
        'v',
        'OTHER',
      ),
    ).toEqual({ kind: 'matched', profile: { vendor: 'v', type: 'other' } })
    expect(
      matchProfileByVendorFamily(profiles, 'x'.repeat(257), 'PLA'),
    ).toEqual({ kind: 'invalid', reason: 'invalid or oversized input' })
  })
})
