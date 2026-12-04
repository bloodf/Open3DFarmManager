import { describe, expect, it } from 'vitest'
import { PrinterState } from '@open3dfarmmanager/farm-protocol'
import {
  HISTORY_MAX_PAGES,
  HISTORY_PAGE_SIZE,
  historyJobState,
  parseMoonrakerHistoryPage,
  readMoonrakerHistory,
} from '../../packages/connector/src/moonraker/history.ts'

const END = 1_700_000_000

const entry = (extra: Record<string, unknown> = {}) => ({
  filename: 'part.gcode',
  start_time: END - 600,
  end_time: END,
  status: 'completed',
  ...extra,
})

const parse = (...jobs: unknown[]) => parseMoonrakerHistoryPage({ jobs }).jobs

/** A request double that answers from a list of prepared results. */
function fakeClient(answer: (call: number) => unknown) {
  const calls: { method: string; params: object }[] = []
  return {
    calls,
    async request(method: string, params: object) {
      calls.push({ method, params })
      return answer(calls.length - 1)
    },
  }
}

const fullPage = (extra: Record<string, unknown> = {}) => ({
  jobs: Array.from({ length: HISTORY_PAGE_SIZE }, () => entry(extra)),
})

describe('history timestamps', () => {
  it.each([
    ['missing', undefined],
    ['null', null],
    ['zero', 0],
    ['negative', -1],
    ['text', String(END)],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
    ['beyond the millisecond range', 1e16],
    ['overflowing in milliseconds', Number.MAX_VALUE],
  ])('skips a job whose end time is %s', (_, end) => {
    expect(parse(entry({ end_time: end }))).toEqual([])
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['zero', 0],
    ['negative', -1],
    ['text', String(END)],
    ['beyond the millisecond range', 1e16],
    ['overflowing in milliseconds', Number.MAX_VALUE],
  ])('keeps a job but omits a start time that is %s', (_, start) => {
    const [job] = parse(entry({ start_time: start }))
    expect(job?.endedAt).toBe(END * 1000)
    expect(job).not.toHaveProperty('startedAt')
  })

  it('rounds fractional seconds to whole milliseconds', () => {
    const [job] = parse(
      entry({ start_time: END - 1.0004, end_time: END + 0.9996 }),
    )
    expect(job?.startedAt).toBe((END - 1) * 1000)
    expect(job?.endedAt).toBe((END + 1) * 1000)
  })

  it('projects only states the telemetry protocol accepts', () => {
    const jobs = parse(
      entry({ end_time: 1e16 }),
      entry({ end_time: Number.MAX_VALUE }),
      entry(),
    )
    expect(jobs).toHaveLength(1)
    for (const job of jobs)
      expect(
        PrinterState.safeParse(historyJobState('printer', job)).success,
      ).toBe(true)
  })
})

describe('history outcomes', () => {
  it.each([
    ['completed', 'completed'],
    ['cancelled', 'cancelled'],
    ['error', 'failed'],
    ['interrupted', 'failed'],
    ['klippy_shutdown', 'failed'],
    ['klippy_disconnect', 'failed'],
    ['server_exit', 'failed'],
  ])('maps status %s to %s', (status, outcome) => {
    expect(parse(entry({ status }))[0]?.outcome).toBe(outcome)
  })

  it.each([
    undefined,
    null,
    1,
    '',
    'in_progress',
    'paused',
    'Completed',
    'toString',
    '__proto__',
  ])('skips unknown status %s', (status) => {
    expect(parse(entry({ status }))).toEqual([])
  })

  it('rejects a response without a job list', () => {
    for (const result of [undefined, null, [], 'jobs', { jobs: {} }])
      expect(() => parseMoonrakerHistoryPage(result)).toThrow(
        'Invalid history response',
      )
  })

  it('reads no more than one page from an oversized answer', () => {
    const page = parseMoonrakerHistoryPage({
      jobs: Array.from({ length: HISTORY_PAGE_SIZE + 5 }, () => entry()),
    })
    expect(page.jobs).toHaveLength(HISTORY_PAGE_SIZE)
    expect(page.entries).toBe(HISTORY_PAGE_SIZE + 5)
  })
})

describe('history pagination', () => {
  it('asks for bounded newest-first pages since the given time', async () => {
    const client = fakeClient(() => fullPage())
    await readMoonrakerHistory(client, { sinceMs: 1999 })
    expect(client.calls).toEqual(
      Array.from({ length: HISTORY_MAX_PAGES }, (_, page) => ({
        method: 'server.history.list',
        params: {
          limit: HISTORY_PAGE_SIZE,
          start: page * HISTORY_PAGE_SIZE,
          since: 1,
          order: 'desc',
        },
      })),
    )
  })

  it('reads on past a full page with no usable job', async () => {
    const client = fakeClient((call) =>
      call === 0 ? fullPage({ status: 'in_progress' }) : { jobs: [entry()] },
    )
    const jobs = await readMoonrakerHistory(client, { sinceMs: 0 })
    expect(client.calls).toHaveLength(2)
    expect(jobs).toHaveLength(1)
  })

  it('stops at an empty page', async () => {
    const client = fakeClient(() => ({ jobs: [] }))
    expect(await readMoonrakerHistory(client, { sinceMs: 0 })).toEqual([])
    expect(client.calls).toHaveLength(1)
  })

  it('keeps a job that ended exactly at the lower bound', async () => {
    const client = fakeClient(() => ({
      jobs: [entry(), entry({ end_time: END - 0.001 })],
    }))
    const jobs = await readMoonrakerHistory(client, { sinceMs: END * 1000 })
    expect(jobs.map((job) => job.endedAt)).toEqual([END * 1000])
  })

  it('fails the whole read without retrying when a later page fails', async () => {
    const client = fakeClient((call) => {
      if (call === 0) return fullPage()
      throw Error('History unavailable')
    })
    await expect(readMoonrakerHistory(client, { sinceMs: 0 })).rejects.toThrow(
      'History unavailable',
    )
    expect(client.calls).toHaveLength(2)
  })
})
