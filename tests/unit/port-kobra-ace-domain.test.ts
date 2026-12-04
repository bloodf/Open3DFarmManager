// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests of the ACE domain logic ported from
// bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
// (src/kobracontrol/ace.py, src/kobracontrol/kobra.py). The expected payloads
// follow that source's own tests (tests/test_ace.py `SetSlotPayload`,
// `SetDryPayload`, `MulticolorReport`). Every report below is a made-up
// synthetic fixture shaped after the source; none is a hardware capture, and
// nothing here proves behaviour on a real printer.
import { describe, expect, it } from 'vitest'
import { createKobraXAce } from '../../packages/connector/src/kobra-x/ace'
import type { KobraXControlContext } from '../../packages/connector/src/kobra-x/context'
import type {
  KobraXAceBoxFact,
  KobraXFacts,
  KobraXFactsTracker,
} from '../../packages/connector/src/kobra-x/facts'
import type { KobraXPrinterState } from '../../packages/connector/src/kobra-x/gate'
import {
  aceDrying,
  aceNumber,
  feedFilamentPayload,
  setAutoFeedPayload,
  setDryPayload,
  setInfoPayload,
} from '../../packages/connector/src/kobra-x/orca-ace'
import {
  createKobraXRequests,
  parseKobraXReport,
} from '../../packages/connector/src/kobra-x/requests'

const slots = [0, 1, 2, 3].map((index) => ({ index, materialType: 'PLA' }))
const ace0: KobraXAceBoxFact = {
  id: 0,
  autoFeed: false,
  loadedSlot: -1,
  dryingActive: false,
  slots,
}
const head: KobraXAceBoxFact = {
  id: -1,
  autoFeed: undefined,
  loadedSlot: -1,
  dryingActive: false,
  slots: slots.slice(0, 3),
}

function fixture(
  boxes: KobraXAceBoxFact[] = [ace0],
  state: KobraXPrinterState = 'idle',
) {
  const facts: KobraXFacts = {
    infoState: 'free',
    jobActive: false,
    jobPhase: undefined,
    taskId: undefined,
    filename: undefined,
    features: {},
    boxes,
    skippedObjects: [],
  }
  const published: { topic: string; body: Record<string, unknown> }[] = []
  const requests = createKobraXRequests({
    topic: (type) => `t/${type}`,
    publish: (topic, payload) =>
      published.push({ topic, body: JSON.parse(payload) }),
    resultTimeoutMs: 20,
  })
  let claimed = false
  const context: KobraXControlContext = {
    requests,
    facts: { get: () => facts } as unknown as KobraXFactsTracker,
    state: () => state,
    address: '192.0.2.1',
    httpPort: 0,
    token: '',
    claim() {
      if (claimed) return undefined
      claimed = true
      return () => {
        claimed = false
      }
    },
  }
  const last = () => published.at(-1)!.body
  const ack = () => requests.handleAck({ msgid: last().msgid, code: 0 })
  const report = (message: Record<string, unknown>) =>
    requests.handleReport(
      parseKobraXReport('multiColorBox', {
        type: 'multiColorBox',
        msgid: last().msgid,
        ...message,
      })!,
    )
  return { ace: createKobraXAce(context), published, last, ack, report }
}

const call = { beforeSend: () => true }

describe('ported ACE payload builders (kobracontrol ace.py / kobra.py)', () => {
  it('builds setInfo as the source does', () => {
    expect(setInfoPayload(0, 2, 'petg', [1, 2, 3])).toEqual({
      multi_color_box: [
        { id: 0, slots: [{ index: 2, type: 'PETG', color: [1, 2, 3] }] },
      ],
    })
    for (const c of [
      [1, 2],
      [1, 2, 3, 4],
      [0, 0, 256],
      [0, 0, '1'],
      'abc',
      [true, 0, 0],
    ])
      expect(setInfoPayload(0, 0, 'PLA', c as number[])).toBeUndefined()
  })

  it('builds setDry start and stop as the source does', () => {
    expect(setDryPayload([0], 45, 240)).toEqual({
      multi_color_box: [
        {
          id: 0,
          drying_status: {
            status: 1,
            target_temp: 45,
            duration: 240,
            remain_time: 240,
          },
        },
      ],
    })
    expect(setDryPayload([0, 1])).toEqual({
      multi_color_box: [
        { id: 0, drying_status: { status: 0 } },
        { id: 1, drying_status: { status: 0 } },
      ],
    })
    for (const [t, d] of [
      [29, 240],
      [81, 240],
      [45, 9],
      [45, 1441],
      ['45', 240],
      [45, true],
    ])
      expect(setDryPayload([0], t as number, d as number)).toBeUndefined()
    for (const ids of [[], [4], [-1], ['0']])
      expect(setDryPayload(ids as number[], 45, 240)).toBeUndefined()
  })

  it('builds feedFilament and setAutoFeed as kobra.py does', () => {
    expect(feedFilamentPayload(0, 2, 1)).toEqual({
      multi_color_box: [{ id: 0, feed_status: { slot_index: 2, type: 1 } }],
    })
    expect(feedFilamentPayload(-1, 1, 2)).toEqual({
      multi_color_box: [{ id: -1, feed_status: { slot_index: 1, type: 2 } }],
    })
    expect(feedFilamentPayload(0, -1, 1)).toBeUndefined()
    expect(feedFilamentPayload(0, 1.5, 1)).toBeUndefined()
    expect(setAutoFeedPayload(1, true)).toEqual({
      multi_color_box: [{ id: 1, auto_feed: 1 }],
    })
    expect(setAutoFeedPayload(-1, false)).toBeUndefined()
  })

  it('reads numbers and drying like ace.py _num and _to_drying', () => {
    expect(aceNumber('45', 0)).toBe(45)
    expect(aceNumber(' 7 ', 0)).toBe(7)
    expect(aceNumber('0x10', 0)).toBe(0)
    expect(aceNumber('', 3)).toBe(3)
    expect(aceNumber('Infinity', 0)).toBe(0)
    expect(aceNumber(null, -1)).toBe(-1)
    expect(
      aceDrying({ drying_settings: { status: '1', target_temp: 50 } }),
    ).toEqual({ status: 1, targetTemp: 50 })
    expect(aceDrying({ drying_status: {} })).toEqual({
      status: 0,
      targetTemp: 0,
    })
    expect(aceDrying({ drying_status: [1] })).toBeUndefined()
    expect(aceDrying({})).toBeUndefined()
  })
})

describe('createKobraXAce wire, refusal, identity and ack semantics', () => {
  it('feeds with the exact source payload and confirms on its box report', async () => {
    const f = fixture([head, ace0])
    const outcome = f.ace.feed(2, call, 0)
    expect(f.published).toHaveLength(1)
    expect(f.published[0]!.topic).toBe('t/multiColorBox')
    expect(f.last()).toMatchObject({
      type: 'multiColorBox',
      action: 'feedFilament',
      data: {
        multi_color_box: [{ id: 0, feed_status: { slot_index: 2, type: 1 } }],
      },
    })
    f.ack()
    // The head's report is another box: it says nothing about box 0.
    f.report({
      action: 'feedFilament',
      state: 'done',
      code: 200,
      data: { multi_color_box: [{ id: -1, loaded_slot: 2 }] },
    })
    f.report({
      action: 'feedFilament',
      state: 'done',
      code: 200,
      data: { multi_color_box: [{ id: -1 }, { id: '0', loaded_slot: '2' }] },
    })
    const done = await outcome
    expect(done.kind).toBe('confirmed')
    expect(done.kind === 'confirmed' && done.correlated).toBe(true)
  })

  it('retracts the loaded slot with feed type 2', async () => {
    const f = fixture([{ ...ace0, loadedSlot: 1 }])
    const outcome = f.ace.retract(call)
    expect(f.last()).toMatchObject({
      action: 'feedFilament',
      data: {
        multi_color_box: [{ id: 0, feed_status: { slot_index: 1, type: 2 } }],
      },
    })
    f.ack()
    f.report({
      action: 'feedFilament',
      state: 'done',
      data: { multi_color_box: [{ id: 0, loaded_slot: -1 }] },
    })
    expect((await outcome).kind).toBe('confirmed')
  })

  it('refuses a retract with nothing loaded without publishing', async () => {
    const f = fixture()
    expect(await f.ace.retract(call)).toEqual({
      kind: 'refused',
      stage: 'local',
      reason: 'nothing-loaded',
    })
    expect(f.published).toHaveLength(0)
  })

  it('refuses a failed multiColorBox report (data is a list) and never retries', async () => {
    const f = fixture()
    const outcome = f.ace.feed(0, call)
    f.ack()
    f.report({
      action: 'feedFilament',
      state: 'failed',
      data: ['multi_color_box', [{ filaments: { id: 2 }, id: 0 }]],
    })
    expect(await outcome).toMatchObject({
      kind: 'refused',
      stage: 'printer',
    })
    expect(f.published).toHaveLength(1)
  })

  it('leaves an acknowledged command without a result as received, once', async () => {
    const f = fixture()
    const outcome = f.ace.setAutoFeed(true, call)
    f.ack()
    expect(await outcome).toEqual({ kind: 'received' })
    expect(f.published).toHaveLength(1)
    const silent = fixture()
    expect(await silent.ace.setAutoFeed(true, call)).toEqual({
      kind: 'unanswered',
    })
    expect(silent.published).toHaveLength(1)
  })

  it('sets auto feed per ACE box with the source payload', async () => {
    const f = fixture([head, ace0])
    const outcome = f.ace.setAutoFeed(true, call)
    expect(f.last()).toMatchObject({
      action: 'setAutoFeed',
      data: { multi_color_box: [{ id: 0, auto_feed: 1 }] },
    })
    f.ack()
    f.report({
      action: 'setAutoFeed',
      state: 'done',
      data: { multi_color_box: [{ id: 0, auto_feed: 1 }] },
    })
    expect((await outcome).kind).toBe('confirmed')
  })

  it('starts drying with setDry in minutes and confirms on drying_settings', async () => {
    const f = fixture([head, ace0])
    const outcome = f.ace.startDrying({ targetCelsius: 45, minutes: 240 }, call)
    expect(f.last()).toMatchObject({
      action: 'setDry',
      data: setDryPayload([0], 45, 240),
    })
    f.ack()
    f.report({
      action: 'setDry',
      state: 'done',
      data: {
        multi_color_box: [
          { id: 0, drying_settings: { status: 1, target_temp: '45' } },
        ],
      },
    })
    expect((await outcome).kind).toBe('confirmed')
  })

  it('stops drying with setDry status 0', async () => {
    const f = fixture([{ ...ace0, dryingActive: true }])
    const outcome = f.ace.stopDrying(call)
    expect(f.last()).toMatchObject({
      action: 'setDry',
      data: { multi_color_box: [{ id: 0, drying_status: { status: 0 } }] },
    })
    f.ack()
    f.report({
      action: 'setDry',
      state: 'done',
      data: { multi_color_box: [{ id: 0, drying_status: { status: 0 } }] },
    })
    expect((await outcome).kind).toBe('confirmed')
  })

  it('keeps the stricter Connector drying bounds over the source ones', async () => {
    const f = fixture()
    for (const input of [
      { targetCelsius: 30, minutes: 240 }, // source allows 30 °C
      { targetCelsius: 80, minutes: 240 }, // source allows 80 °C
      { targetCelsius: 45, minutes: 5 }, // source minimum is 10 minutes
      { targetCelsius: 45, minutes: 1441 },
      { targetCelsius: 45.5, minutes: 240 },
    ])
      expect(await f.ace.startDrying(input, call)).toEqual({
        kind: 'refused',
        stage: 'local',
        reason: 'invalid-value',
      })
    expect(f.published).toHaveLength(0)
  })

  it('refuses ACE-only commands for the print head or an unknown box', async () => {
    const f = fixture([head])
    expect(await f.ace.setAutoFeed(true, call)).toMatchObject({
      reason: 'unknown-box',
    })
    expect(
      await f.ace.startDrying({ targetCelsius: 45, minutes: 60 }, call, -1),
    ).toMatchObject({ reason: 'unknown-box' })
    expect(await f.ace.stopDrying(call, 2)).toMatchObject({
      reason: 'unknown-box',
    })
    expect(f.published).toHaveLength(0)
  })

  it('refuses a slot edit locally: setInfo needs the web topic', async () => {
    const f = fixture()
    expect(
      await f.ace.editSlot(1, { type: 'petg', color: [1, 2, 3] }, call),
    ).toEqual({ kind: 'refused', stage: 'local', reason: 'needs-web-topic' })
    expect(
      await f.ace.editSlot(
        1,
        { type: 'PLA', color: [1, 2, 3], weightGrams: 1000 },
        call,
      ),
    ).toMatchObject({ reason: 'unsupported-field' })
    expect(await f.ace.editSlot(1, { type: 'PLA' }, call)).toMatchObject({
      reason: 'invalid-value',
    })
    expect(
      await f.ace.editSlot(1, { type: 'PLA', color: [0, 0, 256] }, call),
    ).toMatchObject({ reason: 'invalid-value' })
    expect(
      await f.ace.editSlot(9, { type: 'PLA', color: [0, 0, 0] }, call),
    ).toMatchObject({ reason: 'unknown-slot' })
    expect(f.published).toHaveLength(0)
  })

  it('keeps the gate and the guard in front of the single send', async () => {
    const busy = fixture([ace0], 'printing')
    expect(await busy.ace.feed(0, call)).toMatchObject({ reason: 'job-active' })
    const denied = fixture()
    expect(await denied.ace.feed(0, { beforeSend: () => false })).toMatchObject(
      { reason: 'not-authorized' },
    )
    expect(busy.published).toHaveLength(0)
    expect(denied.published).toHaveLength(0)
  })
})
