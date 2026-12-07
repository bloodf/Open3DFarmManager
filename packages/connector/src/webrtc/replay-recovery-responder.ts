import {
  decodeReplayRecoveryRequest,
  encodeReplayRecoveryReply,
} from '../../../farm-protocol/src/replay-recovery.ts'
import type { PauseCapabilityHandle } from '../auth/pause-capability.ts'
import type { QuiescentWriter } from '../control/attempt-writer-registry.ts'
import type {
  CommandJournalHandle,
  ReplayInspectionAuthority,
} from '../control/command-journal.ts'
import { inspectReplayRecovery } from '../control/replay-recovery-inspection.ts'
import {
  readReplayRecovery,
  type RecoveryReadAuthority,
} from '../control/replay-recovery-reader.ts'

/**
 * The responder owns no authority of its own. It decodes the approved strict
 * 4 KiB request, asks the real compositions, and encodes the bounded reply.
 * It never opens a SQLite descriptor, never signs or fabricates a provider,
 * never dispatches a command, and never infers authority from an
 * acknowledgement or a parsed field.
 */
export type ReplayRecoveryResponderDependencies = Readonly<{
  /** The runtime's own journal handle. */
  journal: CommandJournalHandle
  /** Current admitted capability of one transport, re-inspected per frame. */
  admittedHandle: (transportId: string) => PauseCapabilityHandle | undefined
  /**
   * Optional real per-attempt drain proof from the guarded owner. Absent keeps
   * inspection unavailable; the responder never registers or fabricates one.
   */
  proofFor?: (cmdId: string) => QuiescentWriter | undefined
}>

export type ReplayRecoveryResponder = Readonly<{
  /** The bounded reply wire, or `undefined` to stay silent on this channel. */
  receive: (wire: unknown) => string | undefined
}>

export function createReplayRecoveryResponder(
  dependencies: ReplayRecoveryResponderDependencies,
  transportId: string,
): ReplayRecoveryResponder {
  const { journal, admittedHandle } = dependencies
  // Only the verified snapshot of the capability admitted for this transport.
  const current = () => admittedHandle(transportId)?.current
  const principal = (capability: NonNullable<ReturnType<typeof current>>) => ({
    account_id: capability.account_id,
    key_id: capability.key_id,
    browser_thumbprint: capability.browser_thumbprint,
    // The capability's own origin claim, never the session binding origin.
    origin: capability.origin,
    farm_id: capability.farm_id,
    agent_id: capability.agent_id,
    assignment_id: capability.assignment_id,
    printer_key: capability.printer_key,
    transport_id: capability.transport_id,
  })
  const readAuthority = (): RecoveryReadAuthority | null => {
    const capability = current()
    return capability
      ? {
          ...principal(capability),
          start_library_print: capability.actions.includes(
            'start_library_print',
          ),
        }
      : null
  }
  const inspectionAuthority = (): ReplayInspectionAuthority | null => {
    const capability = current()
    return capability
      ? {
          ...principal(capability),
          role: capability.role,
          clear_hold: capability.actions.includes('clear_hold'),
          issued_at: capability.issued_at,
          expires_at: capability.expires_at,
        }
      : null
  }
  return Object.freeze({
    receive(wire: unknown): string | undefined {
      if (typeof wire !== 'string') return undefined
      let request
      try {
        request = decodeReplayRecoveryRequest(wire)
      } catch {
        // Undecodable, oversized or non-recovery frames stay silent.
        return undefined
      }
      try {
        const reply =
          request.t === 'control.recovery-read'
            ? readReplayRecovery({
                journal,
                wire,
                currentAuthority: readAuthority,
              })
            : inspectReplayRecovery({
                journal,
                wire,
                ...(dependencies.proofFor
                  ? { proof: dependencies.proofFor(request.attempt.cmd_id) }
                  : {}),
                currentAuthority: inspectionAuthority,
              })
        // A composition that returns nothing stays silent; a refusal is
        // already an `unavailable` reply and never closes the channel.
        return reply ? encodeReplayRecoveryReply(reply) : undefined
      } catch {
        return undefined
      }
    },
  })
}
