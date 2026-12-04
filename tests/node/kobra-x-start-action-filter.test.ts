// SPDX-License-Identifier: AGPL-3.0-or-later
// Synthetic, reference-derived reports (nothing here was captured). Action
// list: bloodf/OrcaSlicer@d0a76d08d3493352c6c575ee242e2d71356e400e
// src/slic3r/Utils/KobraX.cpp (`JOB_ACTIONS`, `State::on_print`). Every
// publish goes to an in-process mock; no socket is opened.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createKobraXFacts } from '../../packages/connector/src/kobra-x/facts.ts'
import { createKobraXFiles } from '../../packages/connector/src/kobra-x/files.ts'
import {
  createKobraXRequests,
  type KobraXReport,
} from '../../packages/connector/src/kobra-x/requests.ts'

const FILE = 'part.gcode'
const TASK = 'job-7'

interface Sent {
  type: string
  action: string
  msgid: string
  data: Record<string, unknown>
}

function fixture(
  options: {
    /** Reports the printer sends after it answered the start. */
    afterStart?: (
      msgid: string,
    ) => (Omit<KobraXReport, 'msgid'> & { msgid?: string })[]
    answerStart?: boolean
    resultTimeoutMs?: number
  } = {},
) {
  const sent: Sent[] = []
  const facts = createKobraXFacts()
  facts.report({
    type: 'info',
    action: 'query',
    msgid: '',
    state: undefined,
    code: 200,
    data: { state: 'free' },
  })
  const requests = createKobraXRequests({
    topic: (type) => `synthetic/${type}`,
    resultTimeoutMs: options.resultTimeoutMs ?? 1000,
    publish(_topic, payload) {
      const message = JSON.parse(payload) as Sent
      sent.push(message)
      const reply = (report: Omit<KobraXReport, 'msgid'>, msgid: string) =>
        requests.handleReport({ ...report, msgid })
      if (message.type === 'file' && message.action === 'listLocal') {
        setImmediate(() =>
          reply(
            {
              type: 'file',
              action: 'listLocal',
              state: 'done',
              code: 200,
              data: { records: [{ filename: FILE, size: 10 }] },
            },
            message.msgid,
          ),
        )
        return
      }
      if (message.type === 'print' && message.action === 'start') {
        if (options.answerStart === false) return
        setImmediate(() => {
          requests.handleAck({ msgid: message.msgid, code: 200 })
          reply(
            {
              type: 'print',
              action: 'start',
              state: 'printing',
              code: 200,
              data: { filename: FILE, taskid: TASK },
            },
            message.msgid,
          )
          setTimeout(() => {
            for (const report of options.afterStart?.(message.msgid) ?? [])
              requests.handleReport({ msgid: '', ...report })
          }, 30)
        })
      }
    },
  })
  let busy = false
  const files = createKobraXFiles({
    requests,
    facts,
    state: () => 'idle',
    address: '127.0.0.1',
    httpPort: 18910,
    token: 'synthetic',
    fetch: () => {
      throw new Error('no network in this test')
    },
    claim() {
      if (busy) return undefined
      busy = true
      return () => {
        busy = false
      }
    },
  })
  let guardCalls = 0
  const call = {
    beforeSend() {
      guardCalls++
      return true
    },
  }
  const starts = () =>
    sent.filter((m) => m.type === 'print' && m.action === 'start')
  return { files, sent, starts, call, guardCalls: () => guardCalls }
}

const ended = (
  action: string,
  data: Record<string, unknown>,
  extra: Partial<KobraXReport> = {},
): Omit<KobraXReport, 'msgid'> => ({
  type: 'print',
  action,
  state: 'stoped',
  code: 10101,
  data,
  ...extra,
})

function assertStarted(
  outcome: Awaited<ReturnType<ReturnType<typeof fixture>['files']['start']>>,
  label: string,
) {
  assert.equal(outcome.kind, 'confirmed', label)
  assert.ok(outcome.kind === 'confirmed')
  assert.deepEqual(outcome.data, { filename: FILE }, label)
  assert.equal(outcome.correlated, true, label)
}

test('getSliceParam with a matching file cannot end the started task', async () => {
  const f = fixture({
    afterStart: () => [
      ended('getSliceParam', { filename: FILE }),
      ended('getSliceParam', { filename: FILE, taskid: TASK }),
      ended('getSliceParam', { filename: FILE, taskid: '-1' }),
    ],
  })
  const outcome = await f.files.start({ filename: FILE, watchMs: 200 }, f.call)
  assertStarted(outcome, 'getSliceParam')
  assert.equal(f.starts().length, 1)
  assert.equal(f.guardCalls(), 1)
})

test('unknown actions with matching file, task or msgid cannot end the task', async () => {
  for (const action of ['update', 'report', 'cancel', 'monitor', 'START']) {
    const f = fixture({
      afterStart: (msgid) => [
        ended(action, { filename: FILE }),
        ended(action, { filename: 'other.gcode', taskid: TASK }),
        { ...ended(action, { filename: FILE }), msgid },
      ],
    })
    const outcome = await f.files.start(
      { filename: FILE, watchMs: 200 },
      f.call,
    )
    assertStarted(outcome, action)
    assert.equal(f.starts().length, 1, action)
  }
})

test('a job report naming the same file still ends the task', async () => {
  for (const action of ['stop', 'query', '']) {
    const f = fixture({
      afterStart: () => [
        ended('getSliceParam', { filename: FILE }),
        ended(action, { filename: FILE }),
      ],
    })
    const outcome = await f.files.start(
      { filename: FILE, watchMs: 2000 },
      f.call,
    )
    assert.deepEqual(
      outcome,
      {
        kind: 'refused',
        stage: 'printer',
        reason: 'task-ended-by-printer',
        code: 10101,
      },
      action,
    )
    assert.equal(f.starts().length, 1, action)
  }
})

test('a job report naming the started task ends it; a finished one is received', async () => {
  const byTask = fixture({
    afterStart: () => [
      ended('stop', { filename: 'renamed.gcode', taskid: TASK }),
    ],
  })
  assert.deepEqual(
    await byTask.files.start({ filename: FILE, watchMs: 2000 }, byTask.call),
    {
      kind: 'refused',
      stage: 'printer',
      reason: 'task-ended-by-printer',
      code: 10101,
    },
  )
  const finished = fixture({
    afterStart: () => [
      ended(
        'finish',
        { filename: FILE, taskid: TASK },
        { state: 'finished', code: 200 },
      ),
    ],
  })
  assert.deepEqual(
    await finished.files.start(
      { filename: FILE, watchMs: 2000 },
      finished.call,
    ),
    { kind: 'received' },
  )
})

test('a job report for another file or task does not end the started task', async () => {
  const f = fixture({
    afterStart: () => [
      ended('stop', { filename: 'other.gcode' }),
      ended('stop', { filename: 'other.gcode', taskid: 'job-8' }),
      ended('stop', { filename: FILE, taskid: 'job-8' }),
      ended('stop', { filename: FILE, taskid: TASK }, { state: 'printing' }),
    ],
  })
  const outcome = await f.files.start({ filename: FILE, watchMs: 200 }, f.call)
  assertStarted(outcome, 'other identity')
  assert.equal(f.starts().length, 1)
})

test('an unanswered start stays unanswered, sent once, never retried', async () => {
  const f = fixture({ answerStart: false, resultTimeoutMs: 150 })
  const outcome = await f.files.start({ filename: FILE, watchMs: 200 }, f.call)
  assert.deepEqual(outcome, { kind: 'unanswered' })
  assert.equal(f.starts().length, 1)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(f.starts().length, 1)
})

test('a refused guard publishes no start', async () => {
  const f = fixture()
  const outcome = await f.files.start(
    { filename: FILE, watchMs: 200 },
    { beforeSend: () => false },
  )
  assert.deepEqual(outcome, {
    kind: 'refused',
    stage: 'local',
    reason: 'not-authorized',
  })
  assert.equal(f.starts().length, 0)
})
