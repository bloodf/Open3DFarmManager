import { describe, expect, test, vi } from 'vitest'
import {
  describeU1Toolheads,
  multiColours,
  normColour,
  u1FeedStates,
  u1RfidTags,
} from '../../packages/connector/src/moonraker/orca-u1-observations.ts'
import {
  SNAPMAKER_U1_STATUS_OBJECTS,
  mapSnapmakerU1Tools,
  snapmakerU1Materials,
} from '../../packages/connector/src/moonraker/u1-tools.ts'
import { PrinterState } from '../../packages/farm-protocol/src/state.ts'

/**
 * All frames below are made up from the field names u1control reads
 * (bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee,
 * src/u1control/u1.py). Nothing here was captured on a printer.
 */
const TASK = {
  filament_type: ['PLA', 'NONE', 'PETG', ''],
  filament_vendor: ['Snapmaker', 'NONE', 'Generic', ''],
  filament_sub_type: ['Matte', 'NONE', 'NONE', ''],
  filament_color_rgba: ['ff8800ff', 'FFFFFFFF', '00AA11', 'zz'],
  filament_color_multi: [
    { nums: 2, colors: ['112233', '445566', '778899'] },
    null,
    {},
    { colors: ['abcdef'] },
  ],
  filament_official: [true, false, false, false],
  filament_exist: [true, true, false, null],
}
const FEED = {
  'filament_feed left': {
    extruder0: {
      channel_state: 'load_finish',
      filament_detected: true,
      channel_error: '',
    },
    extruder1: { channel_state: 'wait_insert', filament_detected: false },
  },
  'filament_feed right': {
    extruder2: { filament_detected: 'yes' },
  },
}
const DETECT = {
  info: [
    {
      MAIN_TYPE: 'PLA',
      VENDOR: 'Snapmaker',
      SKU: 'SKU-1',
      CARD_UID: [1, 171, 0, 255],
    },
    { MAIN_TYPE: 'NONE', CARD_UID: [0, 0, 0, 0] },
    { MAIN_TYPE: 0, CARD_UID: '04A1B2' },
    'garbage',
  ],
}

describe('u1control toolhead material port', () => {
  test('norm_colour and multi_colours keep the reference shapes', () => {
    expect(normColour('#ff0000')).toBe('#FF0000')
    expect(normColour('FF0000FF')).toBe('#FF0000')
    expect(normColour('ff00')).toBeNull()
    expect(normColour(undefined)).toBeNull()
    expect(
      multiColours({ nums: 2, colors: ['112233', 'bad', '445566', '778899'] }),
    ).toEqual(['#112233', '#445566'])
    expect(multiColours({ nums: 0, colors: ['112233'] })).toEqual(['#112233'])
    expect(multiColours({ colors: 'x' })).toEqual([])
  })

  test('describe_toolheads: named, unnamed and empty physical heads', () => {
    const heads = describeU1Toolheads(TASK)
    expect(heads).toHaveLength(4)
    expect(heads[0]).toEqual({
      index: 0,
      reported: true,
      type: 'PLA',
      vendor: 'Snapmaker',
      subType: 'Matte',
      colour: '#FF8800',
      colours: ['#112233', '#445566'],
      official: true,
      loaded: true,
      unnamed: false,
    })
    // NONE with filament present: unnamed, not empty.
    expect(heads[1]).toMatchObject({
      type: '',
      vendor: '',
      loaded: false,
      unnamed: true,
    })
    // Named, but the head reports no filament.
    expect(heads[2]).toMatchObject({
      type: 'PETG',
      loaded: false,
      unnamed: false,
    })
    expect(heads[3]).toMatchObject({
      colour: null,
      colours: ['#ABCDEF'],
      loaded: false,
    })
  })

  test('a missing task record leaves every head unreported, never loaded', () => {
    for (const head of describeU1Toolheads(undefined))
      expect(head).toMatchObject({
        reported: false,
        loaded: false,
        unnamed: false,
        type: '',
      })
    expect(describeU1Toolheads({ filament_type: ['PLA'] })[1]).toMatchObject({
      reported: false,
      loaded: false,
    })
  })

  test('feed_states keys the exact feeder channels and keeps unknown as null', () => {
    expect(u1FeedStates(FEED)).toEqual([
      { state: 'load_finish', detected: true, error: '' },
      { state: 'wait_insert', detected: false, error: null },
      { state: null, detected: null, error: null },
      { state: null, detected: null, error: null },
    ])
    expect(u1FeedStates('nope')).toHaveLength(4)
  })

  test('rfid_tags: hex UID, all-zero slot is empty, garbage stays null', () => {
    expect(u1RfidTags(DETECT)).toEqual([
      { type: 'PLA', vendor: 'Snapmaker', sku: 'SKU-1', uid: '01AB00FF' },
      null,
      { type: '', vendor: '', sku: '', uid: '04A1B2' },
      null,
    ])
    expect(u1RfidTags(undefined)).toEqual([null, null, null, null])
  })
})

describe('U1 projection', () => {
  test('feeder detection wins over the generic sensor names, fallback kept', () => {
    const mapped = mapSnapmakerU1Tools({
      ...FEED,
      'filament_switch_sensor e1_filament': { filament_detected: true },
      'filament_switch_sensor e3_filament': { filament_detected: true },
    })
    expect(mapped.tools.map((t) => t.filamentDetected)).toEqual([
      true,
      false,
      null,
      true,
    ])
    expect(Object.keys(mapped.tools[0]!).sort()).toEqual([
      'active',
      'celsius',
      'feed',
      'filamentDetected',
      'index',
      'object',
      'reported',
      'targetCelsius',
      'tool',
    ])
  })

  test('generic materials keep four physical slots and unknown fields', () => {
    const materials = snapmakerU1Materials({
      toolhead: { extruder: 'extruder2' },
      extruder2: { temperature: 210, target: 210 },
      print_task_config: TASK,
      filament_detect: DETECT,
    })
    expect(materials).toEqual([
      {
        slot: 'T0',
        materialType: 'PLA',
        colorHex: 'FF8800FF',
        active: false,
        rfid: { tag: '01AB00FF', sku: 'SKU-1' },
        rfidEvidence: {
          kind: 'observed',
          identities: [
            { field: 'CARD_UID', literal: [1, 171, 0, 255], physicalHead: 0 },
          ],
        },
      },
      { slot: 'T1', active: false },
      {
        slot: 'T2',
        active: true,
        rfid: { tag: '04A1B2' },
        rfidEvidence: {
          kind: 'observed',
          identities: [
            { field: 'CARD_UID', literal: '04A1B2', physicalHead: 2 },
          ],
        },
      },
      { slot: 'T3', active: false },
    ])
    expect(snapmakerU1Materials({})).toEqual([
      { slot: 'T0' },
      { slot: 'T1' },
      { slot: 'T2' },
      { slot: 'T3' },
    ])
  })

  test('over-long or control-character text is left out, not cut', () => {
    const [first] = snapmakerU1Materials({
      print_task_config: {
        filament_type: ['P'.repeat(65)],
        filament_color_rgba: ['000000'],
      },
      filament_detect: {
        info: [{ MAIN_TYPE: 'PLA', SKU: 'a\u0001b', CARD_UID: '01' }],
      },
    })
    expect(first).toEqual({
      slot: 'T0',
      colorHex: '000000FF',
      rfid: { tag: '01' },
      rfidEvidence: {
        kind: 'observed',
        identities: [{ field: 'CARD_UID', literal: '01', physicalHead: 0 }],
      },
    })
  })

  test('CARD_UID evidence keeps the original literal per physical head', () => {
    const bytes = Array.from({ length: 32 }, (_, i) => i + 1)
    const materials = snapmakerU1Materials({
      filament_detect: {
        info: [
          { CARD_UID: bytes },
          { CARD_UID: ' 04:aa:11 ' },
          { CARD_UID: [4, 170, 256] },
          { CARD_UID: Array.from({ length: 33 }, () => 1) },
          // Logical filament indices beyond the four heads are never read.
          { CARD_UID: [9, 9, 9, 9] },
        ],
      },
    })
    expect(materials.map((m) => m.rfidEvidence)).toEqual([
      {
        kind: 'observed',
        identities: [{ field: 'CARD_UID', literal: bytes, physicalHead: 0 }],
      },
      {
        kind: 'observed',
        identities: [
          { field: 'CARD_UID', literal: ' 04:aa:11 ', physicalHead: 1 },
        ],
      },
      { kind: 'unavailable', reason: 'malformed' },
      { kind: 'unavailable', reason: 'oversized' },
    ])
    // The display tag is unchanged: masked hex, or none past its bound.
    expect(materials.map((m) => m.rfid)).toEqual([
      {
        tag: bytes
          .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
          .join(''),
      },
      { tag: '04:aa:11' },
      { tag: '04AA00' },
      undefined,
    ])
    expect(PrinterState.shape.materials.safeParse(materials).success).toBe(true)
  })

  test('absent, zero or unusable CARD_UID gives no identity', () => {
    const heads = (info: unknown[]) =>
      snapmakerU1Materials({ filament_detect: { info } }).map(
        (m) => m.rfidEvidence,
      )
    expect(
      heads([{ CARD_UID: null }, { CARD_UID: [] }, { CARD_UID: 'NONE' }, {}]),
    ).toEqual([undefined, undefined, undefined, undefined])
    expect(
      heads([{ CARD_UID: '0000' }, { CARD_UID: 0 }, { CARD_UID: [0, 0] }]),
    ).toEqual([undefined, undefined, undefined, undefined])
    expect(
      heads([
        { CARD_UID: 1234 },
        { CARD_UID: { id: 1 } },
        { CARD_UID: 'a\u0001b' },
        { CARD_UID: 'f'.repeat(65) },
      ]),
    ).toEqual([
      { kind: 'unavailable', reason: 'malformed' },
      { kind: 'unavailable', reason: 'malformed' },
      { kind: 'unavailable', reason: 'malformed' },
      { kind: 'unavailable', reason: 'oversized' },
    ])
  })

  test('feeder inlet presence follows each physical head, booleans only', () => {
    const materials = snapmakerU1Materials({
      'filament_feed left': {
        extruder0: { filament_detected: true, channel_state: 'wait_insert' },
        extruder1: { filament_detected: false, channel_state: 'idle' },
      },
      'filament_feed right': {
        extruder2: { filament_detected: false },
        extruder3: { filament_detected: true },
      },
    })
    expect(materials).toEqual([
      { slot: 'T0', filamentInlet: true },
      { slot: 'T1', filamentInlet: false },
      { slot: 'T2', filamentInlet: false },
      { slot: 'T3', filamentInlet: true },
    ])
  })

  test('absent or malformed feeder channels emit no inlet observation', () => {
    const materials = snapmakerU1Materials({
      'filament_feed left': {
        extruder0: { filament_detected: 'yes' },
        extruder1: { filament_detected: null },
      },
      'filament_feed right': { extruder2: 'garbage' },
    })
    expect(materials).toEqual([
      { slot: 'T0' },
      { slot: 'T1' },
      { slot: 'T2' },
      { slot: 'T3' },
    ])
    expect(snapmakerU1Materials({ 'filament_feed left': 'garbage' })).toEqual([
      { slot: 'T0' },
      { slot: 'T1' },
      { slot: 'T2' },
      { slot: 'T3' },
    ])
  })

  test('a generic sensor alone proves no feeder inlet presence', () => {
    const status = {
      'filament_switch_sensor e0_filament': { filament_detected: true },
      'filament_switch_sensor e1_filament': { filament_detected: true },
      'filament_feed left': { extruder1: { filament_detected: false } },
    }
    // The tool projection keeps its generic fallback unchanged.
    expect(
      mapSnapmakerU1Tools(status).tools.map((t) => t.filamentDetected),
    ).toEqual([true, false, null, null])
    expect(snapmakerU1Materials(status)).toEqual([
      { slot: 'T0' },
      { slot: 'T1', filamentInlet: false },
      { slot: 'T2' },
      { slot: 'T3' },
    ])
  })

  test('the U1 subscription requests the exact reference objects', () => {
    expect(SNAPMAKER_U1_STATUS_OBJECTS).toMatchObject({
      extruder3: [
        'temperature',
        'target',
        'state',
        'nozzle_volume_type',
        'pressure_advance',
      ],
      toolhead: ['extruder'],
      print_task_config: expect.arrayContaining([
        'filament_type',
        'filament_color_rgba',
        'filament_exist',
      ]),
      filament_detect: ['info', 'state'],
      'filament_feed left': [
        'extruder0',
        'extruder1',
        'extruder2',
        'extruder3',
      ],
      'filament_feed right': [
        'extruder0',
        'extruder1',
        'extruder2',
        'extruder3',
      ],
    })
  })
})

// In-process transport stand-in: no socket, simulator or printer.
const transport = vi.hoisted(() => ({
  onStatus: undefined as undefined | ((params: unknown) => void),
  snapshot: undefined as unknown,
  subscribed: undefined as unknown,
}))
vi.mock(
  '../../packages/connector/src/moonraker/client.ts',
  async (importOriginal) => {
    const real =
      await importOriginal<
        typeof import('../../packages/connector/src/moonraker/client.ts')
      >()
    return {
      ...real,
      readMoonrakerReady: async () => {},
      readMoonrakerObjects: async () => [
        'extruder',
        'extruder1',
        'extruder2',
        'extruder3',
        'toolhead',
      ],
      openMoonrakerClient: (input: {
        signal: AbortSignal
        extraObjects?: unknown
        onStatus: (p: unknown) => void
      }) => {
        transport.onStatus = input.onStatus
        transport.subscribed = input.extraObjects
        let close = () => {}
        const closed = new Promise<'closed'>((resolve) => {
          close = () => resolve('closed')
          input.signal.addEventListener('abort', close)
        })
        return { snapshot: Promise.resolve(transport.snapshot), closed, close }
      },
    }
  },
)

describe('U1 subscription emits the ported observations', () => {
  test('snapshot and delta frames reach the generic materials', async () => {
    const { createMoonrakerSubscription } =
      await import('../../packages/connector/src/moonraker/subscription.ts')
    transport.snapshot = {
      eventtime: 10,
      status: {
        webhooks: { state: 'ready' },
        print_stats: { state: 'standby', filename: '' },
        virtual_sdcard: { progress: 0 },
        toolhead: { extruder: 'extruder' },
        extruder: { temperature: 25, target: 0 },
        print_task_config: TASK,
        filament_detect: DETECT,
      },
    }
    const events: any[] = []
    const controller = new AbortController()
    const subscription = createMoonrakerSubscription({
      assignment: {
        printerKey: 'u1',
        origin: 'http://u1.invalid',
        model: 'Snapmaker U1',
      },
      allowedOrigins: ['http://u1.invalid'],
      limits: {
        maxMessageBytes: 8192,
        connectTimeoutMs: 1000,
        requestTimeoutMs: 1000,
        staleAfterMs: 10_000,
        reconnectMinMs: 10_000,
        reconnectMaxMs: 10_000,
      },
      signal: controller.signal,
      onEvent(event) {
        events.push(event)
      },
    })
    try {
      await vi.waitFor(() =>
        expect(events.some((e) => e.kind === 'snapshot')).toBe(true),
      )
      expect(transport.subscribed).toMatchObject({
        print_task_config: expect.any(Array),
        filament_detect: ['info', 'state'],
      })
      const first = events.find((e) => e.kind === 'snapshot')
      expect(first.printer.materials).toEqual([
        {
          slot: 'T0',
          materialType: 'PLA',
          colorHex: 'FF8800FF',
          active: true,
          rfid: { tag: '01AB00FF', sku: 'SKU-1' },
          rfidEvidence: {
            kind: 'observed',
            identities: [
              { field: 'CARD_UID', literal: [1, 171, 0, 255], physicalHead: 0 },
            ],
          },
        },
        { slot: 'T1', active: false },
        {
          slot: 'T2',
          active: false,
          rfid: { tag: '04A1B2' },
          rfidEvidence: {
            kind: 'observed',
            identities: [
              { field: 'CARD_UID', literal: '04A1B2', physicalHead: 2 },
            ],
          },
        },
        { slot: 'T3', active: false },
      ])
      expect(first.printer.observedAt).toEqual(expect.any(Number))
      // A delta swaps T1's filament and moves the active tool. A selected
      // field (here the new tool's target) must change for a frame to be
      // published at all; tool-only deltas wait for the next one.
      transport.onStatus!([
        {
          toolhead: { extruder: 'extruder1' },
          extruder1: { target: 220 },
          print_task_config: {
            filament_type: ['PLA', 'ABS', 'PETG', ''],
            filament_color_rgba: ['ff8800ff', '000000FF', '00AA11', 'zz'],
            filament_exist: [true, true, false, null],
          },
        },
        11,
      ])
      await vi.waitFor(() =>
        expect(events.filter((e) => e.kind === 'snapshot')).toHaveLength(2),
      )
      const second = events.filter((e) => e.kind === 'snapshot')[1]
      expect(second.printer.materials[1]).toEqual({
        slot: 'T1',
        materialType: 'ABS',
        colorHex: '000000FF',
        active: true,
      })
      expect(second.printer.materials[0].active).toBe(false)
    } finally {
      controller.abort()
      await subscription.done
    }
  })
})
