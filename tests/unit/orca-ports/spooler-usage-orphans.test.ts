// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/rfid.py
// Literal parity fixtures: expected values were produced by running the pinned source functions
// under CPython with stubbed plugin globals. Synthetic values, no hardware captures.
import { describe, expect, test } from 'vitest'
import {
  _ended,
  apply_usage_store_intent,
  job_ident,
  same_job,
  usage_event,
  usage_orphan,
  UsageKeyError,
  type UsageIntent,
} from '../../../packages/shared/src/orca-spooler/spooler-usage-orphans.ts'

const NOTICE =
  'Q1 was removed during a print; its filament use could not be booked.'

function keyErrorOf(fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(UsageKeyError)
    return (error as UsageKeyError).key
  }
  throw new Error('expected a KeyError')
}

describe('job_ident', () => {
  test('falsy values become empty strings, keys keep source order', () => {
    const ident = job_ident({
      task_id: 0,
      subtask_id: '0',
      gcode_start_time: 1733300000,
      subtask_name: 'Benchy',
      gcode_file: null,
    })
    expect(ident).toEqual({
      task_id: '',
      subtask_id: '0',
      gcode_start_time: '1733300000',
      name: 'Benchy',
      file: '',
    })
    expect(Object.keys(ident)).toEqual([
      'task_id',
      'subtask_id',
      'gcode_start_time',
      'name',
      'file',
    ])
  })

  test('scalars stringify as Python str and extra keys are dropped', () => {
    expect(
      job_ident({
        task_id: true,
        subtask_id: 1e-5,
        gcode_start_time: 0.5,
        subtask_name: '',
        gcode_file: '/a.gcode',
        extra: 1,
      }),
    ).toEqual({
      task_id: 'True',
      subtask_id: '1e-05',
      gcode_start_time: '0.5',
      name: '',
      file: '/a.gcode',
    })
    expect(
      job_ident({ task_id: Number.NaN, subtask_id: 12345678901234567890n }),
    ).toEqual({
      task_id: 'nan',
      subtask_id: '12345678901234567890',
      gcode_start_time: '',
      name: '',
      file: '',
    })
  })

  test('empty containers are falsy; non-empty containers are refused', () => {
    expect(
      job_ident({ task_id: [], subtask_id: {}, gcode_start_time: false })
        .task_id,
    ).toBe('')
    expect(job_ident({ task_id: [1, 'x'], subtask_id: { a: true } })).toEqual({
      task_id: "[1, 'x']",
      subtask_id: "{'a': True}",
      gcode_start_time: '',
      name: '',
      file: '',
    })
  })
})

describe('same_job', () => {
  const a = {
    name: 'B',
    file: 'f',
    task_id: '7',
    subtask_id: '',
    gcode_start_time: '0',
  }

  test('ids compare only where both sides know them', () => {
    expect(
      same_job(a, {
        name: 'B',
        file: 'f',
        task_id: '7',
        subtask_id: '9',
        gcode_start_time: '100',
      }),
    ).toBe(true)
    expect(
      same_job(a, {
        name: 'B',
        file: 'f',
        task_id: '8',
        subtask_id: '9',
        gcode_start_time: '100',
      }),
    ).toBe(false)
  })

  test('name and file must match exactly', () => {
    expect(same_job(a, { ...a, file: 'g' })).toBe(false)
    expect(same_job(a, { ...a, name: 'b' })).toBe(false)
  })

  test('missing or empty records never match', () => {
    expect(same_job({}, a)).toBe(false)
    expect(same_job(a, null)).toBe(false)
    expect(same_job(undefined, a)).toBe(false)
  })

  test('an id key absent on both sides raises KeyError like the source', () => {
    expect(keyErrorOf(() => same_job({ x: 1 }, { y: 2, task_id: '' }))).toBe(
      'subtask_id',
    )
    expect(keyErrorOf(() => same_job({ x: 1 }, { y: 2 }))).toBe('task_id')
  })

  test('Python equality: True equals 1, and numeric 0 is a known id', () => {
    const blank = { subtask_id: '', gcode_start_time: '' }
    expect(
      same_job(
        { name: 'B', task_id: 1, ...blank },
        { name: 'B', task_id: true, ...blank },
      ),
    ).toBe(true)
    expect(
      same_job(
        { name: 'B', task_id: 0, ...blank },
        { name: 'B', task_id: '', ...blank },
      ),
    ).toBe(true)
    expect(
      same_job(
        { name: 'B', task_id: 0, subtask_id: '0', gcode_start_time: '0' },
        { name: 'B', task_id: 5, subtask_id: '', gcode_start_time: '' },
      ),
    ).toBe(false)
  })

  test('idents built from the same report match', () => {
    const report = {
      task_id: 11,
      subtask_id: 12,
      gcode_start_time: 0,
      subtask_name: 'Cube',
      gcode_file: 'c.3mf',
    }
    expect(
      same_job(
        job_ident(report),
        job_ident({ ...report, gcode_start_time: 99 }),
      ),
    ).toBe(true)
    expect(
      same_job(job_ident(report), job_ident({ ...report, subtask_id: 13 })),
    ).toBe(false)
  })
})

describe('_ended', () => {
  test('finished reads 100%; any other result keeps the given percentage', () => {
    expect(_ended({ id: 'r', pct: 40 }, 'P', 'finished', 40, 'p1')).toEqual({
      id: 'r',
      pct: 100,
      printer: 'P',
      printer_id: 'p1',
      result: 'finished',
    })
    expect(_ended({ id: 'r', pct: 40 }, 'P', 'cancelled', 40)).toEqual({
      id: 'r',
      pct: 40,
      printer: 'P',
      printer_id: '',
      result: 'cancelled',
    })
  })
})

describe('usage_orphan', () => {
  test('unknown use: warning notice, finish as unknown without dev id, then drop', () => {
    const intents = usage_orphan({
      devId: 'p1',
      name: 'Q1',
      record: false,
      activeRun: { id: 'r1', pct: 37, file: null, plan: null, job: {} },
    })
    expect(intents).toEqual<UsageIntent[]>([
      {
        kind: 'notice',
        level: 'warning',
        template:
          '{name} was removed during a print; its filament use could not be booked.',
        values: { name: 'Q1' },
      },
      {
        kind: 'finish',
        run: {
          id: 'r1',
          pct: 37,
          file: null,
          plan: null,
          job: {},
          printer: 'Q1',
          printer_id: 'p1',
          result: 'unknown',
          record: false,
        },
        devId: '',
      },
      { kind: 'store', op: 'drop_active_if_id', devId: 'p1', runId: 'r1' },
    ])
    const notice = intents[0] as Extract<UsageIntent, { kind: 'notice' }>
    expect(notice.template.replace('{name}', notice.values.name)).toBe(NOTICE)
  })

  test('a job file or plan, or record mode, suppresses the notice', () => {
    const withFile = usage_orphan({
      devId: 'p1',
      name: 'Q1',
      record: false,
      activeRun: { id: 'r1', pct: 37, file: [{ g: 1 }], plan: null },
    })
    expect(withFile.map((i) => i.kind)).toEqual(['finish', 'store'])
    const recorded = usage_orphan({
      devId: 'p1',
      name: 'Q1',
      record: true,
      activeRun: { id: 'r1', pct: 37 },
    })
    expect(recorded).toEqual([
      {
        kind: 'finish',
        run: {
          id: 'r1',
          pct: 37,
          printer: 'Q1',
          printer_id: 'p1',
          result: 'unknown',
          record: true,
        },
        devId: '',
      },
      { kind: 'store', op: 'drop_active_if_id', devId: 'p1', runId: 'r1' },
    ])
  })

  test('the unknown result keeps the saved percentage, never 100', () => {
    const [finish] = usage_orphan({
      devId: 'p1',
      name: 'Q1',
      record: true,
      activeRun: { id: 'r1', pct: 99 },
    })
    expect(finish).toMatchObject({
      kind: 'finish',
      run: { result: 'unknown', pct: 99 },
    })
  })

  test('no saved run, or an empty one, does nothing', () => {
    expect(
      usage_orphan({
        devId: 'p1',
        name: 'Q1',
        record: false,
        activeRun: undefined,
      }),
    ).toEqual([])
    expect(
      usage_orphan({ devId: 'p1', name: 'Q1', record: false, activeRun: {} }),
    ).toEqual([])
  })

  test('KeyError after earlier effects is kept as a trailing error intent', () => {
    const noPct = usage_orphan({
      devId: 'p1',
      name: 'Q1',
      record: false,
      activeRun: { id: 'r1' },
    })
    expect(noPct.map((i) => i.kind)).toEqual(['notice', 'error'])
    expect(
      (noPct[1] as Extract<UsageIntent, { kind: 'error' }>).error.key,
    ).toBe('pct')
    const noId = usage_orphan({
      devId: 'p1',
      name: 'Q1',
      record: false,
      activeRun: { pct: 5, plan: { x: 1 } },
    })
    expect(noId.map((i) => i.kind)).toEqual(['finish', 'error'])
    expect((noId[1] as Extract<UsageIntent, { kind: 'error' }>).error.key).toBe(
      'id',
    )
  })
})

describe('apply_usage_store_intent', () => {
  const drop = {
    kind: 'store',
    op: 'drop_active_if_id',
    devId: 'p1',
    runId: 'r1',
  } as const

  test('drops only the run it finished and keeps the rest', () => {
    const store = {
      active: { p1: { id: 'r1' }, p2: { id: 'r2' } },
      last: { p1: { name: 'x' } },
      done: [],
    }
    const next = apply_usage_store_intent(store, drop)
    expect(next).toEqual({
      active: { p2: { id: 'r2' } },
      last: { p1: { name: 'x' } },
      done: [],
    })
    expect(store.active).toHaveProperty('p1')
  })

  test('a newer run saved meanwhile is not dropped', () => {
    const store = { active: { p1: { id: 'r2' } }, last: {} }
    expect(apply_usage_store_intent(store, drop)).toBe(store)
    expect(apply_usage_store_intent({ active: {}, last: {} }, drop)).toEqual({
      active: {},
      last: {},
    })
  })

  test('a null run id against an absent entry raises KeyError on pop', () => {
    expect(
      keyErrorOf(() =>
        apply_usage_store_intent(
          { active: {}, last: {} },
          { ...drop, runId: null },
        ),
      ),
    ).toBe('p1')
    expect(
      apply_usage_store_intent(
        { active: { p1: null }, last: {} },
        { ...drop, runId: null },
      ),
    ).toEqual({ active: {}, last: {} })
  })

  test('set writes the named bucket', () => {
    const next = apply_usage_store_intent(
      { active: {}, last: {} },
      {
        kind: 'store',
        op: 'set',
        bucket: 'last',
        devId: 'p1',
        value: { name: 'n' },
      },
    )
    expect(next).toEqual({ active: {}, last: { p1: { name: 'n' } } })
  })
})

describe('usage_event', () => {
  test('routes each kind in source order', () => {
    expect(usage_event('start', 'p1', { id: 'r9' })).toEqual([
      {
        kind: 'store',
        op: 'set',
        bucket: 'active',
        devId: 'p1',
        value: { id: 'r9' },
      },
      { kind: 'spawn', task: 'job_fetch', devId: 'p1', runId: 'r9' },
    ])
    expect(usage_event('save', 'p1', { id: 'r9' })).toEqual([
      {
        kind: 'store',
        op: 'set',
        bucket: 'active',
        devId: 'p1',
        value: { id: 'r9' },
      },
    ])
    expect(usage_event('fetch', 'p1', { id: 'r9' })).toEqual([
      { kind: 'spawn', task: 'job_fetch', devId: 'p1', runId: 'r9' },
    ])
    expect(usage_event('last', 'p1', { name: 'n' })).toEqual([
      {
        kind: 'store',
        op: 'set',
        bucket: 'last',
        devId: 'p1',
        value: { name: 'n' },
      },
    ])
    expect(usage_event('end', 'p1', { id: 'r9' })).toEqual([
      { kind: 'spawn', task: 'end', devId: 'p1', run: { id: 'r9' } },
    ])
    expect(usage_event('missed', 'p1', { job: 1 })).toEqual([
      { kind: 'spawn', task: 'missed', devId: 'p1', info: { job: 1 } },
    ])
  })

  test('unknown kinds do nothing', () => {
    expect(usage_event('other', 'p1', {})).toEqual([])
    expect(usage_event('START', 'p1', { id: 'r9' })).toEqual([])
  })

  test('start without an id stores first, then reports KeyError', () => {
    const intents = usage_event('start', 'p1', {})
    expect(intents.map((i) => i.kind)).toEqual(['store', 'error'])
    expect(
      (intents[1] as Extract<UsageIntent, { kind: 'error' }>).error.key,
    ).toBe('id')
  })
})
