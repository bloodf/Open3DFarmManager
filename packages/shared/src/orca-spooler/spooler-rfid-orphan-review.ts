// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// SPDX-License-Identifier: GPL-3.0-only
// Read-only adaptation of bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/rfid.py.
import { _ended, py_truthy, usage_orphan } from './spooler-usage-orphans'
import type {
  EndedRun,
  UsageOrphanInput,
  UsageRun,
} from './spooler-usage-orphans'

/** Classify the supplied snapshot without applying any of the source's effects. */
export function reviewOrphan(
  input: UsageOrphanInput,
):
  | { reason: 'no-active-run' }
  | { reason: 'missing-key'; key: string; missingUsage: boolean }
  | { reason: 'unknown-outcome'; run: EndedRun; missingUsage: boolean } {
  const intents = usage_orphan(input)
  const missingUsage = intents.some((intent) => intent.kind === 'notice')
  const error = intents.find((intent) => intent.kind === 'error')
  if (error?.kind === 'error')
    return { reason: 'missing-key', key: error.error.key, missingUsage }
  const finish = intents.find((intent) => intent.kind === 'finish')
  if (finish?.kind === 'finish')
    return { reason: 'unknown-outcome', run: finish.run, missingUsage }
  return { reason: 'no-active-run' }
}

export interface MissedJobSnapshot {
  devId: string
  info: {
    job: Record<string, string> & { name: string; file: string }
    printer: string
    result: string
    pct: unknown
    record?: unknown
  }
  done: readonly string[]
  /** Previously supplied job-file contents; no fetch is performed. */
  items: unknown
  trays: unknown
}

export function reviewMissed(
  input: MissedJobSnapshot,
):
  | { reason: 'already-done'; runId: string }
  | { reason: 'missing-usage'; runId: string }
  | { reason: 'review'; runId: string; run: EndedRun } {
  const { devId, info } = input
  const runId = `${devId}-${Object.values(info.job)
    .join('-')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 60)}`
  if (input.done.includes(runId)) return { reason: 'already-done', runId }
  if (!py_truthy(input.items)) return { reason: 'missing-usage', runId }
  const run: UsageRun = {
    id: runId,
    plan: null,
    file: input.items,
    job: info.job,
    trays: input.trays,
    late: true,
    record: info.record ?? null,
    name: (info.job.name || info.job.file || 'Print').slice(0, 80),
    pct: info.pct,
  }
  return {
    reason: 'review',
    runId,
    run: _ended(run, info.printer, info.result, info.pct, devId),
  }
}
