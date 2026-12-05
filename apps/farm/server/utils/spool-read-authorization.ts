import type { RtcAssignmentRef } from '../../../../packages/farm-protocol/src/rtc-assignment-set.ts'
import type {
  SignallingAuthority,
  SignallingScope,
} from '../services/signalling-coordinator.ts'

/** Trusted server result, never a wire DTO or browser-provided permission.
 * Valid only for this session and the exact verified authority, before validUntil.
 * Reauthorization is required after context replacement or revocation.
 * This grants only projected current-row RFID suggestions and bounded page/search/
 * current-row reads. It grants no history, extras, writes or printer commands.
 */
export type SpoolReadAuthorizationDecision =
  | {
      ok: true
      permission: 'expanded-current-spool-read'
      scope: SignallingScope
      authority: SignallingAuthority
      observedAt: number
    }
  | { ok: false; reason: 'denied' }

/** Inactive trusted Coordinator inputs. Neither binding nor selector is browser authority. */
export interface InventoryServerObservationInput {
  scope: SignallingScope
  expectedBoundBinding: Omit<SignallingAuthority, 'validUntil'>
  selectedAssignment: RtcAssignmentRef
}

/** Current locked facts for a future verified service proof comparison. No service identity or permission is issued. */
export type InventoryServerObservationDecision =
  | {
      ok: true
      farmRole: 'operator' | 'admin' | 'owner'
      scope: SignallingScope
      /** Complete bound assignment set in the authoritative read order. */
      assignments: readonly RtcAssignmentRef[]
      selectedAssignment: InventoryServerObservationInput['selectedAssignment']
      authority: SignallingAuthority
      finalObservedAt: number
      aggregateAuthorityBudget: import('../services/signalling-clock.ts').SignallingReadBudget
    }
  | { ok: false; reason: 'denied' }
