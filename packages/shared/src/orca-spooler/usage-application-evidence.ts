// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/rfid.py
import { maybeApplied, type WriteFailure } from './spooler-waste.ts'

/** Caller-observed outcome, without issuing or retrying a write. */
export type UsageResponseEvidence =
  { kind: 'success' } | { kind: 'failure'; failure: WriteFailure }

export type UsageApplication = 'applied' | 'refused' | 'uncertain'

export function classifyUsageApplication(
  evidence: UsageResponseEvidence,
): UsageApplication {
  if (evidence.kind === 'success') return 'applied'
  return maybeApplied(evidence.failure) ? 'uncertain' : 'refused'
}

/** Error presentation branch selected by upstream _spoolman_error. */
export type SpoolmanErrorEvidence =
  | { kind: 'http'; status: number }
  | { kind: 'os' }
  | { kind: 'runtime'; message: string }
  | { kind: 'other' }

export type SpoolmanErrorDescription =
  | { kind: 'http'; status: number }
  | { kind: 'unreachable' }
  | { kind: 'refusal'; message: string }
  | { kind: 'unexpected' }

export function describeSpoolmanError(
  error: SpoolmanErrorEvidence,
): SpoolmanErrorDescription {
  switch (error.kind) {
    case 'http':
      return { kind: 'http', status: error.status }
    case 'os':
      return { kind: 'unreachable' }
    case 'runtime':
      return { kind: 'refusal', message: error.message }
    case 'other':
      return { kind: 'unexpected' }
  }
}
