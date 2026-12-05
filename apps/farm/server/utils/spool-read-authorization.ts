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
