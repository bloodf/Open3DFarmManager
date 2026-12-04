// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
// Synthetic public-boundary fixtures; upstream license and provenance:
// third_party/orca-ports/kobra-job-readiness/{LICENSE,NOTICE.md}.
import { describe, expect, it } from 'vitest'
import {
  createKobraXFiles,
  type KobraXStartOptions,
} from '../../../packages/connector/src/kobra-x/files.ts'
import { createKobraXFacts } from '../../../packages/connector/src/kobra-x/facts.ts'
import { createKobraXRequests } from '../../../packages/connector/src/kobra-x/requests.ts'
import type { KobraXPrinterState } from '../../../packages/connector/src/kobra-x/gate.ts'

function fixture() {
  const sent: {
    type: string
    action: string
    msgid: string
    data: Record<string, unknown>
  }[] = []
  const facts = createKobraXFacts()
  let state: KobraXPrinterState = 'idle'
  let authorized = true
  let afterList = () => {}
  let records: unknown = [{ filename: 'part.gcode', size: 10 }]
  let startCode = 200
  let answer = true
  const report = (type: string, data: Record<string, unknown>) =>
    facts.report({
      type,
      action: 'query',
      msgid: '',
      state: undefined,
      code: 200,
      data,
    })
  report('info', { state: 'free' })
  const requests = createKobraXRequests({
    topic: (type) => `synthetic/${type}`,
    resultTimeoutMs: 10,
    publish(_topic, payload) {
      const message = JSON.parse(payload) as (typeof sent)[number]
      sent.push(message)
      queueMicrotask(() => {
        if (message.action === 'listLocal') {
          afterList()
          requests.handleReport({
            type: 'file',
            action: 'listLocal',
            msgid: message.msgid,
            state: 'done',
            code: 200,
            data: { records },
          })
        } else if (answer) {
          requests.handleAck({ msgid: message.msgid, code: startCode })
          if (startCode === 200)
            requests.handleReport({
              type: 'print',
              action: 'start',
              msgid: message.msgid,
              state: 'printing',
              code: 200,
              data: { filename: 'part.gcode', taskid: 'synthetic-task' },
            })
        }
      })
    },
  })
  const files = createKobraXFiles({
    requests,
    facts,
    state: () => state,
    address: '127.0.0.1',
    httpPort: 1,
    token: 'synthetic',
    claim: () => () => {},
  })
  return {
    sent,
    report,
    start: (options: Partial<KobraXStartOptions> = {}) =>
      files.start(
        { filename: 'part.gcode', watchMs: 0, ...options },
        { beforeSend: () => authorized },
      ),
    afterList: (fn: () => void) => {
      afterList = fn
    },
    setState: (value: KobraXPrinterState) => {
      state = value
    },
    revoke: () => {
      authorized = false
    },
    listing: (value: unknown) => {
      records = value
    },
    refuse: () => {
      startCode = 403
    },
    unanswered: () => {
      answer = false
    },
  }
}

describe('Kobra file-start reference readiness', () => {
  it('keeps a normal start and unknown feature defaults with one send', async () => {
    const f = fixture()
    expect(await f.start()).toMatchObject({
      kind: 'confirmed',
      data: { filename: 'part.gcode' },
    })
    expect(f.sent.map(({ action }) => action)).toEqual(['listLocal', 'start'])
    expect(f.sent[1]?.data).toEqual({
      taskid: '-1',
      filepath: '/',
      filename: 'part.gcode',
      task_settings: { auto_leveling: 1 },
    })
  })
  it('disables explicitly unsupported auto leveling from current facts', async () => {
    const f = fixture()
    f.report('info', { features: { auto_leveling_support: false } })
    expect(await f.start()).toMatchObject({ kind: 'confirmed' })
    expect(f.sent[1]?.data.task_settings).toEqual({ auto_leveling: 0 })
  })
})

describe('Kobra file-start refusal and freshness', () => {
  it('uses feature observations made while listing, preserving optional omission', async () => {
    const f = fixture()
    f.afterList(() =>
      f.report('info', {
        features: {
          auto_leveling_support: false,
          vibration_compensation_support: false,
          flow_calibration_support: false,
          camera_timelapse_support: false,
        },
      }),
    )
    expect(
      await f.start({
        settings: {
          vibrationCompensation: true,
          flowCalibration: true,
          timelapse: true,
        },
      }),
    ).toMatchObject({ kind: 'confirmed' })
    expect(f.sent[1]?.data.task_settings).toEqual({ auto_leveling: 0 })
  })
  it.each(['../part.gcode', '', 'part.txt'])(
    'refuses malformed filename %j without reading or sending',
    async (filename) => {
      const f = fixture()
      expect(await f.start({ filename })).toEqual({
        kind: 'refused',
        stage: 'local',
        reason: 'invalid-filename',
      })
      expect(f.sent).toEqual([])
    },
  )
  it.each([
    { listing: [] },
    { listing: null },
    { listing: [{ filename: 'other.gcode' }] },
  ])('keeps explicit missing file refusal for %j', async ({ listing }) => {
    const f = fixture()
    f.listing(listing)
    expect(await f.start()).toEqual({
      kind: 'refused',
      stage: 'local',
      reason: 'file-not-on-printer',
    })
    expect(f.sent.map(({ action }) => action)).toEqual(['listLocal'])
  })
  it('refuses duplicate filament mapping before any send', async () => {
    const f = fixture()
    expect(
      await f.start({
        slotMapping: [
          { filament: 0, slot: 0 },
          { filament: 0, slot: 1 },
        ],
      }),
    ).toEqual({
      kind: 'refused',
      stage: 'local',
      reason: 'invalid-slot-mapping',
    })
    expect(f.sent).toEqual([])
  })
  it('keeps an explicit unknown slot refusal', async () => {
    const f = fixture()
    expect(await f.start({ slotMapping: [{ filament: 0, slot: 0 }] })).toEqual({
      kind: 'refused',
      stage: 'local',
      reason: 'unknown-slot',
    })
    expect(f.sent).toEqual([])
  })
  it('refuses a selected holder replaced while listing instead of remapping it', async () => {
    const f = fixture()
    f.report('multiColorBox', {
      multi_color_box: [
        { id: -1, slots: [{ index: 0, type: 'PLA', consumables_percent: 50 }] },
      ],
    })
    f.afterList(() =>
      f.report('multiColorBox', {
        multi_color_box: [
          {
            id: 0,
            slots: [{ index: 0, type: 'PLA', consumables_percent: 50 }],
          },
        ],
      }),
    )
    expect(
      await f.start({
        requireReportedHolder: true,
        slotMapping: [{ filament: 0, slot: 0 }],
      }),
    ).toEqual({ kind: 'refused', stage: 'local', reason: 'unknown-slot' })
    expect(f.sent.map(({ action }) => action)).toEqual(['listLocal'])
  })
  it('keeps authorization revocation at dispatch', async () => {
    const f = fixture()
    f.afterList(f.revoke)
    expect(await f.start()).toEqual({
      kind: 'refused',
      stage: 'local',
      reason: 'not-authorized',
    })
    expect(f.sent.map(({ action }) => action)).toEqual(['listLocal'])
  })
  it('does not start after the printer becomes offline while listing', async () => {
    const f = fixture()
    f.afterList(() => f.setState('offline'))
    expect(await f.start()).toEqual({
      kind: 'refused',
      stage: 'local',
      reason: 'printer-offline',
    })
    expect(f.sent.map(({ action }) => action)).toEqual(['listLocal'])
  })
  it('returns a printer refusal after exactly one start attempt', async () => {
    const f = fixture()
    f.refuse()
    expect(await f.start()).toEqual({
      kind: 'refused',
      stage: 'printer',
      reason: 'ack-refused',
      code: 403,
    })
    expect(f.sent.map(({ action }) => action)).toEqual(['listLocal', 'start'])
  })
  it('returns an uncertain outcome without resending', async () => {
    const f = fixture()
    f.unanswered()
    expect(await f.start()).toEqual({ kind: 'unanswered' })
    expect(f.sent.map(({ action }) => action)).toEqual(['listLocal', 'start'])
  })
})

// The same native mapping must still exist after the asynchronous file-list.
it.each([
  { slots: [] },
  { slots: [{ index: 0, type: 'PLA', consumables_percent: 0 }] },
])(
  'refuses vanished or depleted mapping without changing it: %j',
  async ({ slots }) => {
    const f = fixture()
    f.report('multiColorBox', {
      multi_color_box: [
        { id: -1, slots: [{ index: 0, type: 'PLA', consumables_percent: 50 }] },
      ],
    })
    f.afterList(() =>
      f.report('multiColorBox', { multi_color_box: [{ id: -1, slots }] }),
    )
    expect(await f.start({ slotMapping: [{ filament: 0, slot: 0 }] })).toEqual({
      kind: 'refused',
      stage: 'local',
      reason: 'unknown-slot',
    })
    expect(f.sent.map(({ action }) => action)).toEqual(['listLocal'])
  },
)

it('uses newly supported features without changing the explicit native mapping', async () => {
  const f = fixture()
  f.report('info', {
    features: {
      auto_leveling_support: false,
      vibration_compensation_support: false,
    },
  })
  f.report('multiColorBox', {
    multi_color_box: [
      { id: -1, slots: [{ index: 0, consumables_percent: 50 }] },
    ],
  })
  f.afterList(() =>
    f.report('info', {
      features: {
        auto_leveling_support: true,
        vibration_compensation_support: true,
      },
    }),
  )
  expect(
    await f.start({
      slotMapping: [{ filament: 0, slot: 0 }],
      settings: {
        vibrationCompensation: true,
        flowCalibration: false,
        timelapse: true,
      },
    }),
  ).toMatchObject({ kind: 'confirmed' })
  expect(f.sent[1]?.data).toEqual({
    taskid: '-1',
    filepath: '/',
    filename: 'part.gcode',
    ams_settings: { ams_box_mapping: [{ paint_index: 0, ams_index: 0 }] },
    task_settings: {
      auto_leveling: 1,
      vibration_compensation: 1,
      flow_calibration: 0,
      timelapse: { status: 1, count: 0, type: 64 },
    },
  })
  expect(f.sent.map(({ action }) => action)).toEqual(['listLocal', 'start'])
})

it('preserves explicit auto-leveling opt-out when support is unknown', async () => {
  const f = fixture()
  expect(await f.start({ settings: { autoLeveling: false } })).toMatchObject({
    kind: 'confirmed',
  })
  expect(f.sent[1]?.data.task_settings).toEqual({ auto_leveling: 0 })
  expect(f.sent.map(({ action }) => action)).toEqual(['listLocal', 'start'])
})
