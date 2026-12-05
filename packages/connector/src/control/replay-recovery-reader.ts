import { canonicalize } from '../../../farm-protocol/src/canonical.ts'
import {
  decodeReplayRecoveryRequest,
  ReplayRecoveryReply,
  ReplayOutcomeEvidence,
  type ReplayRecoveryReply as RecoveryReply,
} from '../../../farm-protocol/src/replay-recovery.ts'
import {
  readCommandOutcome,
  readOriginalBrowserProvenance,
  readReplayInspection,
  type CommandJournalHandle,
} from './command-journal.ts'

/** Supplied by the caller's current verifier, never decoded from the request. */
export type RecoveryReadAuthority = Readonly<{
  account_id: string
  key_id: string
  browser_thumbprint: string
  origin: string
  farm_id: string
  agent_id: string
  assignment_id: string
  printer_key: string
  transport_id: string
  start_library_print: boolean
}>

/** Inactive read-only composition. The caller must obtain fresh verified authority. */
export function readReplayRecovery(input: {
  journal: CommandJournalHandle
  wire: unknown
  currentAuthority: () => RecoveryReadAuthority | null
}): RecoveryReply | null {
  let request
  try {
    request = decodeReplayRecoveryRequest(input.wire)
  } catch {
    return null
  }
  if (request.t !== 'control.recovery-read') return null
  const { request_id, transport_id, seq, attempt } = request
  const reply = (
    result: Extract<RecoveryReply, { t: 'control.recovery-result' }>['result'],
  ) =>
    ReplayRecoveryReply.parse({
      v: 1,
      t: 'control.recovery-result',
      request_id,
      transport_id,
      seq,
      attempt,
      result,
    })
  const unavailable = () => reply({ status: 'unavailable' })
  const authorized = () => {
    const authority = input.currentAuthority()
    if (
      !authority ||
      authority.start_library_print !== true ||
      authority.transport_id !== transport_id
    )
      return false
    return (
      [
        'account_id',
        'key_id',
        'browser_thumbprint',
        'origin',
        'farm_id',
        'agent_id',
        'assignment_id',
        'printer_key',
      ] as const
    ).every((field) => authority[field] === attempt[field])
  }
  try {
    if (!authorized()) return unavailable()
    const provenance = readOriginalBrowserProvenance(
      input.journal,
      attempt.cmd_id,
    )
    if (
      !authorized() ||
      !provenance ||
      canonicalize(provenance.attempt) !== canonicalize(attempt)
    )
      return unavailable()
    const outcome = readCommandOutcome(input.journal, attempt.cmd_id)
    if (
      !authorized() ||
      !outcome ||
      outcome.cmdId !== attempt.cmd_id ||
      outcome.assignmentId !== attempt.assignment_id ||
      outcome.farmId !== attempt.farm_id ||
      outcome.printerKey !== attempt.printer_key
    )
      return unavailable()
    const evidence = ReplayOutcomeEvidence.parse({
      outcome: outcome.status,
      claimed_at: outcome.claimedAt,
      finished_at: outcome.finishedAt,
    })
    const inspection = readReplayInspection(input.journal, attempt)
    if (!authorized()) return unavailable()
    return reply({ status: 'evidence', evidence, inspection })
  } catch {
    return unavailable()
  }
}
