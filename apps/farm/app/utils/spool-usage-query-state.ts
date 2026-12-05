import { shallowRef } from 'vue'
import { usageReportHref } from './spool-features-format.ts'
import type { UsageGroupBy, UsagePeriod } from './spool-features-types.ts'

export interface UsageQuery {
  farmId: string
  groupBy: UsageGroupBy
  period: UsagePeriod
  filters: { printerId: string; spoolId: string; jobId: string }
}

export function usageQueryParams(query: UsageQuery): Record<string, string> {
  const params: Record<string, string> = {}
  if (query.filters.printerId) params.printerId = query.filters.printerId
  if (/^\d+$/.test(query.filters.spoolId))
    params.spoolId = query.filters.spoolId
  if (/^\d+$/.test(query.filters.jobId)) params.jobId = query.filters.jobId
  return params
}

export function usageReportParams(query: UsageQuery) {
  return {
    ...usageQueryParams(query),
    groupBy: query.groupBy,
    ...(query.groupBy === 'period' ? { period: query.period } : {}),
  }
}

export function appliedUsageExport(query: UsageQuery): string {
  const href = usageReportHref(query.farmId, query.groupBy, 'csv', query.period)
  const filters = new URLSearchParams(usageQueryParams(query)).toString()
  return filters ? `${href}&${filters}` : href
}

type Result<T> =
  | { kind: 'idle' | 'loading' | 'error' }
  | { kind: 'ready'; query: UsageQuery; data: T }

/** Metadata refreshes and result requests have independent lifetimes. */
export function createUsageQueryState<M, T>(options: {
  fetchMetadata: (farmId: string) => Promise<M>
  fetchUsage: (query: UsageQuery) => Promise<T>
}) {
  const metadata = shallowRef<M | null>(null)
  const result = shallowRef<Result<T>>({ kind: 'idle' })
  let metadataGeneration = 0
  let usageGeneration = 0

  function clear() {
    metadataGeneration++
    usageGeneration++
    metadata.value = null
    result.value = { kind: 'idle' }
  }

  function start(query: UsageQuery, current: () => boolean) {
    const snapshot = { ...query, filters: { ...query.filters } }
    const generation = ++usageGeneration
    result.value = { kind: 'loading' }
    const active = () => generation === usageGeneration && current()
    return async () => {
      if (!active()) return { kind: 'stale' } as const
      try {
        const data = await options.fetchUsage(snapshot)
        if (!active()) return { kind: 'stale' } as const
        result.value = { kind: 'ready', query: snapshot, data }
        return { kind: 'ready' } as const
      } catch (cause) {
        if (!active()) return { kind: 'stale' } as const
        result.value = { kind: 'error' }
        return { kind: 'error', cause } as const
      }
    }
  }

  async function apply(query: UsageQuery, current = () => true) {
    return start(query, current)()
  }

  async function refresh(query: UsageQuery, current = () => true) {
    const generation = ++metadataGeneration
    const run = start(query, current)
    const active = () => generation === metadataGeneration && current()
    try {
      const next = await options.fetchMetadata(query.farmId)
      if (!active()) return
      metadata.value = next
      const outcome = await run()
      if (outcome.kind === 'error') throw outcome.cause
    } catch (cause) {
      if (!active()) return
      // A metadata failure invalidates any result dependent on that metadata.
      usageGeneration++
      metadata.value = null
      result.value = { kind: 'error' }
      throw cause
    }
  }

  return { metadata, result, clear, apply, refresh }
}
