// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod'
import type { ExpandedInventoryClock } from '../../../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import {
  ExpandedInventoryServiceSupportHint,
  encodeExpandedInventoryServiceChallenge,
  type ExpandedInventoryServiceStatement,
} from '../../../../packages/farm-protocol/src/expanded-inventory-service.ts'
import type { RtcAssignmentRef } from '../../../../packages/farm-protocol/src/rtc-assignment-set.ts'
import type {
  SignallingAuthority,
  SignallingScope,
} from '../services/signalling-coordinator.ts'
import type {
  SignallingClockSample,
  SignallingReadBudget,
} from '../services/signalling-clock.ts'
import { readSpoolReadKeyMetadata } from '../services/spool-read-key-metadata-runtime.ts'
import type { PostgresSignallingAuthorization } from '../storage/postgres-signalling-authorization.ts'
import {
  createInventoryServiceChallengeManager,
  type InventoryServiceAdmission,
  type VerifiedInventoryServiceProof,
} from './inventory-service-challenge-manager.ts'
import { createSpoolReadAttestationIssuer } from './spool-read-attestation-issuer.ts'
import type { loadSpoolReadPurposeKey } from './spool-read-purpose-key-loader.ts'

/**
 * Retained facts of one admitted v2 transport, supplied only by the Coordinator.
 * A carrier never reconstructs any of them from a peer frame or a selector.
 */
export interface InventoryIssuerTransport {
  readonly transportId: string
  readonly binding: InventoryServiceAdmission['binding']
  readonly scope: SignallingScope
  readonly authority: SignallingAuthority
  readonly budget: SignallingReadBudget
  readonly anchor: SignallingClockSample
  readonly deadline: number
  readonly deadlineMono: number
  readonly pins: string
  readonly inventorySupport: boolean
}

export type InventoryIssuanceOutcome =
  | Readonly<{ status: 'unavailable' }>
  | Readonly<{ status: 'challenge'; wire: string }>
  | Readonly<{
      status: 'observation'
      wire: string
      context: Readonly<{
        provenance: 'connector-assertion'
        statement: Readonly<ExpandedInventoryServiceStatement>
      }>
    }>

const unavailable: InventoryIssuanceOutcome = Object.freeze({
  status: 'unavailable' as const,
})

/** The one explicit dedicated purpose configuration shape. Anything else is off. */
const Purpose = z.strictObject({
  enabled: z.literal(true),
  keyConfig: z.unknown(),
  metadata: z.unknown(),
})

/** Same window as the service challenge. Bounded by the issuer's 30 s ceiling. */
const ROLE_OBSERVATION_MS = 10_000

/**
 * Mounts the qualified challenge manager and the attestation issuer for exactly
 * one admitted v2 transport, selected by one explicit browser inventory intent.
 *
 * A missing or disabled purpose configuration returns a closed carrier without
 * reading a key, creating a challenge or emitting a role wire, so the ordinary
 * read-only session is unaffected. An enabled configuration still never invents
 * authority: the assignment set comes from the dedicated SQL observation, the
 * role and signer source budget come from the issuer's final observation, and
 * the purpose key is loaded only by the existing purpose-key loader.
 */
export async function createInventoryIssuanceCarrier(input: {
  readonly purpose: unknown
  readonly reader: Pick<
    PostgresSignallingAuthorization,
    'observeInventoryIssuance'
  >
  readonly clock: ExpandedInventoryClock
  /** Parser compatibility hint only; it grants no support or authority. */
  readonly supportHint: unknown
  readonly transport: () => InventoryIssuerTransport | null
  /** A selector only. The admission uses the assignment the SQL read returns. */
  readonly selectedAssignment: RtcAssignmentRef
  readonly selectedServiceId?: string
  readonly roleObservationMs?: number
  readonly loadKey?: typeof loadSpoolReadPurposeKey
}): Promise<
  Readonly<{
    challenge(): Promise<InventoryIssuanceOutcome>
    proof(wire: unknown): Promise<InventoryIssuanceOutcome>
    close(): void
  }>
> {
  const closed = {
    challenge: async () => unavailable,
    proof: async () => unavailable,
    close: () => {},
  } as const
  try {
    input = {
      ...input,
      purpose: structuredClone(input.purpose),
      selectedAssignment: structuredClone(input.selectedAssignment),
      supportHint: structuredClone(input.supportHint),
    }
  } catch {
    return Object.freeze(closed)
  }
  // The bound Connector must have opted in on its own socket. Checked before any
  // key I/O, so a legacy Connector never causes a purpose-key read.
  if (!ExpandedInventoryServiceSupportHint.safeParse(input.supportHint).success)
    return Object.freeze(closed)
  // No key I/O, no challenge and no role wire unless explicitly enabled.
  const purpose = Purpose.safeParse(input.purpose)
  if (!purpose.success) return Object.freeze(closed)
  // Enrolled metadata currentness uses this transport's own clock, never a
  // second wall clock: a null sample yields NaN and fails closed.
  const selectedAssignment = structuredClone(input.selectedAssignment)
  const selectedServiceId = input.selectedServiceId
  const pin = await readSpoolReadKeyMetadata(purpose.data, {
    ...(input.loadKey ? { loadKey: input.loadKey } : {}),
    now: () => input.clock.sample()?.wall ?? Number.NaN,
  })
  if (pin.status !== 'available') return Object.freeze(closed)

  const observed = input.transport()
  if (!observed || !observed.inventorySupport) return Object.freeze(closed)
  const { binding, scope, authority, budget, anchor, deadline, deadlineMono } =
    observed
  const pins = observed.pins

  const observation = await input.reader.observeInventoryIssuance({
    scope,
    expectedBoundBinding: authority,
    selectedAssignment,
  })
  if (!observation.ok) return Object.freeze(closed)

  const admission: InventoryServiceAdmission = Object.freeze({
    binding,
    // The locked set is copied into the admission's own mutable array contract.
    assignments: [...observation.assignments],
    selectedAssignment: observation.selectedAssignment,
    scope,
    authority,
    budget,
    anchor,
    deadline,
    deadlineMono,
  })

  let open = true
  let challenged = false
  /**
   * The retained admission is returned only while the same transport object and
   * the same pins still hold and neither deadline has been shortened. Any
   * authority reduction invalidates expanded issuance without closing the
   * ordinary read-only session.
   */
  const current = (): InventoryServiceAdmission | null => {
    if (!open) return null
    const live = input.transport()
    if (!live || !live.inventorySupport) return null
    if (live.binding !== binding || live.pins !== pins) return null
    if (live.deadline < deadline || live.deadlineMono < deadlineMono)
      return null
    return admission
  }

  const manager = createInventoryServiceChallengeManager({
    current,
    clock: input.clock,
    supportHint: input.supportHint,
  })
  const issuer = createSpoolReadAttestationIssuer(
    {
      enabled: true,
      current,
      currentPin: () => pin.wire,
      keyConfig: purpose.data.keyConfig,
      roleObservationMs: input.roleObservationMs ?? ROLE_OBSERVATION_MS,
      clock: input.clock,
      reader: input.reader,
    },
    input.loadKey ? { loadKey: input.loadKey } : {},
  )

  return Object.freeze({
    /** At most one issuance challenge per admitted transport. No retry, no renewal. */
    async challenge(): Promise<InventoryIssuanceOutcome> {
      if (!open || challenged) return unavailable
      challenged = true
      const challenge = await manager.challenge()
      if (!challenge || !current()) return unavailable
      try {
        return Object.freeze({
          status: 'challenge' as const,
          wire: encodeExpandedInventoryServiceChallenge(challenge),
        })
      } catch {
        return unavailable
      }
    },
    /**
     * The manager consumes its challenge before parsing and before every await,
     * and the issuer consumes the verified token before storage and signing.
     * A refusal ends expanded issuance for this transport.
     */
    async proof(wire: unknown): Promise<InventoryIssuanceOutcome> {
      if (!open || !challenged) return unavailable
      let verified: VerifiedInventoryServiceProof | null = null
      try {
        verified = await manager.verify(wire)
        if (
          !verified ||
          (selectedServiceId !== undefined &&
            verified.statement.current_service_id !== selectedServiceId)
        )
          return unavailable
        const issued = await issuer.issue(verified)
        if (issued.status !== 'available' || !current()) return unavailable
        return Object.freeze({
          status: 'observation' as const,
          wire: issued.wire,
          context: Object.freeze({
            provenance: 'connector-assertion' as const,
            statement: Object.freeze(structuredClone(verified.statement)),
          }),
        })
      } catch {
        return unavailable
      } finally {
        // No second attempt: a refused or replayed proof closes this carrier.
        open = false
        manager.close()
      }
    },
    close(): void {
      open = false
      manager.close()
    },
  })
}
