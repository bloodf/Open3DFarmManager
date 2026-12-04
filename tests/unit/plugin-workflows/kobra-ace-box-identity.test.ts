import { expect, it } from 'vitest'
import { createKobraXControl } from '../../../packages/connector/src/kobra-x/control.ts'
import { createKobraXFacts } from '../../../packages/connector/src/kobra-x/facts.ts'
import {
  createKobraXRequests,
  parseKobraXReport,
} from '../../../packages/connector/src/kobra-x/requests.ts'

it('targets the requested box and refuses ambiguous or malformed identity', async () => {
  const sent: { type: string; action: string; msgid: string; data: unknown }[] =
    []
  const requests = createKobraXRequests({
    topic: (type) => type,
    publish: (_topic, payload) => {
      sent.push(JSON.parse(payload))
    },
    resultTimeoutMs: 10,
  })
  const facts = createKobraXFacts()
  const report = (type: string, data: unknown) => {
    const parsed = parseKobraXReport(type, { action: 'report', data })
    if (!parsed) throw new Error('invalid report')
    facts.report(parsed)
    requests.handleReport(parsed)
  }
  report('info', { state: 'free' })
  report('multiColorBox', {
    multi_color_box: [
      { id: 0, slots: [{ index: 0 }], drying_status: { status: 1 } },
      { id: 1, slots: [{ index: 0 }], drying_status: { status: 0 } },
    ],
  })
  const control = createKobraXControl({
    requests,
    facts,
    state: () => 'idle',
    address: 'synthetic',
    httpPort: 1,
    token: 'synthetic',
    resultTimeoutMs: 10,
  })
  const call = { beforeSend: () => true }
  expect(
    await control.ace.startDrying({ targetCelsius: 45, minutes: 30 }, call),
  ).toMatchObject({ kind: 'refused' })
  const pending = control.ace.startDrying(
    { targetCelsius: 45, minutes: 30 },
    call,
    1,
  )
  expect(sent[0]).toMatchObject({
    action: 'startDrying',
    data: { id: 1, target_temp: 45, duration: 30 },
  })
  const command = sent[0]!
  const reply = parseKobraXReport('multiColorBox', {
    ...command,
    code: 200,
    data: {
      multi_color_box: [
        { id: 0, drying_status: { status: 1, target_temp: 45 } },
        { id: 1, drying_status: { status: 1, target_temp: 45 } },
      ],
    },
  })!
  requests.handleReport(reply)
  expect(await pending).toMatchObject({ kind: 'confirmed' })
  report('multiColorBox', {
    multi_color_box: [
      { id: 0, slots: [{ index: 0 }], drying_status: { status: 0 } },
      { id: 1, slots: [{ index: 0 }], drying_status: { status: 1 } },
    ],
  })
  const stopping = control.ace.stopDrying(call, 1)
  expect(sent[1]).toMatchObject({ action: 'stopDrying', data: { id: 1 } })
  const stopReply = parseKobraXReport('multiColorBox', {
    ...sent[1],
    code: 200,
    data: {
      multi_color_box: [
        { id: 0, drying_status: { status: 0 } },
        { id: 1, drying_status: { status: 1 } },
      ],
    },
  })!
  requests.handleReport(stopReply)
  expect(await stopping).toEqual({ kind: 'unanswered' })
  const auto = control.ace.setAutoFeed(true, call, 1)
  expect(sent[2]).toMatchObject({
    action: 'setAutoFeed',
    data: { id: 1, auto_feed: 1 },
  })
  const autoReply = parseKobraXReport('multiColorBox', {
    ...sent[2],
    code: 200,
    data: { multi_color_box: [{ id: 1, auto_feed: 1 }] },
  })!
  requests.handleReport(autoReply)
  expect(await auto).toMatchObject({ kind: 'confirmed' })
  const edit = control.ace.editSlot(0, { type: 'PETG' }, call, 1)
  expect(sent[3]).toMatchObject({
    action: 'editSlot',
    data: { id: 1, index: 0, type: 'PETG' },
  })
  const editReply = parseKobraXReport('multiColorBox', {
    ...sent[3],
    code: 200,
    data: { multi_color_box: [{ id: 1, slots: [{ index: 0, type: 'PETG' }] }] },
  })!
  requests.handleReport(editReply)
  expect(await edit).toMatchObject({ kind: 'confirmed' })
  facts.reset()
  expect(facts.get().boxes).toEqual([])
  expect(await control.ace.stopDrying(call, 1)).toMatchObject({
    kind: 'refused',
    reason: 'unknown-box',
  })
  report('multiColorBox', {
    multi_color_box: [
      { id: 1, slots: [] },
      { id: 1, slots: [] },
      { slots: [] },
    ],
  })
  expect(facts.get().boxes).toEqual([])
  report('multiColorBox', { multi_color_box: [{ id: 1, slots: [] }] })
  report('multiColorBox', { multi_color_box: 'invalid' })
  expect(facts.get().boxes).toEqual([])
  report('multiColorBox', { multi_color_box: [null] })
  expect(facts.get().boxes).toEqual([])
})

it('rejects malformed slot snapshots and ambiguous confirmation evidence', async () => {
  const sent: { type: string; action: string; msgid: string; data: unknown }[] =
    []
  const requests = createKobraXRequests({
    topic: (type) => type,
    publish: (_topic, payload) => sent.push(JSON.parse(payload)),
    resultTimeoutMs: 10,
  })
  const facts = createKobraXFacts()
  const report = (boxes: unknown) => {
    const parsed = parseKobraXReport('multiColorBox', {
      action: 'report',
      data: { multi_color_box: boxes },
    })!
    facts.report(parsed)
  }
  const control = createKobraXControl({
    requests,
    facts,
    state: () => 'idle',
    address: 'synthetic',
    httpPort: 1,
    token: 'synthetic',
    resultTimeoutMs: 10,
  })
  const call = { beforeSend: () => true }
  facts.report(
    parseKobraXReport('info', { action: 'report', data: { state: 'free' } })!,
  )
  for (const slots of [
    [{}],
    [{ index: 0 }, { index: 0 }],
    [{ index: 4 }],
    [null],
  ]) {
    report([{ id: 1, slots }])
    expect(facts.get().boxes).toEqual([])
    expect(
      await control.ace.editSlot(0, { type: 'PETG' }, call, 1),
    ).toMatchObject({ kind: 'refused' })
  }
  report([{ slots: [{ index: 0 }] }])
  expect(facts.get().boxes[0]?.id).toBe(0)
  for (const boxes of [
    [
      {
        id: 0,
        slots: [
          { index: 0, type: 'PETG' },
          { index: 0, type: 'PETG' },
        ],
      },
    ],
    [{ id: 0, slots: [{ index: 0, type: 'PETG' }] }, {}],
    [{ id: 0, slots: [{ index: 0, type: 'PETG' }] }, { id: 0 }],
  ]) {
    const freshControl = createKobraXControl({
      requests,
      facts,
      state: () => 'idle',
      address: 'synthetic',
      httpPort: 1,
      token: 'synthetic',
      resultTimeoutMs: 10,
    })
    const pending = freshControl.ace.editSlot(0, { type: 'PETG' }, call)
    const command = sent.at(-1)!
    requests.handleReport(
      parseKobraXReport('multiColorBox', {
        ...command,
        code: 200,
        data: { multi_color_box: boxes },
      })!,
    )
    expect(await pending).toEqual({ kind: 'unanswered' })
  }
  const pending = control.ace.editSlot(0, { type: 'PETG' }, call)
  requests.handleReport(
    parseKobraXReport('multiColorBox', {
      ...sent.at(-1),
      code: 200,
      data: { multi_color_box: [{ slots: [{ index: 0, type: 'PETG' }] }] },
    })!,
  )
  expect(await pending).toMatchObject({ kind: 'confirmed' })
})
