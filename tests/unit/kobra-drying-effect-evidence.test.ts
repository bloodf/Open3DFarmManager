// SPDX-License-Identifier: AGPL-3.0-or-later
// A drying stop may only be confirmed by a status the target box actually
// reports. Everything here is in process: the context is a fake, the transport
// publishes into an array, and every report is a synthetic fixture. Nothing
// proves behaviour on a real printer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createKobraXAce } from '../../packages/connector/src/kobra-x/ace'
import type { KobraXControlContext } from '../../packages/connector/src/kobra-x/context'
import type {
  KobraXFacts,
  KobraXFactsTracker,
} from '../../packages/connector/src/kobra-x/facts'
import {
  createKobraXRequests,
  parseKobraXReport,
  type KobraXReport,
  type KobraXRequestSpec,
} from '../../packages/connector/src/kobra-x/requests'

const RESULT_TIMEOUT_MS = 1000
const call = { beforeSend: () => true }

function fixture(dryingActive: boolean) {
  const facts: KobraXFacts = {
    infoState: 'free',
    jobActive: false,
    jobPhase: undefined,
    taskId: undefined,
    filename: undefined,
    features: {},
    boxes: [0, 1].map((id) => ({
      id,
      autoFeed: false,
      loadedSlot: -1,
      dryingActive,
      slots: [],
    })),
    skippedObjects: [],
  }
  const published: { msgid: string }[] = []
  const requests = createKobraXRequests({
    topic: (type) => `t/${type}`,
    publish: (_topic, payload) => published.push(JSON.parse(payload)),
    resultTimeoutMs: RESULT_TIMEOUT_MS,
  })
  // The effect predicate exactly as the factory hands it to the transport.
  let effect: ((report: KobraXReport) => boolean) | undefined
  const context: KobraXControlContext = {
    requests: {
      ...requests,
      send<T>(spec: KobraXRequestSpec<T>) {
        effect = spec.effect
        return requests.send(spec)
      },
    },
    facts: { get: () => facts } as unknown as KobraXFactsTracker,
    state: () => 'idle',
    address: '192.0.2.1',
    httpPort: 0,
    token: '',
    claim: () => () => {},
  }
  const msgid = () => published.at(-1)!.msgid
  const report = (...boxes: unknown[]) =>
    parseKobraXReport('multiColorBox', {
      type: 'multiColorBox',
      action: 'setDry',
      msgid: msgid(),
      state: 'done',
      code: 200,
      data: { multi_color_box: boxes },
    })!
  return {
    ace: createKobraXAce(context),
    published,
    report,
    ack: () => requests.handleAck({ msgid: msgid(), code: 0 }),
    deliver: (...boxes: unknown[]) => requests.handleReport(report(...boxes)),
    /** Evaluates the captured production predicate on a report of `boxes`. */
    matches: (...boxes: unknown[]) => effect!(report(...boxes)),
  }
}

/** Box 0 reports that say nothing readable about its drying status. */
const unknownStatus: [string, Record<string, unknown>][] = [
  ['an empty drying_status', { drying_status: {} }],
  ['an empty drying_settings', { drying_settings: {} }],
  ['a target but no status', { drying_status: { target_temp: 0 } }],
  ['a null status', { drying_status: { status: null } }],
  ['an empty text status', { drying_status: { status: '' } }],
  ['a blank text status', { drying_status: { status: '  ' } }],
  ['a word status', { drying_status: { status: 'stopped' } }],
  ['a partly numeric status', { drying_status: { status: '0 min' } }],
  ['a hexadecimal text status', { drying_status: { status: '0x0' } }],
  ['a NaN status', { drying_status: { status: NaN } }],
  ['a NaN text status', { drying_status: { status: 'nan' } }],
  ['an infinite status', { drying_status: { status: Infinity } }],
  ['an infinite text status', { drying_status: { status: 'inf' } }],
  ['an object status', { drying_status: { status: {} } }],
  ['a list status', { drying_status: { status: [0] } }],
  ['a text drying_status', { drying_status: '0' }],
  ['a list drying_status', { drying_status: [{ status: 0 }] }],
  ['no drying object', {}],
  ['a null drying object', { drying_status: null }],
  [
    'an unreadable drying_status over a stopped drying_settings',
    { drying_status: {}, drying_settings: { status: 0 } },
  ],
]

/** Present statuses the helper's number rule reads as 0. */
const stoppedStatus: [string, Record<string, unknown>][] = [
  ['a numeric 0', { drying_status: { status: 0 } }],
  ['a text 0', { drying_status: { status: '0' } }],
  ['a padded text 0', { drying_status: { status: ' 0 ' } }],
  ['a decimal text 0', { drying_status: { status: '0.0' } }],
  // The helper reads booleans as numbers; that rule is kept as it is.
  ['a false status', { drying_status: { status: false } }],
  ['a legacy drying_settings', { drying_settings: { status: 0 } }],
  [
    'a legacy drying_settings under a null drying_status',
    { drying_status: null, drying_settings: { status: '0' } },
  ],
]

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('Kobra X drying stop effect evidence', () => {
  async function stopping() {
    const f = fixture(true)
    const outcome = f.ace.stopDrying(call, 0)
    return { f, outcome }
  }

  it.each(unknownStatus)('does not match %s', async (_name, fields) => {
    const { f, outcome } = await stopping()
    expect(f.matches({ id: 0, ...fields })).toBe(false)
    await vi.advanceTimersByTimeAsync(RESULT_TIMEOUT_MS)
    await outcome
  })

  it.each(stoppedStatus)('matches %s', async (_name, fields) => {
    const { f, outcome } = await stopping()
    expect(f.matches({ id: 0, ...fields })).toBe(true)
    f.deliver({ id: 0, ...fields })
    expect(await outcome).toMatchObject({ kind: 'confirmed' })
  })

  it.each([1, '1', 2, -1, true])(
    'does not match a reported status of %j',
    async (status) => {
      const { f, outcome } = await stopping()
      expect(f.matches({ id: 0, drying_status: { status } })).toBe(false)
      await vi.advanceTimersByTimeAsync(RESULT_TIMEOUT_MS)
      await outcome
    },
  )

  it('takes the status of the target box only', async () => {
    const { f, outcome } = await stopping()
    const stopped = { status: 0 }
    expect(f.matches({ id: 1, drying_status: stopped })).toBe(false)
    expect(f.matches({ drying_status: stopped })).toBe(false)
    expect(
      f.matches(
        { id: 1, drying_status: stopped },
        { id: 0, drying_status: {} },
      ),
    ).toBe(false)
    expect(
      f.matches(
        { id: 1, drying_status: { status: 1 } },
        { id: '0', drying_status: stopped },
      ),
    ).toBe(true)
    await vi.advanceTimersByTimeAsync(RESULT_TIMEOUT_MS)
    await outcome
  })

  it('leaves an acknowledged stop without an observed status as received', async () => {
    const { f, outcome } = await stopping()
    f.ack()
    f.deliver({ id: 0, drying_status: {} })
    await vi.advanceTimersByTimeAsync(RESULT_TIMEOUT_MS)
    expect(await outcome).toEqual({ kind: 'received' })
    expect(f.published).toHaveLength(1)
  })

  it('leaves an unacknowledged stop without an observed status as unanswered', async () => {
    const { f, outcome } = await stopping()
    f.deliver({ id: 0, drying_status: { status: 'unknown' } })
    await vi.advanceTimersByTimeAsync(RESULT_TIMEOUT_MS)
    expect(await outcome).toEqual({ kind: 'unanswered' })
    expect(f.published).toHaveLength(1)
  })

  it('waits past an unreadable report for the observed stop', async () => {
    const { f, outcome } = await stopping()
    f.ack()
    f.deliver({ id: 0, drying_status: {} })
    f.deliver({ id: 0, drying_status: { status: 0 } })
    expect(await outcome).toMatchObject({
      kind: 'confirmed',
      correlated: true,
      report: {
        data: { multi_color_box: [{ id: 0, drying_status: { status: 0 } }] },
      },
    })
    expect(f.published).toHaveLength(1)
  })
})

describe('Kobra X drying start effect evidence', () => {
  it('does not take a missing or unreadable status for a started drying', async () => {
    const f = fixture(false)
    const outcome = f.ace.startDrying(
      { targetCelsius: 45, minutes: 60 },
      call,
      0,
    )
    for (const status of [undefined, null, '', 'drying', NaN, {}])
      expect(
        f.matches({ id: 0, drying_status: { status, target_temp: 45 } }),
      ).toBe(false)
    expect(
      f.matches({ id: 0, drying_status: { status: 1, target_temp: 45 } }),
    ).toBe(true)
    await vi.advanceTimersByTimeAsync(RESULT_TIMEOUT_MS)
    await outcome
  })
})
