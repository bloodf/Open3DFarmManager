// SPDX-License-Identifier: AGPL-3.0-or-later
// Pure boundary checks of the queue adapter: no socket, mock server or queue.
import { describe, expect, it } from 'vitest'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import {
  JOB_QUEUE_MAX_JOBS,
  QueueRefused,
  parseQueueOp,
  parseQueueStatus,
  queueNeedsStatus,
  queueReplyAccepted,
  refuseQueueOp,
} from '../../packages/connector/src/moonraker/control-job-queue.ts'

const reply = (ids: readonly unknown[], state: unknown = 'ready') => ({
  queue_state: state,
  queued_jobs: ids.map((job_id) => ({ job_id })),
})
const ids = (count: number) =>
  Array.from({ length: count }, (_, i) => `job-${i}`)

function refusalOf(run: () => unknown): QueueRefused {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(QueueRefused)
    expect(error).toBeInstanceOf(DriverRefusalError)
    return error as QueueRefused
  }
  throw new Error('expected a queue refusal')
}

const admit = (args: unknown, current: readonly string[]) =>
  refuseQueueOp(parseQueueOp(args).op, parseQueueStatus(reply(current)))

describe('queue_op malformed arguments', () => {
  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['null', null],
    ['a string', 'start'],
    ['a number', 1],
    ['an array', [{ op: 'start' }]],
    ['a differently cased op', { op: 'Start' }],
    ['an inherited op name', { op: 'constructor' }],
    ['a list of ops', { op: ['start'] }],
    ['a single file string', { op: 'add', files: 'a.gcode' }],
    ['a non-string file', { op: 'add', files: [1] }],
    ['a NUL in a file', { op: 'add', files: ['a\u0000.gcode'] }],
    ['a DEL in a file', { op: 'add', files: ['a\u007f.gcode'] }],
    ['a trailing slash', { op: 'add', files: ['pecas/'] }],
    ['a numeric job id', { op: 'remove', job_ids: [7] }],
    ['a job id with a newline', { op: 'jump', job_ids: ['7\n'] }],
    ['a 65 character job id', { op: 'jump', job_ids: ['a'.repeat(65)] }],
    ['33 job ids', { op: 'remove', job_ids: ids(33) }],
    ['an "all" flag on start', { op: 'start', all: true }],
  ])('refuses %s as invalid-command', (_name, args) => {
    const refused = refusalOf(() => parseQueueOp(args))
    expect(refused.refusal).toBe('invalid-command')
    expect(refused.message).toBe('Queue operation refused: invalid-command')
  })

  it('accepts the documented maximum sizes', () => {
    const files = ids(32).map((id) => `${id}.gcode`)
    expect(parseQueueOp({ op: 'add', files }).call.params).toEqual({
      filenames: files,
    })
    expect(
      parseQueueOp({ op: 'remove', job_ids: ids(32) }).call.params,
    ).toEqual({ job_ids: ids(32) })
    expect(
      parseQueueOp({ op: 'jump', job_ids: ['a'.repeat(64)] }).call.params,
    ).toEqual({ job_id: 'a'.repeat(64) })
    expect(() =>
      parseQueueOp({ op: 'add', files: ['x'.repeat(255)] }),
    ).not.toThrow()
  })

  it('builds the request from a copy the caller can no longer change', () => {
    const files = ['a.gcode']
    const jobs = ['7']
    const add = parseQueueOp({ op: 'add', files })
    const remove = parseQueueOp({ op: 'remove', job_ids: jobs })
    files.push('../outside.gcode')
    jobs[0] = '8'
    expect(add.call.params).toEqual({ filenames: ['a.gcode'] })
    expect(remove.call.params).toEqual({ job_ids: ['7'] })
  })

  it('never puts a JSON __proto__ key into the request', () => {
    let params: unknown
    try {
      params = parseQueueOp(
        JSON.parse(
          '{"op":"remove","job_ids":["7"],"__proto__":{"all":true}}',
        ) as unknown,
      ).call.params
    } catch (error) {
      expect((error as QueueRefused).refusal).toBe('invalid-command')
      return
    }
    expect(JSON.stringify(params)).toBe('{"job_ids":["7"]}')
  })
})

describe('queue identity and admission', () => {
  it('matches job ids exactly and refuses a partly unknown list', () => {
    const current = ['00AB', '00CD']
    expect(() =>
      admit({ op: 'remove', job_ids: ['00CD', '00AB'] }, current),
    ).not.toThrow()
    for (const args of [
      { op: 'remove', job_ids: ['00ab'] },
      { op: 'remove', job_ids: ['00A'] },
      { op: 'remove', job_ids: ['00AB', 'gone'] },
      { op: 'jump', job_ids: ['AB'] },
    ])
      expect(refusalOf(() => admit(args, current)).refusal).toBe('state')
  })

  it('grows the queue up to its bound and no further', () => {
    const add = (count: number) => ({
      op: 'add',
      files: Array.from({ length: count }, (_, i) => `f${i}.gcode`),
    })
    expect(() => admit(add(1), ids(JOB_QUEUE_MAX_JOBS - 1))).not.toThrow()
    expect(() => admit(add(32), ids(JOB_QUEUE_MAX_JOBS - 32))).not.toThrow()
    expect(
      refusalOf(() => admit(add(32), ids(JOB_QUEUE_MAX_JOBS - 31))).refusal,
    ).toBe('state')
  })

  it('needs a fresh status for everything but pause', () => {
    for (const args of [
      { op: 'add', files: ['a.gcode'] },
      { op: 'remove', job_ids: ['1'] },
      { op: 'jump', job_ids: ['1'] },
      { op: 'start' },
    ]) {
      const { op } = parseQueueOp(args)
      expect(queueNeedsStatus(op)).toBe(true)
      expect(refusalOf(() => refuseQueueOp(op, undefined)).refusal).toBe(
        'state',
      )
    }
    const { op } = parseQueueOp({ op: 'pause' })
    expect(queueNeedsStatus(op)).toBe(false)
    expect(() => refuseQueueOp(op, undefined)).not.toThrow()
  })

  it.each<[string, unknown]>([
    ['a bare "ok"', 'ok'],
    ['an empty state', reply([], '')],
    ['a 33 character state', reply([], 'x'.repeat(33))],
    ['an empty job id', reply([''])],
    ['a 65 character job id', reply(['a'.repeat(65)])],
    ['a numeric job id', reply([1])],
    ['more jobs than the bound', reply(ids(JOB_QUEUE_MAX_JOBS + 1))],
  ])('treats a status with %s as unknown state', (_name, status) => {
    expect(refusalOf(() => parseQueueStatus(status)).refusal).toBe('state')
    expect(queueReplyAccepted(status)).toBe(false)
  })

  // A repeated id names no single job, and counting it once would understate
  // the queue length that bounds `add`.
  it('treats a status that repeats a job id as unknown state', () => {
    expect(refusalOf(() => parseQueueStatus(reply(['1', '1']))).refusal).toBe(
      'state',
    )
    const repeated = reply(
      Array.from({ length: JOB_QUEUE_MAX_JOBS }, () => '1'),
    )
    expect(refusalOf(() => parseQueueStatus(repeated)).refusal).toBe('state')
  })
})
