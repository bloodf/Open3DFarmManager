// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import {
  HISTORY_MAX_ITEMS,
  HISTORY_PAGE,
  readDetailHistory,
  readDetailTotals,
} from '../../packages/connector/src/moonraker/control-history.ts'
import { PrinterDetailStreamQueryResponse } from '../../packages/farm-protocol/src/printer-detail.ts'

const signal = new AbortController().signal

const entry = (index: number, extra: Record<string, unknown> = {}) => ({
  job_id: String(index),
  filename: `f${index}.gcode`,
  status: 'completed',
  start_time: 1_700_000_000,
  total_duration: 60,
  ...extra,
})

/** In-process fake of `server.history.list` over `total` stored jobs. */
function paged(total: number, count: unknown = total) {
  const starts: number[] = []
  const request = async (_method: string, params?: object) => {
    const { start, limit } = params as { start: number; limit: number }
    starts.push(start)
    const length = Math.max(0, Math.min(limit, total - start))
    return {
      count,
      jobs: Array.from({ length }, (_, i) => entry(start + i)),
    }
  }
  return { starts, request }
}

const wire = (kind: 'history' | 'totals', data: unknown) =>
  PrinterDetailStreamQueryResponse.safeParse({
    v: 1,
    t: 'query.response',
    printerKey: 'printer-a',
    requestId: 'q',
    kind,
    data,
  }).success

describe('history paging cancellation', () => {
  it.each([
    ['the only page', 3],
    ['the page that reaches the cap', HISTORY_MAX_ITEMS],
  ])('rejects when aborted while %s is in flight', async (_label, total) => {
    const controller = new AbortController()
    const fake = paged(total)
    const lastStart = Math.max(0, total - HISTORY_PAGE)
    const request = async (method: string, params?: object) => {
      const reply = await fake.request(method, params)
      if ((params as { start: number }).start >= lastStart) controller.abort()
      return reply
    }
    await expect(
      readDetailHistory(request, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('asks for no further page once aborted', async () => {
    const controller = new AbortController()
    const fake = paged(1000)
    const request = async (method: string, params?: object) => {
      controller.abort()
      return fake.request(method, params)
    }
    await expect(
      readDetailHistory(request, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(fake.starts).toEqual([0])
  })
})

describe('history paging with malformed evidence', () => {
  it.each([
    ['no reply body', undefined],
    ['a null reply', null],
    ['an array reply', []],
    ['no job list', { count: 0 }],
    ['a null job list', { count: 0, jobs: null }],
    ['a keyed job list', { count: 1, jobs: { 0: entry(0) } }],
  ])('rejects %s instead of reporting no jobs', async (_label, reply) => {
    await expect(readDetailHistory(async () => reply, signal)).rejects.toThrow()
  })

  it('rejects a malformed later page without retrying it', async () => {
    const fake = paged(1000)
    const request = async (method: string, params?: object) => {
      const reply = await fake.request(method, params)
      return (params as { start: number }).start === 0 ? reply : {}
    }
    await expect(readDetailHistory(request, signal)).rejects.toThrow()
    expect(fake.starts).toEqual([0, HISTORY_PAGE])
  })

  it('propagates a failed later page without a partial result or retry', async () => {
    const fake = paged(1000)
    const failure = new Error('page failed')
    const request = async (method: string, params?: object) => {
      const reply = await fake.request(method, params)
      if ((params as { start: number }).start > 0) throw failure
      return reply
    }
    await expect(readDetailHistory(request, signal)).rejects.toBe(failure)
    expect(fake.starts).toEqual([0, HISTORY_PAGE])
  })

  it('accepts an empty job list as an empty history', async () => {
    const fake = paged(0)
    expect(await readDetailHistory(fake.request, signal)).toEqual([])
    expect(fake.starts).toEqual([0])
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty text', ''],
    ['text', '64'],
    ['false', false],
    ['an array', []],
    ['zero', 0],
    ['negative', -1],
    ['below what was received', 10],
    ['fractional', 63.5],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
  ])(
    'does not truncate on a count that is %s',
    async (_label, malformedCount) => {
      // `paged` defaults an undefined count, so build the missing case by hand.
      const fake = paged(100)
      const request = async (method: string, params?: object) => ({
        ...(await fake.request(method, params)),
        count: malformedCount,
      })
      expect(await readDetailHistory(request, signal)).toHaveLength(100)
      expect(fake.starts).toEqual([0, HISTORY_PAGE])
    },
  )

  it('stops after a full page when the count matches what was read', async () => {
    const fake = paged(HISTORY_PAGE * 2)
    expect(await readDetailHistory(fake.request, signal)).toHaveLength(
      HISTORY_PAGE * 2,
    )
    expect(fake.starts).toEqual([0, HISTORY_PAGE])
  })

  it('keeps the caps when every page is oversized', async () => {
    const starts: number[] = []
    const request = async (_method: string, params?: object) => {
      const { start } = params as { start: number }
      starts.push(start)
      return {
        count: Number.POSITIVE_INFINITY,
        jobs: Array.from({ length: 1000 }, (_, i) => entry(start + i)),
      }
    }
    const jobs = await readDetailHistory(request, signal)
    expect(jobs.map(({ id }) => id)).toEqual(
      Array.from({ length: HISTORY_MAX_ITEMS }, (_, i) => String(i)),
    )
    expect(starts).toEqual([0, 64, 128, 192])
  })
})

describe('history entry boundaries', () => {
  const read = (jobs: unknown[]) =>
    readDetailHistory(async () => ({ count: jobs.length, jobs }), signal)

  it('bounds and sanitizes identifiers', async () => {
    const jobs = await read([
      entry(0, {
        job_id: 'i'.repeat(1000),
        filename: `a\u0000\u001f\u007f\u009f${'n'.repeat(1000)}`,
        status: `${'s'.repeat(127)}\u{1F600}`,
      }),
      entry(1, { job_id: '\ud800x\n', filename: 'b\udc00.gcode' }),
    ])
    expect(jobs[0]).toMatchObject({
      id: 'i'.repeat(128),
      file: `a${'n'.repeat(507)}`,
      state: `${'s'.repeat(127)}�`,
    })
    expect(jobs[1]).toMatchObject({ id: '�x', file: 'b�.gcode' })
    expect(wire('history', jobs)).toBe(true)
  })

  it('drops entries whose identifiers are not usable text', async () => {
    expect(
      await read([
        null,
        'job',
        [],
        entry(0, { job_id: 7 }),
        entry(1, { filename: ['x.gcode'] }),
        entry(2, { status: '\u0000\n' }),
      ]),
    ).toEqual([])
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['numeric text', '1700000000'],
    ['true', true],
    ['an array', [1_700_000_000]],
    ['negative', -5],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
    ['overflowing in milliseconds', Number.MAX_VALUE],
  ])(
    'reports an unknown start for a start time that is %s',
    async (_label, value) => {
      const jobs = await read([entry(0, { start_time: value })])
      expect(jobs[0]?.startedAtMs).toBe(0)
      expect(wire('history', jobs)).toBe(true)
    },
  )

  it('keeps nonfinite durations finite and huge times within bounds', async () => {
    const jobs = await read([
      entry(0, { total_duration: Number.NaN }),
      entry(1, { total_duration: Number.POSITIVE_INFINITY }),
      entry(2, { start_time: 1e20, total_duration: 1e30 }),
    ])
    expect(jobs.map((job) => job.durationSeconds)).toEqual([
      0,
      0,
      Number.MAX_SAFE_INTEGER,
    ])
    expect(jobs[2]?.startedAtMs).toBe(Number.MAX_SAFE_INTEGER)
    expect(wire('history', jobs)).toBe(true)
  })
})

describe('history totals boundaries', () => {
  const read = (job_totals: Record<string, unknown>) =>
    readDetailTotals(async () => ({ job_totals }))

  it('stays finite and wire-valid on nonfinite totals', async () => {
    const totals = await read({
      total_jobs: Number.NaN,
      total_print_time: Number.POSITIVE_INFINITY,
      total_filament_used: Number.NEGATIVE_INFINITY,
      longest_job: Number.POSITIVE_INFINITY,
    })
    expect(totals).not.toHaveProperty('longestJobSeconds')
    expect(wire('totals', totals)).toBe(true)
  })

  it.each([
    ['numeric text', '600'],
    ['true', true],
    ['an array', [600]],
    ['NaN', Number.NaN],
    ['zero', 0],
    ['negative', -600],
  ])('omits a longest job that is %s', async (_label, value) => {
    expect(await read({ longest_job: value })).not.toHaveProperty(
      'longestJobSeconds',
    )
  })

  it('propagates a failed totals request', async () => {
    const failure = new Error('totals failed')
    await expect(
      readDetailTotals(async () => {
        throw failure
      }),
    ).rejects.toBe(failure)
  })
})
