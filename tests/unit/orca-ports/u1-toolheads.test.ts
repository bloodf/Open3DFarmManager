// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
// Synthetic source-derived parity cases, never hardware captures.
import { describe, expect, test } from 'vitest'
import {
  mapSnapmakerU1Tools,
  detectSnapmakerU1Firmware,
  probeSnapmakerU1Firmware,
  normalizeSnapmakerU1FirmwareSettings,
  snapmakerU1PresetFilament,
  SNAPMAKER_U1_STATUS_OBJECTS,
} from '../../../packages/connector/src/moonraker/u1-tools.ts'

describe('U1 reference read-only toolheads and RFID', () => {
  test('matches the pinned RfidTests.test_parse reference values', () => {
    const tags = mapSnapmakerU1Tools({
      filament_detect: {
        info: [
          {
            VENDOR: 'Snapmaker',
            MANUFACTURER: 'Snapmaker',
            MAIN_TYPE: 'PLA',
            SUB_TYPE: 'Matte',
            RGB_1: 0xff0000,
            COLOR_NUMS: 1,
            HOTEND_MIN_TEMP: 190,
            HOTEND_MAX_TEMP: 230,
            BED_TEMP: 60,
            SKU: 'S1',
            CARD_UID: [0xde, 0xad, 0xbe, 0xef],
            OFFICIAL: true,
          },
          { VENDOR: 'NONE', MAIN_TYPE: 'NONE', CARD_UID: [0, 0] },
          {
            VENDOR: 'OpenSpool',
            MAIN_TYPE: 'PETG',
            SUB_TYPE: 'NONE',
            COLOR_NUMS: 3,
            RGB_1: 0x111111,
            RGB_2: 0x222222,
            RGB_3: 0x333333,
            CARD_UID: '04AABB',
          },
        ],
      },
    }).tools.map((tool) => tool.rfid)
    expect(tags[0]).toMatchObject({
      uid: 'DEADBEEF',
      vendor: 'Snapmaker',
      sub_type: 'Matte',
      colour: '#FF0000',
      hotend_min: 190,
      hotend_max: 230,
      bed_temp: 60,
      official: true,
    })
    expect(tags[1]).toBeNull()
    expect(tags[2]).toMatchObject({
      sub_type: '',
      colours: ['#111111', '#222222', '#333333'],
      uid: '04AABB',
    })
    expect(tags[3]).toBeNull()
  })
  test('distinguishes named, unnamed, empty and missing records', () => {
    const mapped = mapSnapmakerU1Tools({
      print_task_config: {
        filament_type: ['PLA', 'NONE', 'PETG'],
        filament_exist: [true, true, false],
        filament_vendor: ['NONE', 'Snapmaker'],
        filament_sub_type: ['Basic'],
        filament_color_rgba: ['ff0000ff'],
        filament_color_multi: [
          { nums: 2, colors: ['invalid', '112233', '#aabbcc', '445566'] },
        ],
        filament_official: [true],
      },
      extruder: {
        state: 'ACTIVATE',
        nozzle_volume_type: ' High Flow ',
        pressure_advance: 0.034567,
      },
      extruder1: { state: 'PARKED' },
      'filament_feed left': {
        extruder0: { channel_state: 'wait_insert', filament_detected: false },
      },
      'filament_feed right': {
        extruder0: {
          channel_state: 'load_finish',
          filament_detected: true,
          channel_error: '',
        },
      },
    })
    expect(mapped.tools[0]?.filament).toEqual({
      index: 0,
      type: 'PLA',
      vendor: '',
      sub_type: 'Basic',
      colour: '#FF0000',
      colours: ['#112233', '#AABBCC'],
      official: true,
      loaded: true,
      unnamed: false,
    })
    expect(
      mapped.tools.map((t) => [t.filament?.loaded, t.filament?.unnamed]),
    ).toEqual([
      [true, false],
      [false, true],
      [false, false],
      [false, false],
    ])
    expect(mapped.tools[0]).toMatchObject({
      picked: true,
      nozzle: 'high_flow',
      pressureAdvance: 0.0346,
      feed: { state: 'load_finish', detected: true, error: '' },
    })
    expect(mapped.tools[1]?.picked).toBe(false)
    expect(mapped.tools[3]?.feed).toEqual({
      state: '',
      detected: null,
      error: '',
    })
    expect(mapped.activeTool).toBeNull()
  })

  test('decodes byte UIDs, clamps multi-colour tags, ignores empty reader slots', () => {
    const mapped = mapSnapmakerU1Tools({
      filament_detect: {
        info: [
          {
            MAIN_TYPE: 'PLA',
            CARD_UID: [0, 255, 256, -1, 'bad'],
            COLOR_NUMS: 9,
            RGB_1: 16711680,
            RGB_2: '65280',
            RGB_3: '#0000ff',
            RGB_4: 'invalid',
            RGB_5: 0,
            VENDOR: 'NONE',
            MANUFACTURER: 'Maker',
            HOTEND_MIN_TEMP: 190,
            HOTEND_MAX_TEMP: 220,
            BED_TEMP: 0,
            DIAMETER: 1.75,
            WEIGHT: 1000,
            SKU: '0',
            OFFICIAL: true,
          },
          { MAIN_TYPE: 'NONE', CARD_UID: [0, 0] },
          { MAIN_TYPE: 'PETG', COLOR_NUMS: 'garbage', RGB_1: 255 },
        ],
      },
    })
    expect(mapped.tools[0]?.rfid).toEqual({
      vendor: '',
      manufacturer: 'Maker',
      type: 'PLA',
      sub_type: '',
      colour: '#FF0000',
      colours: ['#FF0000', '#00FF00', '#0000FF', '#000000'],
      hotend_min: 190,
      hotend_max: 220,
      bed_temp: null,
      diameter: 1.75,
      weight: 1000,
      sku: '',
      uid: '00FF00FF',
      official: true,
    })
    expect(mapped.tools[1]?.rfid).toBeNull()
    expect(mapped.tools[2]?.rfid?.colours).toEqual(['#0000FF'])
    expect(mapped.tools[3]?.rfid).toBeNull()
  })

  test('preserves generic projection and handles malformed vendor objects', () => {
    expect(mapSnapmakerU1Tools({}).tools[3]).toEqual({
      index: 3,
      tool: 'T3',
      object: 'extruder3',
      reported: false,
      active: null,
      celsius: null,
      targetCelsius: null,
      filamentDetected: null,
    })
    const mapped = mapSnapmakerU1Tools({
      print_task_config: null,
      filament_detect: { info: [null, 3, []] },
      extruder: { pressure_advance: '0.1' },
    })
    expect(mapped.tools.map((t) => t.rfid)).toEqual([null, null, null, null])
    expect(mapped.tools[0]?.pressureAdvance).toBeUndefined()
    expect(mapped.tools[0]?.filament?.loaded).toBe(false)
    expect(SNAPMAKER_U1_STATUS_OBJECTS.extruder).toEqual([
      'temperature',
      'target',
      'state',
      'nozzle_volume_type',
      'pressure_advance',
    ])
    expect(SNAPMAKER_U1_STATUS_OBJECTS.filament_detect).toEqual([
      'info',
      'state',
    ])
  })
})

describe('U1 firmware read-only metadata', () => {
  test('recognizes extended version markers and API confirmation', () => {
    expect(
      detectSnapmakerU1Firmware({ software_version: 'v2.0-paxx12-24' }),
    ).toEqual({ kind: 'extended', version: 'v2.0-paxx12-24' })
    expect(detectSnapmakerU1Firmware({}, { Version: '2.0' })).toEqual({
      kind: 'extended',
      version: '2.0',
    })
    expect(
      detectSnapmakerU1Firmware({ software_version: 'stock' }, {}),
    ).toEqual({ kind: 'extended', version: 'stock' })
    expect(detectSnapmakerU1Firmware({}, [])).toEqual({
      kind: 'stock',
      version: '',
    })
  })
  test('keeps outages and broken answers inconclusive', () => {
    expect(
      probeSnapmakerU1Firmware({
        status: 200,
        contentType: 'application/json',
        body: '{"Version":"2"}',
      }),
    ).toEqual({ status: { Version: '2' }, conclusive: true })
    for (const status of [null, 500, 503])
      expect(probeSnapmakerU1Firmware({ status })).toEqual({
        status: null,
        conclusive: false,
      })
    for (const body of ['{', 'null', '[]'])
      expect(
        probeSnapmakerU1Firmware({
          status: 200,
          contentType: 'application/json',
          body,
        }),
      ).toEqual({ status: null, conclusive: false })
    expect(probeSnapmakerU1Firmware({ status: 404 })).toEqual({
      status: null,
      conclusive: true,
    })
    expect(
      probeSnapmakerU1Firmware({
        status: 200,
        contentType: 'text/html',
        body: '<html>',
      }),
    ).toEqual({ status: null, conclusive: true })
  })
  test('normalizes display metadata and rejects malformed settings', () => {
    expect(
      normalizeSnapmakerU1FirmwareSettings({
        web: {
          items: [
            {
              id: 'camera-usb',
              current: 0,
              hidden: 'true',
              options: { off: { hidden: true, inputs: [{ name: 'DEVICE' }] } },
            },
          ],
        },
      }),
    ).toEqual([
      {
        id: 'web',
        label: 'web',
        items: [
          {
            id: 'camera-usb',
            label: 'camera-usb',
            description: '',
            help_url: '',
            current: '0',
            hidden: false,
            options: [
              {
                value: 'off',
                label: 'off',
                hidden: true,
                inputs: [
                  {
                    name: 'DEVICE',
                    label: 'DEVICE',
                    placeholder: '',
                    regex: '',
                  },
                ],
              },
            ],
          },
        ],
      },
    ])
    for (const value of [
      [],
      { web: { items: [null] } },
      { web: { items: [{ id: '../escape', options: {} }] } },
    ])
      expect(() => normalizeSnapmakerU1FirmwareSettings(value)).toThrow()
  })
})

describe('U1 tray preset identity', () => {
  test('reports the system parent of user presets with nearest inherited fields', () => {
    const docs: Record<string, unknown> = {
      parent: { filament_id: [' GFSL99 '], inherits: 'base' },
      base: { filament_type: [' PLA '], filament_id: 'ignored' },
    }
    expect(
      snapmakerU1PresetFilament(
        'custom',
        {
          custom: { user: true, inherits: 'system', file: 'unused' },
          system: { file: 'parent' },
          base: { file: 'base' },
        },
        (file) => docs[file],
      ),
    ).toEqual({ id: 'GFSL99', type: 'PLA' })
    expect(
      snapmakerU1PresetFilament('unknown', {}, () => {
        throw Error('must not read')
      }),
    ).toEqual({ id: '', type: '' })
    expect(
      snapmakerU1PresetFilament('toString', {}, () => {
        throw Error('must not read')
      }),
    ).toEqual({ id: '', type: '' })
  })
  test('bounds cycles and never constructs paths from inherits', () => {
    let reads = 0
    expect(
      snapmakerU1PresetFilament('loop', { loop: { file: 'allowed' } }, () => {
        reads++
        return { inherits: 'loop' }
      }),
    ).toEqual({ id: '', type: '' })
    expect(reads).toBe(6)
    expect(
      snapmakerU1PresetFilament(
        'missing',
        { missing: { file: 'missing' } },
        () => {
          throw Error('unreadable')
        },
      ),
    ).toEqual({ id: '', type: '' })
    expect(
      snapmakerU1PresetFilament('a', { a: { file: 'allowed' } }, () => ({
        inherits: '../../outside',
      })),
    ).toEqual({ id: '', type: '' })
  })
})
