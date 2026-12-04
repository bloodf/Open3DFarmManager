// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  aggregateSlots,
  detectFilamentMode,
  type KobraFilamentSlotsResult,
} from '../../../packages/shared/src/orca-kobra/kobra-filament-mode.ts'

function trayIdentities(result: KobraFilamentSlotsResult) {
  if (result.kind === 'refused') throw new Error(result.reason)
  return result.slots.map((slot) => ({
    tray: slot.globalIndex,
    box: slot.boxId,
    position: slot.boxPosition,
    local: slot.index,
  }))
}

describe('Kobra ACE filament topology', () => {
  it('recognizes the holder only from an explicit numeric -1', () => {
    expect(detectFilamentMode([])).toEqual({
      kind: 'observed',
      mode: 'toolhead',
    })
    expect(detectFilamentMode([{ id: -1 }])).toEqual({
      kind: 'observed',
      mode: 'toolhead',
    })
    expect(detectFilamentMode([{ id: '2' }])).toEqual({
      kind: 'observed',
      mode: 'ace_direct',
    })
    expect(detectFilamentMode([{ id: 2 }, { id: -1 }])).toEqual({
      kind: 'observed',
      mode: 'ace_hub',
    })
  })

  it('uses the source external spool when the report lists no holder slots', () => {
    expect(aggregateSlots([{ id: -1, slots: [] }])).toEqual({
      kind: 'observed',
      mode: 'toolhead',
      loadedGlobalIndex: -1,
      slots: [
        {
          globalIndex: 0,
          boxId: -1,
          boxPosition: 0,
          index: 0,
          status: 5,
          materialType: '',
          color: [255, 255, 255],
          rfid: null,
          sku: null,
          remainingPercent: null,
          weightGrams: null,
          brand: '',
          materialName: '',
          activity: '',
          external: true,
        },
      ],
    })
  })

  it('keeps ACE tray identities across report order, ID gaps, and mixed mode', () => {
    const first = { id: 1, loaded_slot: 2, slots: [{ index: 3 }, { index: 0 }] }
    const last = { id: 3, loaded_slot: 1, slots: [{ index: 1 }, { index: 4 }] }
    const holder = {
      id: -1,
      loaded_slot: 2,
      slots: [{ index: 2 }, { index: 3 }],
    }
    const direct = aggregateSlots([last, first])
    const mixed = aggregateSlots([last, holder, first])

    expect(direct).toMatchObject({
      kind: 'observed',
      mode: 'ace_direct',
      loadedGlobalIndex: 13,
    })
    expect(trayIdentities(direct)).toEqual([
      { tray: 7, box: 1, position: 1, local: 3 },
      { tray: 4, box: 1, position: 1, local: 0 },
      { tray: 13, box: 3, position: 3, local: 1 },
    ])
    expect(mixed).toMatchObject({
      kind: 'observed',
      mode: 'ace_hub',
      loadedGlobalIndex: 13,
    })
    expect(trayIdentities(mixed)).toEqual([
      { tray: 7, box: 1, position: 1, local: 3 },
      { tray: 4, box: 1, position: 1, local: 0 },
      { tray: 13, box: 3, position: 3, local: 1 },
      { tray: 18, box: -1, position: 4, local: 2 },
    ])
    expect(aggregateSlots([{ id: 3, loaded_slot: 4 }, holder])).toMatchObject({
      kind: 'observed',
      mode: 'ace_hub',
      loadedGlobalIndex: 18,
    })
  })

  it('uses positional slots only when the entire box omits explicit indices', () => {
    const report = aggregateSlots([
      { id: 0, slots: [{ index: null }, {}, {}, {}, {}] },
      {
        id: 2,
        slots: [
          { index: 2 },
          {},
          { index: 2 },
          { index: true },
          { index: '1' },
        ],
      },
    ])
    expect(trayIdentities(report)).toEqual([
      { tray: 0, box: 0, position: 0, local: 0 },
      { tray: 1, box: 0, position: 0, local: 1 },
      { tray: 2, box: 0, position: 0, local: 2 },
      { tray: 3, box: 0, position: 0, local: 3 },
      { tray: 10, box: 2, position: 2, local: 2 },
    ])
  })

  it('normalizes slot metadata and reports percentages and grams directly', () => {
    expect(
      aggregateSlots([
        {
          id: -1,
          loaded_slot: '3',
          slots: [
            {
              status: '5',
              type: 'PLA',
              color: [-3, '128.9', 300, 7],
              rfid: '42',
              sku: 123,
              consumables_percent: '27.5',
              weight: '750',
              brand_name: ' PUBLIC ',
              material_name: 'Matte PLA',
            },
            {
              status: 'unknown',
              color: [12, 4],
              rfid: 'unknown',
              weight: 'NaN',
            },
          ],
        },
      ]),
    ).toEqual({
      kind: 'observed',
      mode: 'toolhead',
      loadedGlobalIndex: 3,
      slots: [
        {
          globalIndex: 0,
          boxId: -1,
          boxPosition: 0,
          index: 0,
          status: 5,
          materialType: 'PLA',
          color: [0, 128, 255],
          rfid: 42,
          sku: '123',
          remainingPercent: 27.5,
          weightGrams: 750,
          brand: '',
          materialName: 'Matte PLA',
          activity: '',
        },
        {
          globalIndex: 1,
          boxId: -1,
          boxPosition: 0,
          index: 1,
          status: 0,
          materialType: '',
          color: [255, 255, 255],
          rfid: 0,
          sku: null,
          remainingPercent: null,
          weightGrams: null,
          brand: '',
          materialName: '',
          activity: '',
        },
      ],
    })
  })

  it('refuses invalid, oversized and duplicate ownership reports', () => {
    expect(aggregateSlots({})).toEqual({
      kind: 'refused',
      reason: 'invalid-box-list',
    })
    expect(detectFilamentMode([{ id: 1 }, { id: '1' }])).toEqual({
      kind: 'refused',
      reason: 'duplicate-box-id',
    })
    expect(aggregateSlots([{ id: -1 }, { id: -1 }])).toEqual({
      kind: 'refused',
      reason: 'duplicate-box-id',
    })
    expect(
      aggregateSlots([{ id: 0, slots: Array.from({ length: 65 }) }]),
    ).toEqual({
      kind: 'refused',
      reason: 'report-limit',
    })
    expect(detectFilamentMode(Array.from({ length: 65 }))).toEqual({
      kind: 'refused',
      reason: 'report-limit',
    })
  })

  it('refuses ambiguous box ownership without inventing an external spool', () => {
    expect(aggregateSlots([{ id: '-1' }])).toEqual({
      kind: 'refused',
      reason: 'invalid-box-id',
    })
    expect(detectFilamentMode([{ id: 0 }, { slots: [{ index: 1 }] }])).toEqual({
      kind: 'refused',
      reason: 'invalid-box-id',
    })
    expect(aggregateSlots([{ id: false }])).toEqual({
      kind: 'refused',
      reason: 'invalid-box-id',
    })
    expect(aggregateSlots([{ id: 0.5 }])).toEqual({
      kind: 'refused',
      reason: 'invalid-box-id',
    })
    expect(aggregateSlots([{ id: -1, slots: {} }])).toEqual({
      kind: 'refused',
      reason: 'invalid-slot-list',
    })
  })

  it('refuses slot metadata outside the supported schema without exposing its value', () => {
    expect(
      aggregateSlots([
        { id: 0, slots: [{ index: 0, future_field: 'synthetic value' }] },
      ]),
    ).toEqual({ kind: 'refused', reason: 'unsupported-slot-metadata' })
    expect(aggregateSlots([{ id: -1, slots: [null] }])).toEqual({
      kind: 'refused',
      reason: 'unsupported-slot-metadata',
    })
  })
})
