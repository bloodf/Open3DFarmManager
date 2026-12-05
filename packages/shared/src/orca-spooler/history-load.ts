// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/stats.py
// Copyright (C) 2026 Dan J Moore, Heitor Ramon Ribeiro and Spooler contributors.
// See third_party/orca-ports/history-load for the upstream licence and notices.
import { historyEntry } from './history-entry'

/** The result of reading and decoding history.json with Python-compatible JSON semantics. */
export type HistoryLoadObservation =
  | { kind: 'decoded'; value: unknown }
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | { kind: 'unreadable' }

/** Describe the loader result and any storage action without performing I/O. */
export function historyLoad(observation: HistoryLoadObservation): {
  entries: Record<string, unknown>[]
  action: 'none' | 'keep-unreadable' | 'log-read-error'
} {
  if (observation.kind === 'invalid')
    return { entries: [], action: 'keep-unreadable' }
  if (observation.kind === 'unreadable')
    return { entries: [], action: 'log-read-error' }
  if (observation.kind === 'missing' || !Array.isArray(observation.value))
    return { entries: [], action: 'none' }

  return {
    entries: observation.value.flatMap((value: unknown) => {
      const entry = historyEntry(value)
      return entry === null ? [] : [entry]
    }),
    action: 'none',
  }
}
