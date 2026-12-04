// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Request-correlation boundaries of the Kobra X request layer (#576, #668).
 *
 * The transport is an in-process double: nothing here opens a socket, starts a
 * simulator or reaches a printer. The rules under test are the ones that keep
 * a command's outcome honest:
 *
 * - a transport receipt is never a confirmed success;
 * - only the request's own report may settle it;
 * - a printer refusal is a refusal, carrying the printer's own code;
 * - a malformed report settles nothing;
 * - a timeout never retries.
 *
 * The printer-assigned identity mode is exercised elsewhere
 * (tests/node/kobra-x-report-correlation.test.ts and
 * tests/node/kobra-x-command-evidence.test.ts); this file covers the default
 * exact identity mode and the parsing, refusal and transport boundaries around
 * it.
 */
import { describe, expect, it } from 'vitest'
import {
  createKobraXRequests,
  parseKobraXReport,
  reportRefusal,
  type KobraXReport,
} from '../../packages/connector/src/kobra-x/requests.ts'

const TYPE = 'light'
const ACTION = 'control'

const base = {
  type: TYPE,
  action: ACTION,
  beforeSend: () => true,
}

type Publish = (
  topic: string,
  payload: string,
  failed: (error: Error) => void,
) => void

function harness(
  options: { resultTimeoutMs?: number; publish?: Publish } = {},
) {
  const sent: { topic: string; body: Record<string, unknown> }[] = []
  const requests = createKobraXRequests({
    topic: (type) => `fixture/${type}`,
    publish: (topic, payload, failed) => {
      sent.push({ topic, body: JSON.parse(payload) as Record<string, unknown> })
      options.publish?.(topic, payload, failed)
    },
    resultTimeoutMs: options.resultTimeoutMs ?? 25,
  })
  const msgid = () => (sent.at(-1)?.body.msgid ?? '') as string
  /** The report the printer would send for the request just published. */
  const report = (overrides: Partial<KobraXReport> = {}): KobraXReport => ({
    type: TYPE,
    action: ACTION,
    msgid: msgid(),
    state: 'done',
    code: 200,
    data: { status: 1 },
    ...overrides,
  })
  return { requests, sent, msgid, report }
}

describe('Kobra X report parsing boundaries', () => {
  it('refuses a payload without a string action', () => {
    expect(parseKobraXReport(TYPE, { action: 42 })).toBeUndefined()
    expect(parseKobraXReport(TYPE, { action: null })).toBeUndefined()
    expect(parseKobraXReport(TYPE, {})).toBeUndefined()
    expect(parseKobraXReport(TYPE, null)).toBeUndefined()
    expect(parseKobraXReport(TYPE, 'not-an-object')).toBeUndefined()
    expect(parseKobraXReport(TYPE, 7)).toBeUndefined()
  })

  it('refuses a payload that belongs to another type', () => {
    expect(
      parseKobraXReport(TYPE, { type: 'fan', action: ACTION }),
    ).toBeUndefined()
    expect(parseKobraXReport(TYPE, { type: TYPE, action: ACTION })?.type).toBe(
      TYPE,
    )
    // A payload that names no type belongs to the topic it arrived on.
    expect(parseKobraXReport(TYPE, { action: ACTION })?.type).toBe(TYPE)
  })

  it('normalises malformed fields instead of inventing a code', () => {
    const report = parseKobraXReport(TYPE, {
      action: ACTION,
      state: 7,
      code: '500',
      data: 'not-an-object',
    })
    expect(report).toBeDefined()
    expect(report!.msgid).toBe('')
    expect(report!.state).toBeUndefined()
    expect(report!.data).toEqual({})
    expect(Number.isNaN(report!.code)).toBe(true)
  })
})

describe('Kobra X request correlation boundaries', () => {
  it('a report with the wrong type, action or msgid never settles the request', async () => {
    const h = harness()
    const pending = h.requests.send({ ...base })
    h.requests.handleAck({ msgid: h.msgid(), code: 200 })
    h.requests.handleReport(h.report({ type: 'fan' }))
    h.requests.handleReport(h.report({ action: 'query' }))
    h.requests.handleReport(h.report({ msgid: 'another-client' }))
    h.requests.handleReport(h.report({ msgid: '' }))
    expect(h.requests.isPending(h.report())).toBe(true)
    expect(await pending).toEqual({ kind: 'received' })
  })

  it("a rival request's own report settles only the rival", async () => {
    const h = harness()
    const first = h.requests.send({ ...base })
    const firstId = h.msgid()
    const second = h.requests.send({ ...base, action: 'query' })
    const secondId = h.msgid()
    expect(firstId).not.toBe(secondId)
    h.requests.handleReport(h.report({ msgid: secondId, action: 'query' }))
    expect(h.requests.isPending(h.report({ msgid: firstId }))).toBe(true)
    const settled = await second
    expect(settled.kind).toBe('confirmed')
    expect(await first).toEqual({ kind: 'unanswered' })
  })

  it('isPending holds only for the request own envelope', async () => {
    const h = harness()
    const pending = h.requests.send({ ...base })
    expect(h.requests.isPending(h.report())).toBe(true)
    expect(h.requests.isPending(h.report({ type: 'fan' }))).toBe(false)
    expect(h.requests.isPending(h.report({ action: 'query' }))).toBe(false)
    expect(h.requests.isPending(h.report({ msgid: 'another-client' }))).toBe(
      false,
    )
    h.requests.handleReport(h.report())
    await pending
    expect(h.requests.isPending(h.report())).toBe(false)
  })

  it('a transport receipt is never a confirmed success', async () => {
    for (const code of [0, 200]) {
      const h = harness()
      const pending = h.requests.send({ ...base })
      h.requests.handleAck({ msgid: h.msgid(), code })
      expect(h.requests.isPending(h.report())).toBe(true)
      expect(await pending).toEqual({ kind: 'received' })
    }
  })

  it('an acknowledgement with a refusal code refuses the request', async () => {
    const h = harness()
    const pending = h.requests.send({ ...base })
    h.requests.handleAck({ msgid: h.msgid(), code: 500 })
    expect(await pending).toEqual({
      kind: 'refused',
      stage: 'printer',
      reason: 'ack-refused',
      code: 500,
    })
  })

  it('an acknowledgement for a foreign or malformed id is ignored', async () => {
    const h = harness()
    const pending = h.requests.send({ ...base })
    h.requests.handleAck({ msgid: 'another-client', code: 200 })
    h.requests.handleAck({ msgid: 42, code: 200 })
    h.requests.handleAck({ code: 200 })
    expect(await pending).toEqual({ kind: 'unanswered' })
  })

  it('an acknowledgement with a malformed code is a receipt, never a refusal', async () => {
    const h = harness()
    const pending = h.requests.send({ ...base })
    h.requests.handleAck({ msgid: h.msgid(), code: '500' })
    expect(await pending).toEqual({ kind: 'received' })
  })
})

describe('Kobra X printer refusal boundaries', () => {
  it('a printer refusal code refuses the request with that code', async () => {
    const h = harness()
    const pending = h.requests.send({ ...base })
    h.requests.handleReport(h.report({ code: 500 }))
    expect(await pending).toEqual({
      kind: 'refused',
      stage: 'printer',
      reason: 'printer-refused',
      code: 500,
    })
  })

  it('a failed state refuses even without a code', async () => {
    const h = harness()
    const pending = h.requests.send({ ...base })
    h.requests.handleReport(h.report({ state: 'failed', code: undefined }))
    expect(await pending).toStrictEqual({
      kind: 'refused',
      stage: 'printer',
      reason: 'printer-refused',
    })
  })

  it('a failed state with a code refuses with that code', async () => {
    const h = harness()
    const pending = h.requests.send({ ...base })
    h.requests.handleReport(h.report({ state: 'failed', code: 500 }))
    expect(await pending).toEqual({
      kind: 'refused',
      stage: 'printer',
      reason: 'printer-refused',
      code: 500,
    })
  })

  it('codes 0 and 200 are not refusals', () => {
    const h = harness()
    expect(reportRefusal(h.report({ code: 0 }))).toBeNull()
    expect(reportRefusal(h.report({ code: 200 }))).toBeNull()
    expect(reportRefusal(h.report({ code: 500 }))).toBe(500)
    expect(reportRefusal(h.report({ state: 'failed', code: undefined }))).toBe(
      'failed',
    )
    expect(reportRefusal(h.report({ state: 'failed', code: 500 }))).toBe(500)
  })

  it("a stop's own 10601 answer is not a refusal", async () => {
    const h = harness()
    const pending = h.requests.send({ ...base, type: 'print', action: 'stop' })
    h.requests.handleReport(
      h.report({
        type: 'print',
        action: 'stop',
        state: 'stoped',
        code: 10601,
        data: {},
      }),
    )
    const outcome = await pending
    expect(outcome.kind).toBe('confirmed')
  })

  it('10601 on another action is a refusal', async () => {
    const h = harness()
    const pending = h.requests.send({ ...base, type: 'print', action: 'pause' })
    h.requests.handleReport(
      h.report({
        type: 'print',
        action: 'pause',
        state: 'stoped',
        code: 10601,
        data: {},
      }),
    )
    expect(await pending).toEqual({
      kind: 'refused',
      stage: 'printer',
      reason: 'printer-refused',
      code: 10601,
    })
  })
})

describe('Kobra X malformed report boundaries', () => {
  it('a report whose code is not a number settles nothing', async () => {
    const h = harness()
    const pending = h.requests.send({ ...base })
    h.requests.handleAck({ msgid: h.msgid(), code: 200 })
    const malformed = parseKobraXReport(TYPE, {
      type: TYPE,
      action: ACTION,
      msgid: h.msgid(),
      state: 'done',
      code: '500',
      data: { status: 1 },
    })
    expect(malformed).toBeDefined()
    // The parser cannot read the code, so the request layer must not read one
    // either: without that guard the outcome would carry a NaN refusal code.
    expect(Number.isNaN(malformed!.code)).toBe(true)
    expect(Number.isNaN(reportRefusal(malformed!) as number)).toBe(true)
    h.requests.handleReport(malformed!)
    expect(h.requests.isPending(h.report())).toBe(true)
    expect(await pending).toEqual({ kind: 'received' })
  })
})

describe('Kobra X accept and effect boundaries', () => {
  it('an accept filter keeps a foreign report from settling the request', async () => {
    const h = harness()
    const pending = h.requests.send({
      ...base,
      accept: (report) => report.data.filename === 'wanted.gcode',
    })
    h.requests.handleAck({ msgid: h.msgid(), code: 200 })
    h.requests.handleReport(h.report({ data: { filename: 'other.gcode' } }))
    expect(await pending).toEqual({ kind: 'received' })
  })

  it('a refusal without a payload still refuses under an accept filter', async () => {
    const h = harness()
    const pending = h.requests.send({
      ...base,
      accept: (report) => report.data.filename === 'wanted.gcode',
    })
    h.requests.handleReport(h.report({ code: 500, data: {} }))
    expect(await pending).toEqual({
      kind: 'refused',
      stage: 'printer',
      reason: 'printer-refused',
      code: 500,
    })
  })

  it('a refusal carrying another payload does not settle the request', async () => {
    const h = harness()
    const pending = h.requests.send({
      ...base,
      accept: (report) => report.data.filename === 'wanted.gcode',
    })
    h.requests.handleReport(
      h.report({ code: 500, data: { filename: 'other.gcode' } }),
    )
    expect(await pending).toEqual({ kind: 'unanswered' })
  })

  it('a report without the requested effect never confirms', async () => {
    const h = harness()
    const pending = h.requests.send({
      ...base,
      effect: (report) => report.data.status === 0,
    })
    h.requests.handleReport(h.report({ data: { status: 1 } }))
    expect(await pending).toEqual({ kind: 'unanswered' })
  })

  it('a report with the requested effect confirms and carries the result', async () => {
    const h = harness()
    const pending = h.requests.send<{ size: number }>({
      ...base,
      effect: (report) => report.data.status === 0,
      result: (report) => ({ size: Number(report.data.size) }),
    })
    h.requests.handleReport(h.report({ data: { status: 0, size: 42 } }))
    const outcome = await pending
    expect(outcome.kind).toBe('confirmed')
    if (outcome.kind !== 'confirmed')
      throw new Error(`expected a confirmed outcome, got ${outcome.kind}`)
    expect(outcome.correlated).toBe(true)
    expect(outcome.data).toEqual({ size: 42 })
    expect(typeof outcome.effectMatches).toBe('function')
  })
})

describe('Kobra X local refusal and transport boundaries', () => {
  it('a refused guard publishes nothing', async () => {
    const h = harness()
    const pending = h.requests.send({ ...base, beforeSend: () => false })
    expect(await pending).toEqual({
      kind: 'refused',
      stage: 'local',
      reason: 'not-authorized',
    })
    expect(h.sent).toHaveLength(0)
  })

  it('a guard that does not return exactly true refuses locally', async () => {
    const h = harness()
    const pending = h.requests.send({
      ...base,
      beforeSend: () => 1 as unknown as boolean,
    })
    expect(await pending).toEqual({
      kind: 'refused',
      stage: 'local',
      reason: 'not-authorized',
    })
    expect(h.sent).toHaveLength(0)
  })

  it('a guard that throws refuses locally and publishes nothing', async () => {
    const h = harness()
    const pending = h.requests.send({
      ...base,
      beforeSend: () => {
        throw new Error('the guard failed')
      },
    })
    expect(await pending).toEqual({
      kind: 'refused',
      stage: 'local',
      reason: 'not-authorized',
    })
    expect(h.sent).toHaveLength(0)
  })

  it('an aborted signal refuses before anything is published', async () => {
    const h = harness()
    const controller = new AbortController()
    controller.abort()
    const pending = h.requests.send({ ...base, signal: controller.signal })
    expect(await pending).toEqual({
      kind: 'refused',
      stage: 'local',
      reason: 'aborted',
    })
    expect(h.sent).toHaveLength(0)
  })

  it('an abort reports only what the transport already proved', async () => {
    const acked = harness()
    const ackedController = new AbortController()
    const ackedPending = acked.requests.send({
      ...base,
      signal: ackedController.signal,
    })
    acked.requests.handleAck({ msgid: acked.msgid(), code: 200 })
    ackedController.abort()
    expect(await ackedPending).toEqual({ kind: 'received' })

    const silent = harness()
    const silentController = new AbortController()
    const silentPending = silent.requests.send({
      ...base,
      signal: silentController.signal,
    })
    silentController.abort()
    expect(await silentPending).toEqual({ kind: 'unanswered' })
  })

  it('a transport that cannot publish leaves the request unanswered', async () => {
    const failed = harness({
      publish: (_topic, _payload, onFailed) =>
        onFailed(new Error('the transport is down')),
    })
    expect(await failed.requests.send({ ...base })).toEqual({
      kind: 'unanswered',
    })

    const threw = harness({
      publish: () => {
        throw new Error('the transport is down')
      },
    })
    expect(await threw.requests.send({ ...base })).toEqual({
      kind: 'unanswered',
    })
  })

  it('a timed-out request is never retried and a late report cannot revive it', async () => {
    const h = harness()
    let settlements = 0
    const pending = h.requests.send({ ...base }).then((outcome) => {
      settlements++
      return outcome
    })
    h.requests.handleAck({ msgid: h.msgid(), code: 200 })
    expect(await pending).toEqual({ kind: 'received' })
    expect(settlements).toBe(1)
    expect(h.sent).toHaveLength(1)

    // The printer's answer arrives after the timeout.
    h.requests.handleReport(h.report())
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(settlements).toBe(1)
    expect(h.sent).toHaveLength(1)
    expect(h.requests.isPending(h.report())).toBe(false)
  })
})
