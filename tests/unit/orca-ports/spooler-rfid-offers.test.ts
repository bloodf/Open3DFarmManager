// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  rfidOffer,
  rfidOffers,
  trayTag,
} from '../../../packages/shared/src/orca-spooler/spooler-rfid-offers.ts'

const tray = {
  tray_uuid: 'bb:bb:bb:bb;aa:aa:aa:aa',
  tag_uid: 'CCCCCCCC',
  tray_type: ' PLA ',
  tray_sub_brands: ' Basic ',
  cols: ['#112233ff', 'abcdef', 'bad'],
  tray_color: 'ffffff',
  remain: '0',
  tray_weight: '100000',
  tray_diameter: '1.75',
  nozzle_temp_min: '190.9',
  nozzle_temp_max: '240.1',
}
const offer = {
  tag: 'AAAAAAAA',
  type: 'PLA',
  name: 'Basic',
  colours: ['112233', 'ABCDEF'],
  remain: 0,
  weight: 100000,
  diameter: 1.75,
  nozzle: [190, 240],
}

describe('Spooler RFID offers', () => {
  it('chooses the smallest tray UUID before the chip ID and maps the report', () => {
    expect(trayTag(tray)).toBe('AAAAAAAA')
    expect(trayTag({ tray_uuid: '00000000', tag_uid: 'cc:cc:cc:cc' })).toBe(
      'CCCCCCCC',
    )
    expect(rfidOffer(tray, new Set())).toEqual(offer)
  })
  it('rejects unknown, assigned, known and non-RFID trays', () => {
    expect(rfidOffer(null, new Set())).toBeNull()
    expect(
      rfidOffer({ tag_uid: 'AAAAAAAA', tray_type: 'PLA' }, new Set()),
    ).toBeNull()
    expect(rfidOffer({ ...tray, spool_id: 0 }, new Set())).toBeNull()
    expect(rfidOffer(tray, new Set(['CCCCCCCC']))).toBeNull()
    expect(rfidOffer(tray, new Set())).toEqual(offer)
  })
  it('preserves invalid values as unknown and falls back to the single tray colour', () => {
    expect(
      rfidOffer(
        {
          ...tray,
          cols: ['112233'],
          tray_color: '#aabbccff',
          remain: true,
          tray_weight: '100001',
          tray_diameter: '0',
          nozzle_temp_min: '300',
          nozzle_temp_max: '200',
        },
        new Set(),
      ),
    ).toEqual({
      ...offer,
      colours: ['AABBCC'],
      remain: null,
      weight: null,
      diameter: null,
      nozzle: null,
    })
  })
  it('orders slots, suppresses skipped and duplicate tags, and requires a checked cache', () => {
    const other = { tray_uuid: 'DDDDDDDD', tray_type: 'PETG' }
    const context = {
      source: 'spoolman',
      origin: 'http://local',
      cacheOrigin: 'http://local',
      cacheTime: 1,
      known: new Set<string>(),
      checked: new Set(['AAAAAAAA', 'DDDDDDDD']),
      skipped: new Map<string, string[]>(),
      printers: [
        {
          id: 'p',
          units: new Map([
            [
              2,
              new Map([
                [3, tray],
                [1, other],
              ]),
            ],
            [1, new Map([[0, tray]])],
          ]),
          ext: other,
        },
      ],
    }
    expect(rfidOffers(context)).toEqual([
      { ...offer, printer: 'p', unit: 1, slot: 0 },
      {
        tag: 'DDDDDDDD',
        type: 'PETG',
        name: 'PETG',
        colours: [],
        remain: null,
        weight: null,
        diameter: null,
        nozzle: null,
        printer: 'p',
        unit: 2,
        slot: 1,
      },
    ])
    expect(
      rfidOffers({ ...context, skipped: new Map([['p', ['CCCCCCCC']]]) }),
    ).toEqual([
      {
        tag: 'DDDDDDDD',
        type: 'PETG',
        name: 'PETG',
        colours: [],
        remain: null,
        weight: null,
        diameter: null,
        nozzle: null,
        printer: 'p',
        unit: 2,
        slot: 1,
      },
    ])
    expect(rfidOffers({ ...context, cacheTime: 0 })).toEqual([])
  })
})

it('follows Python truthiness and conversion for non-string report values', () => {
  expect(
    rfidOffer(
      {
        tray_uuid: { uid: [], id: 'aabbccdd' },
        tray_type: true,
        tray_sub_brands: [],
        remain: '1_0',
        cols: [123456, '123456'],
      },
      new Set(),
    ),
  ).toEqual({
    tag: 'AABBCCDD',
    type: 'True',
    name: 'True',
    colours: [],
    remain: 10,
    weight: null,
    diameter: null,
    nozzle: null,
  })
  expect(
    rfidOffer(
      { tray_uuid: 'AAAAAAAA', tray_type: [], tray_sub_brands: 'x' },
      new Set(),
    ),
  ).toBeNull()
  expect(trayTag({ tray_uuid: '["bbbbbbbb", "aaaaaaaa"]' })).toBe('AAAAAAAA')
})
