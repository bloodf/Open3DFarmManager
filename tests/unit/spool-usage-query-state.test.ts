import { expect, test } from 'vitest'
import {
  appliedUsageExport,
  createUsageQueryState,
  usageQueryParams,
  usageReportParams,
} from '../../apps/farm/app/utils/spool-usage-query-state.ts'
import type { UsageQuery } from '../../apps/farm/app/utils/spool-usage-query-state.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function query(): UsageQuery {
  return {
    farmId: 'farm-a',
    groupBy: 'period',
    period: 'day',
    filters: { printerId: 'printer-a', spoolId: '12', jobId: '34' },
  }
}

const metadata = { printers: ['printer-a'], spools: [12], canWrite: true }

test('Apply during post-save metadata refresh preserves metadata and the newer result', async () => {
  const heldMetadata = deferred<typeof metadata>()
  const heldUsage = deferred<string[]>()
  const requests: UsageQuery[] = []
  const state = createUsageQueryState({
    fetchMetadata: () => heldMetadata.promise,
    fetchUsage: (snapshot) => {
      requests.push(snapshot)
      return heldUsage.promise
    },
  })
  const refresh = state.refresh(query())
  const applied = { ...query(), groupBy: 'printer' as const }
  const apply = state.apply(applied)
  expect(state.result.value).toEqual({ kind: 'loading' })
  heldMetadata.resolve(metadata)
  await refresh
  expect(state.metadata.value).toEqual(metadata)
  expect(requests).toEqual([applied])
  heldUsage.resolve(['printer-a: 3 g'])
  expect(await apply).toEqual({ kind: 'ready' })
  expect(state.result.value).toEqual({
    kind: 'ready',
    query: applied,
    data: ['printer-a: 3 g'],
  })
})

test('draft group, period and filters cannot change the result snapshot or exact CSV parameters', async () => {
  const held = deferred<string[]>()
  const draft = query()
  let sent: Record<string, string> = {}
  let listFilters: Record<string, string> = {}
  const state = createUsageQueryState({
    fetchMetadata: async () => metadata,
    fetchUsage: (snapshot) => {
      sent = usageReportParams(snapshot)
      listFilters = usageQueryParams(snapshot)
      return held.promise
    },
  })
  const apply = state.apply(draft)
  draft.groupBy = 'printer'
  draft.period = 'week'
  draft.filters.printerId = 'printer-b'
  draft.filters.spoolId = '56'
  draft.filters.jobId = '78'
  held.resolve(['2026-12-01: 3 g'])
  await apply
  expect(state.result.value).toEqual({
    kind: 'ready',
    query: query(),
    data: ['2026-12-01: 3 g'],
  })
  if (state.result.value.kind !== 'ready')
    throw new Error('Expected applied result')
  const href = appliedUsageExport(state.result.value.query)
  expect(href).toBe(
    '/api/farms/farm-a/spool-library/reports/usage?groupBy=period&format=csv&period=day&printerId=printer-a&spoolId=12&jobId=34',
  )
  const csv = Object.fromEntries(
    new URL(href, 'https://example.test').searchParams,
  )
  expect(csv).toEqual({ ...sent, format: 'csv' })
  expect(sent).toEqual({
    printerId: 'printer-a',
    spoolId: '12',
    jobId: '34',
    groupBy: 'period',
    period: 'day',
  })
  expect(listFilters).toEqual({
    printerId: 'printer-a',
    spoolId: '12',
    jobId: '34',
  })
})

test('non-period CSV and JSON omit period and reject the same invalid numeric filters', () => {
  const applied: UsageQuery = {
    ...query(),
    groupBy: 'job',
    filters: { printerId: '', spoolId: 'abc', jobId: '9' },
  }
  expect(usageReportParams(applied)).toEqual({ jobId: '9', groupBy: 'job' })
  expect(appliedUsageExport(applied)).toBe(
    '/api/farms/farm-a/spool-library/reports/usage?groupBy=job&format=csv&jobId=9',
  )
})

test('a superseded success cannot replace a newer failure or announce success', async () => {
  const first = deferred<string[]>()
  const second = deferred<string[]>()
  let calls = 0
  const state = createUsageQueryState({
    fetchMetadata: async () => metadata,
    fetchUsage: () => (++calls === 1 ? first.promise : second.promise),
  })
  const old = state.apply(query())
  const latest = state.apply(query())
  expect(state.result.value).toEqual({ kind: 'loading' })
  const failure = new Error('failed')
  second.reject(failure)
  expect(await latest).toEqual({ kind: 'error', cause: failure })
  expect(state.result.value).toEqual({ kind: 'error' })
  first.resolve(['stale'])
  expect(await old).toEqual({ kind: 'stale' })
  expect(state.result.value).toEqual({ kind: 'error' })
})

test('farm switch clears rows and metadata and suppresses held metadata and failed usage', async () => {
  const oldMetadata = deferred<typeof metadata>()
  const oldUsage = deferred<string[]>()
  let farm = 'farm-a'
  const state = createUsageQueryState({
    fetchMetadata: (id) =>
      id === 'farm-a'
        ? oldMetadata.promise
        : Promise.resolve({
            printers: ['printer-b'],
            spools: [56],
            canWrite: false,
          }),
    fetchUsage: (snapshot) =>
      snapshot.farmId === 'farm-a'
        ? oldUsage.promise
        : Promise.resolve(['farm-b rows']),
  })
  const refresh = state.refresh(query(), () => farm === 'farm-a')
  const apply = state.apply(query(), () => farm === 'farm-a')
  farm = 'farm-b'
  state.clear()
  expect(state.result.value).toEqual({ kind: 'idle' })
  expect(state.metadata.value).toBeNull()
  await state.refresh({ ...query(), farmId: farm })
  oldMetadata.resolve(metadata)
  oldUsage.reject(new Error('old failure'))
  await refresh
  expect(await apply).toEqual({ kind: 'stale' })
  expect(state.metadata.value).toEqual({
    printers: ['printer-b'],
    spools: [56],
    canWrite: false,
  })
  expect(state.result.value).toEqual({
    kind: 'ready',
    query: { ...query(), farmId: 'farm-b' },
    data: ['farm-b rows'],
  })
})

test('current metadata failure clears prior results and permissions', async () => {
  let fail = false
  const state = createUsageQueryState({
    fetchMetadata: async () => {
      if (fail) throw new Error('metadata failed')
      return metadata
    },
    fetchUsage: async () => ['rows'],
  })
  await state.refresh(query())
  fail = true
  await expect(state.refresh(query())).rejects.toThrow('metadata failed')
  expect(state.metadata.value).toBeNull()
  expect(state.result.value).toEqual({ kind: 'error' })
})
