import {
  decodeReplayRecoveryRequest,
  ReplayRecoveryReply,
  type ReplayRecoveryReply as RecoveryReply,
} from '../../../farm-protocol/src/replay-recovery.ts'
import {
  recordReplayInspection,
  type CommandJournalHandle,
  type ReplayInspectionAuthority,
} from './command-journal.ts'
import type { QuiescentWriter } from './attempt-writer-registry.ts'

/** Inactive composition. Only the original guarded owner supplies a drain proof;
 * only the current trusted verifier supplies authority. Neither comes from wire.
 */
export function inspectReplayRecovery(input: {
  journal: CommandJournalHandle
  wire: unknown
  proof?: QuiescentWriter | undefined
  currentAuthority: () => ReplayInspectionAuthority | null
}): RecoveryReply | null {
  let request
  try {
    request = decodeReplayRecoveryRequest(input.wire)
  } catch {
    return null
  }
  if (request.t !== 'control.recovery-inspect') return null
  const receipt = recordReplayInspection({ ...input, request })
  const reply = ReplayRecoveryReply.safeParse({
    v: request.v,
    t: 'control.recovery-inspection-result',
    request_id: request.request_id,
    transport_id: request.transport_id,
    seq: request.seq,
    attempt: request.attempt,
    inspection_id: request.inspection_id,
    result: receipt
      ? { status: 'recorded', receipt }
      : { status: 'unavailable' },
  })
  return reply.success ? reply.data : null
}
