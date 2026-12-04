// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, test } from 'vitest'
import {
  parseKobraXReport,
  type KobraXReport,
} from '../../packages/connector/src/kobra-x/requests.ts'
import {
  createKobraXQueryEvidence,
  createKobraXStateEvidence,
  kobraXQueries,
  type KobraXQuery,
} from '../../packages/connector/src/kobra-x/state-evidence.ts'

function frame(
  type: string,
  action: string,
  data: Record<string, unknown> = {},
  state = 'done',
  extra: { msgid?: string; code?: number | null } = {},
): KobraXReport {
  const { msgid = 'synthetic', code = 200 } = extra
  return parseKobraXReport(type, {
    action,
    msgid,
    state,
    data,
    ...(code === null ? {} : { code }),
  })!
}

const types = Object.keys(kobraXQueries) as KobraXQuery[]
const answer = (type: string, msgid: string, action?: string) =>
  frame(
    type,
    action ?? kobraXQueries[type as KobraXQuery] ?? 'query',
    {},
    'done',
    { msgid },
  )

describe('query evidence', () => {
  test.each(types)(
    'only the newest %s query is answered, and only once',
    (type) => {
      const queries = createKobraXQueryEvidence()
      queries.issue(type, 'replaced')
      queries.issue(type, 'pending')
      expect(queries.classify(answer(type, 'replaced'))).toBe('stale')
      expect(queries.classify(answer(type, 'pending'))).toBe('current')
      expect(queries.classify(answer(type, 'pending'))).toBe('stale')
      expect(queries.classify(answer(type, 'replaced'))).toBe('stale')
    },
  )

  test('an ID answering another type is stale and leaves both queries open', () => {
    const queries = createKobraXQueryEvidence()
    for (const type of types) queries.issue(type, `id-${type}`)
    for (const asked of types)
      for (const answered of types)
        if (asked !== answered)
          expect(queries.classify(answer(answered, `id-${asked}`))).toBe(
            'stale',
          )
    for (const type of ['fan', 'light'])
      expect(queries.classify(answer(type, 'id-info'))).toBe('stale')
    for (const type of types)
      expect(queries.classify(answer(type, `id-${type}`))).toBe('current')
  })

  test.each([
    ['info', 'getInfo'],
    ['status', 'report'],
    ['print', 'report'],
    ['print', 'start'],
    ['tempature', 'set'],
    ['multiColorBox', 'query'],
    ['multiColorBox', 'report'],
    ['extfilbox', 'report'],
  ] as const)(
    'a %s/%s report does not consume the pending query',
    (type, action) => {
      const queries = createKobraXQueryEvidence()
      queries.issue(type, 'pending')
      expect(queries.classify(answer(type, 'pending', action))).toBe('stale')
      expect(queries.classify(answer(type, 'pending'))).toBe('current')
    },
  )

  test('info alone may also be answered by a report action', () => {
    const queries = createKobraXQueryEvidence()
    queries.issue('info', 'pending')
    expect(queries.classify(answer('info', 'pending', 'report'))).toBe(
      'current',
    )
    expect(queries.classify(answer('info', 'pending'))).toBe('stale')
  })

  test('a foreign or missing ID is unrelated and consumes nothing', () => {
    const queries = createKobraXQueryEvidence()
    queries.issue('print', 'pending')
    for (const msgid of ['', 'printer-chosen'])
      expect(queries.classify(answer('print', msgid))).toBe('other')
    expect(queries.classify(answer('print', 'pending'))).toBe('current')
  })

  test('a pending reset keeps old IDs stale; a full reset forgets them', () => {
    const queries = createKobraXQueryEvidence()
    queries.issue('info', 'before')
    queries.resetPending()
    expect(queries.classify(answer('info', 'before'))).toBe('stale')
    queries.issue('info', 'after')
    expect(queries.classify(answer('info', 'before'))).toBe('stale')
    queries.reset()
    for (const msgid of ['before', 'after'])
      expect(queries.classify(answer('info', msgid))).toBe('other')
  })

  test('eviction from the recent-ID bound never makes an old reply current', () => {
    const queries = createKobraXQueryEvidence()
    for (let index = 0; index <= 64; index++)
      queries.issue('info', `id-${index}`)
    expect(queries.classify(answer('info', 'id-0'))).toBe('other')
    expect(queries.classify(answer('info', 'id-1'))).toBe('stale')
    expect(queries.classify(answer('info', 'id-64'))).toBe('current')
  })
})

const job = { filename: 'part.gcode', taskid: 'job-1' }
const busy = (project?: unknown, type = 'info') =>
  frame(type, 'query', {
    state: 'busy',
    ...(project === undefined ? {} : { project }),
  })
const free = (type = 'info') => frame(type, 'query', { state: 'free' })
const print = (
  state: string,
  data: Record<string, unknown> = job,
  action = 'query',
) => frame('print', action, data, state)

function printing() {
  const evidence = createKobraXStateEvidence()
  evidence.report(busy(), true)
  evidence.report(print('printing'), true)
  expect(evidence.get()).toEqual({
    printState: 'printing',
    phase: 'printing',
    filename: 'part.gcode',
    taskId: 'job-1',
  })
  return evidence
}

describe('job-state evidence', () => {
  test.each([
    ['machine first', [busy(), print('printing')]],
    ['job first', [print('printing'), busy()]],
  ])('a busy job needs both halves (%s)', (_label, [first, second]) => {
    const evidence = createKobraXStateEvidence()
    evidence.report(first!, true)
    expect(evidence.get()).toBeUndefined()
    expect(evidence.invalidated()).toBe(false)
    evidence.report(second!, true)
    expect(evidence.get()?.printState).toBe('printing')
  })

  test('passive reports never supply a missing half', () => {
    const evidence = createKobraXStateEvidence()
    for (const passive of [free(), busy(), print('printing')]) {
      expect(evidence.report(passive, false)).toBe(false)
      expect(evidence.get()).toBeUndefined()
    }
    evidence.report(print('printing'), true)
    expect(evidence.report(busy(), false)).toBe(false)
    expect(evidence.get()).toBeUndefined()
    expect(evidence.invalidated()).toBe(false)
  })

  test('unrelated report types neither grant nor withdraw evidence', () => {
    const unrelated = ['tempature', 'multiColorBox', 'extfilbox', 'light'].map(
      (type) =>
        frame(type, 'query', { state: 'free' }, 'failed', { code: 500 }),
    )
    const evidence = createKobraXStateEvidence()
    for (const report of unrelated)
      expect(evidence.report(report, true)).toBe(false)
    expect(evidence.get()).toBeUndefined()
    expect(evidence.invalidated()).toBe(false)
    const active = printing()
    const before = active.get()
    for (const report of unrelated)
      for (const correlated of [true, false])
        expect(active.report(report, correlated)).toBe(false)
    expect(active.get()).toBe(before)
  })

  test('agreeing passive reports add no new or refreshed evidence', () => {
    const evidence = printing()
    const before = evidence.get()
    for (const passive of [
      busy(),
      busy(job, 'status'),
      busy({ taskid: 'job-1' }),
      print('printing'),
      print('printing', {}),
    ]) {
      expect(evidence.report(passive, false)).toBe(false)
      expect(evidence.get()).toBe(before)
    }
    expect(evidence.invalidated()).toBe(false)
  })

  test.each([
    ['another task', print('printing', { ...job, taskid: 'job-2' })],
    ['another file', print('printing', { ...job, filename: 'other.gcode' })],
    ['another phase', print('checking')],
    ['a pause', print('paused')],
    ['an end', print('finished')],
    ['a free machine', free()],
    ['another machine project', busy({ taskid: 'job-2' })],
    ['a print report without state', print('done', {})],
    ['an info report without state', frame('info', 'report', {})],
    ['a malformed task ID', print('printing', { taskid: 1 })],
  ])('a passive report of %s withdraws evidence', (_label, passive) => {
    const evidence = printing()
    expect(evidence.report(passive, false)).toBe(true)
    expect(evidence.get()).toBeUndefined()
    expect(evidence.invalidated()).toBe(true)
  })

  test.each([
    [
      'without a code',
      frame('print', 'query', job, 'printing', { code: null }),
    ],
    ['with an unknown phase', print('done')],
    ['with a null file name', print('printing', { filename: null })],
    ['with a list as project', busy([])],
    [
      'with a free machine that names a project',
      frame('info', 'query', {
        state: 'free',
        project: job,
      }),
    ],
  ])('a current reply %s withdraws evidence', (_label, reply) => {
    const evidence = printing()
    expect(evidence.report(reply, true)).toBe(true)
    expect(evidence.get()).toBeUndefined()
    expect(evidence.invalidated()).toBe(true)
  })

  test.each([
    ['task', { taskid: 'job-2' }],
    ['file', { filename: 'other.gcode' }],
  ])('a machine project with another %s rejects the job', (_label, project) => {
    for (const replies of [
      [busy(project), print('printing')],
      [print('printing'), busy(project)],
    ]) {
      const evidence = createKobraXStateEvidence()
      for (const reply of replies) evidence.report(reply, true)
      expect(evidence.get()).toBeUndefined()
      expect(evidence.invalidated()).toBe(true)
    }
  })

  test('info and status replies that disagree on the machine are rejected', () => {
    const evidence = createKobraXStateEvidence()
    evidence.report(free(), true)
    evidence.report(busy(undefined, 'status'), true)
    expect(evidence.get()).toBeUndefined()
    expect(evidence.invalidated()).toBe(true)
  })

  test('invalid evidence stays invalid until reset, which drops both halves', () => {
    const evidence = printing()
    evidence.report(free(), false)
    for (const reply of [busy(), print('printing'), free()]) {
      expect(evidence.report(reply, true)).toBe(false)
      expect(evidence.get()).toBeUndefined()
    }
    evidence.reset()
    expect(evidence.invalidated()).toBe(false)
    evidence.report(print('printing'), true)
    expect(evidence.get()).toBeUndefined()
    evidence.reset()
    evidence.report(busy(), true)
    expect(evidence.get()).toBeUndefined()
    expect(evidence.invalidated()).toBe(false)
  })

  test('a newer job reply inherits no file or task from the earlier one', () => {
    const evidence = printing()
    evidence.report(print('paused', {}), true)
    expect(evidence.get()).toEqual({ printState: 'paused', phase: 'paused' })
  })

  test.each([
    [print('finished'), 'idle'],
    [print('free'), 'idle'],
    [print('stoped'), 'cancelled'],
    // The one fault code that a carried-out stop may answer with.
    [frame('print', 'stop', job, 'stoped', { code: 10601 }), 'cancelled'],
  ])('an ended job carries no job identity (%#)', (ended, printState) => {
    const evidence = createKobraXStateEvidence()
    evidence.report(free(), true)
    evidence.report(ended, true)
    expect(evidence.get()).toEqual({ printState })
  })
})
