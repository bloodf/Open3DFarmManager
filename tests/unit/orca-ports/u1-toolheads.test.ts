import { expect, test } from 'vitest'
import { mapSnapmakerU1Tools } from '../../../packages/connector/src/moonraker/u1-tools.ts'
import { detectU1Firmware } from '../../../packages/connector/src/moonraker/u1-reference/toolheads.ts'

test('projects synthetic U1 tray, feeder and RFID values', () => {
  const mapped = mapSnapmakerU1Tools({
    print_task_config: {
      filament_type: ['PLA', 'NONE'],
      filament_exist: [1, 1],
      filament_color_rgba: ['ff1122ff'],
      filament_color_multi: [
        { nums: 2, colors: ['ff0000', 'bad', '00ff00', '0000ff'] },
      ],
    },
    extruder: {
      state: 'ACTIVATE',
      nozzle_volume_type: 'High Flow',
      pressure_advance: 0.123456,
    },
    'filament_feed left': {
      extruder0: { channel_state: 'load_finish', filament_detected: true },
    },
    filament_detect: {
      info: [
        {
          MAIN_TYPE: 'PLA',
          CARD_UID: [0, 15, 255],
          COLOR_NUMS: 2,
          RGB_1: 16711680,
          RGB_2: 255,
        },
        { CARD_UID: [0, 0] },
      ],
    },
  })
  expect(mapped.reference?.[0]).toMatchObject({
    type: 'PLA',
    loaded: true,
    unnamed: false,
    colour: '#FF1122',
    colours: ['#FF0000', '#00FF00'],
    nozzle: 'high_flow',
    picked: true,
    pressureAdvance: 0.1235,
    feed: { state: 'load_finish', detected: true, error: '' },
    rfid: { type: 'PLA', uid: '000FFF', colours: ['#FF0000', '#0000FF'] },
  })
  expect(mapped.reference?.[1]).toMatchObject({
    loaded: false,
    unnamed: true,
    rfid: null,
  })
  expect(mapped.reference?.[2]).toMatchObject({
    loaded: false,
    unnamed: false,
    rfid: null,
  })
})

test('detects firmware using version or extended status', () => {
  expect(detectU1Firmware({ software_version: '1.6-paxx12' })).toEqual({
    kind: 'extended',
    version: '1.6-paxx12',
  })
  expect(detectU1Firmware({}, { Version: 'v2' })).toEqual({
    kind: 'extended',
    version: 'v2',
  })
  expect(detectU1Firmware({}, null)).toEqual({ kind: 'stock', version: '' })
})
