import { expect, test, vi } from 'vitest'
import {
  appliedUsageExport,
  createUsageQueryState,
  usageQueryParams,
  usageReportParams,
} from '../../apps/farm/app/utils/spool-usage-query-state.ts'
import type { UsageQuery } from '../../apps/farm/app/utils/spool-usage-query-state.ts'

function query(spoolId = '12', jobId = '34'): UsageQuery {
  return {
    farmId: 'farm-a',
    groupBy: 'period',
    period: 'day',
    filters: { printerId: '', spoolId, jobId },
  }
}

const message =
  'Informe um ID inteiro entre 1 e 9007199254740991 ou deixe em branco.'

test.each([
  ['', '', {}],
  ['1', '9007199254740991', { spoolId: '1', jobId: '9007199254740991' }],
  ['0002', '42', { spoolId: '0002', jobId: '42' }],
])(
  'valid filters %j / %j reach list, report and CSV unchanged',
  async (spoolId, jobId, expected) => {
    const fetchUsage = vi.fn(async (snapshot: UsageQuery) => ({
      list: usageQueryParams(snapshot),
      report: usageReportParams(snapshot),
    }))
    const state = createUsageQueryState({
      fetchMetadata: async () => null,
      fetchUsage,
    })
    expect(await state.apply(query(spoolId, jobId))).toEqual({ kind: 'ready' })
    expect(fetchUsage).toHaveBeenCalledTimes(1)
    expect(state.filterErrors.value).toEqual({ spoolId: '', jobId: '' })
    expect(state.result.value).toEqual({
      kind: 'ready',
      query: query(spoolId, jobId),
      data: {
        list: expected,
        report: { ...expected, groupBy: 'period', period: 'day' },
      },
    })
    expect(
      Object.fromEntries(
        new URL(
          appliedUsageExport(query(spoolId, jobId)),
          'https://example.test',
        ).searchParams,
      ),
    ).toEqual({
      ...expected,
      groupBy: 'period',
      period: 'day',
      format: 'csv',
    })
  },
)

test.each([
  'abc',
  '-1',
  '0',
  '9007199254740992',
  '9999999999999999',
  '00000000000000001',
  '1.5',
  '1e2',
  ' ',
])(
  'invalid filter %j preserves applied rows, labels and CSV without fetching',
  async (invalid) => {
    const fetchUsage = vi.fn(async () => ['3 g'])
    const state = createUsageQueryState({
      fetchMetadata: async () => null,
      fetchUsage,
    })
    await state.apply(query())
    const applied = state.result.value
    const csv = appliedUsageExport(query())
    for (const field of ['spoolId', 'jobId'] as const) {
      const draft = query()
      draft.groupBy = 'printer'
      draft.period = 'week'
      draft.filters[field] = invalid
      expect(await state.apply(draft)).toEqual({ kind: 'invalid' })
      expect(state.filterErrors.value).toEqual({
        spoolId: field === 'spoolId' ? message : '',
        jobId: field === 'jobId' ? message : '',
      })
      expect(fetchUsage).toHaveBeenCalledTimes(1)
      expect(state.result.value).toBe(applied)
      if (state.result.value.kind !== 'ready')
        throw new Error('Expected applied report')
      expect(appliedUsageExport(state.result.value.query)).toBe(csv)
    }
    expect(csv).toBe(
      '/api/farms/farm-a/spool-library/reports/usage?groupBy=period&format=csv&period=day&spoolId=12&jobId=34',
    )
  },
)

test('invalid Apply does not supersede a deferred valid request; clear removes errors and farm scope', async () => {
  let resolve!: (rows: string[]) => void
  const pending = new Promise<string[]>((done) => {
    resolve = done
  })
  const fetchUsage = vi.fn(() => pending)
  const state = createUsageQueryState({
    fetchMetadata: async () => null,
    fetchUsage,
  })
  const draft = query()
  const valid = state.apply(draft)
  draft.filters.jobId = 'invalid'
  expect(await state.apply(draft)).toEqual({ kind: 'invalid' })
  expect(state.result.value).toEqual({ kind: 'loading' })
  expect(fetchUsage).toHaveBeenCalledTimes(1)
  resolve(['3 g'])
  expect(await valid).toEqual({ kind: 'ready' })
  expect(state.result.value).toEqual({
    kind: 'ready',
    query: query(),
    data: ['3 g'],
  })
  expect(state.filterErrors.value.jobId).toBe(message)
  state.clear()
  expect(state.filterErrors.value).toEqual({ spoolId: '', jobId: '' })
  expect(state.result.value).toEqual({ kind: 'idle' })
  expect(await state.apply({ ...query('', ''), farmId: 'farm-b' })).toEqual({
    kind: 'ready',
  })
  expect(fetchUsage).toHaveBeenLastCalledWith({
    ...query('', ''),
    farmId: 'farm-b',
  })
})

test('invalid refresh cannot broaden a request, and corrected Apply clears both errors', async () => {
  const fetchMetadata = vi.fn(async () => null)
  const fetchUsage = vi.fn(async () => ['3 g'])
  const state = createUsageQueryState({ fetchMetadata, fetchUsage })
  await state.refresh(query('0', 'invalid'))
  expect(fetchMetadata).not.toHaveBeenCalled()
  expect(fetchUsage).not.toHaveBeenCalled()
  expect(state.filterErrors.value).toEqual({ spoolId: message, jobId: message })
  expect(state.result.value).toEqual({ kind: 'idle' })
  expect(await state.apply(query('', ''))).toEqual({ kind: 'ready' })
  expect(state.filterErrors.value).toEqual({ spoolId: '', jobId: '' })
})
