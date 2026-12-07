// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomBytes, randomUUID } from 'node:crypto'
import { canonicalize } from '../../../../packages/farm-protocol/src/canonical.ts'
import { base64url } from '../../../../packages/farm-protocol/src/encoding.ts'
import {
  expandedInventoryBindingDigest,
  type ExpandedInventoryClock,
} from '../../../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import {
  ExpandedInventoryServiceSupportHint,
  ExpandedInventoryServiceChallenge,
  decodeExpandedInventoryServiceProof,
  verifyExpandedInventoryServiceProof,
  type ExpandedInventoryServiceContext,
  type ExpandedInventoryServiceStatement,
} from '../../../../packages/farm-protocol/src/expanded-inventory-service.ts'
import type {
  SignallingAuthority,
  SignallingScope,
} from '../services/signalling-coordinator.ts'
import {
  signallingRemaining,
  type SignallingClockSample,
  type SignallingReadBudget,
} from '../services/signalling-clock.ts'

/** Server-owned admitted transport facts. Never construct this from browser selectors. */
export interface InventoryServiceAdmission {
  binding: ExpandedInventoryServiceContext['binding']
  assignments: ExpandedInventoryServiceContext['assignments']
  selectedAssignment: ExpandedInventoryServiceContext['assignments'][number]
  scope: SignallingScope
  authority: SignallingAuthority
  budget: SignallingReadBudget
  anchor: SignallingClockSample
  deadline: number
  deadlineMono: number
}
const proofBrand: unique symbol = Symbol('verified inventory service')
export interface VerifiedInventoryServiceProof {
  readonly [proofBrand]: true
  readonly statement: Readonly<ExpandedInventoryServiceStatement>
  isCurrent(): boolean
}
const proofs = new WeakMap<VerifiedInventoryServiceProof, () => boolean>()
/** Consumes even an expired token. A structural copy can never authorize issuance. */
export function consumeInventoryServiceProof(
  proof: VerifiedInventoryServiceProof,
): Readonly<ExpandedInventoryServiceStatement> | null {
  const consume = proofs.get(proof)
  proofs.delete(proof)
  return consume?.() ? proof.statement : null
}

/** Inactive seam: one instance per admitted context, with no route or carrier. */
export function createInventoryServiceChallengeManager(input: {
  current: () => InventoryServiceAdmission | null
  clock: ExpandedInventoryClock
  supportHint?: unknown
}) {
  const admitted = input.current()
  const snapshot = admitted ? canonicalize(admitted) : ''
  let closed = false,
    count = 0,
    busy = false
  let pending: ExpandedInventoryServiceChallenge | null = null
  let pendingDeadlineMono = 0
  let last = admitted ? { ...admitted.anchor } : undefined
  const current = (): InventoryServiceAdmission | null => {
    try {
      const c = input.current(),
        now = input.clock.sample()
      if (
        closed ||
        !admitted ||
        c !== admitted ||
        canonicalize(c) !== snapshot ||
        !now ||
        !last ||
        now.wall < last.wall ||
        now.monotonic < last.monotonic
      )
        throw Error('Stale context')
      signallingRemaining({
        anchor: c.anchor,
        now,
        authorization: c.budget,
        previousDeadline: c.deadlineMono,
      })
      if (
        now.wall >=
          Math.min(
            c.deadline,
            c.binding.expires_at,
            c.budget.validUntil,
            c.authority.validUntil,
          ) ||
        now.monotonic >= c.deadlineMono
      )
        throw Error('Expired context')
      const b = c.binding,
        a = c.authority,
        s = c.scope
      if (
        b.v !== 2 ||
        b.farm_id !== s.farmId ||
        b.agent_id !== s.agentId ||
        b.key_id !== s.keyId ||
        b.issued_at > c.budget.observedAt ||
        c.budget.observedAt > now.wall ||
        canonicalize(a.browser_public_key) !==
          canonicalize(b.browser_public_key) ||
        Object.entries(a).some(
          ([key, value]) =>
            key !== 'validUntil' &&
            key !== 'browser_public_key' &&
            Reflect.get(b, key) !== value,
        ) ||
        !c.assignments.some(
          (ref) =>
            canonicalize(ref) === canonicalize(c.selectedAssignment) &&
            ref.agentId === b.agent_id,
        )
      )
        throw Error('Admission mismatch')
      last = { ...now }
      return c
    } catch {
      closed = true
      pending = null
      return null
    }
  }
  return {
    async challenge(): Promise<Readonly<ExpandedInventoryServiceChallenge> | null> {
      if (
        !ExpandedInventoryServiceSupportHint.safeParse(input.supportHint)
          .success ||
        busy ||
        pending ||
        count >= 4
      )
        return null
      busy = true
      try {
        const c = current(),
          sampled = input.clock.sample()
        if (!c || !sampled) return null
        const now = { ...sampled }
        count++
        const binding_digest = await expandedInventoryBindingDigest(c.binding)
        if (!current()) return null
        const issued_at = c.budget.observedAt
        const expires_at = Math.floor(
          Math.min(
            issued_at + 10_000,
            c.binding.expires_at,
            c.deadline,
            c.budget.validUntil,
            c.authority.validUntil,
            now.wall + c.deadlineMono - now.monotonic,
            now.wall + c.budget.monotonicDeadline - now.monotonic,
          ),
        )
        const end = input.clock.sample()
        pendingDeadlineMono = now.monotonic + expires_at - now.wall
        if (
          !end ||
          !current() ||
          expires_at <= end.wall ||
          end.monotonic >= pendingDeadlineMono
        )
          return null
        pending = Object.freeze(
          ExpandedInventoryServiceChallenge.parse({
            v: 1,
            purpose: 'expanded-inventory-current-service',
            binding_digest,
            transport_id: c.binding.transport_id,
            farm_id: c.binding.farm_id,
            agent_id: c.binding.agent_id,
            credential_jti: c.binding.credential_jti,
            connector_fingerprint: c.binding.connector_fingerprint,
            assignment_id: c.selectedAssignment.assignmentId,
            printer_key: c.selectedAssignment.printerKey,
            challenge_id: randomUUID(),
            nonce: base64url(randomBytes(32)),
            issued_at,
            expires_at,
          }),
        )
        return pending
      } catch {
        return null
      } finally {
        busy = false
      }
    },
    async verify(wire: unknown): Promise<VerifiedInventoryServiceProof | null> {
      // This removal deliberately precedes parsing, callbacks and every await.
      const challenge = pending
      const deadlineMono = pendingDeadlineMono
      pending = null
      if (!challenge || busy) return null
      busy = true
      try {
        decodeExpandedInventoryServiceProof(wire)
        const c = current()
        if (!c) return null
        const proofCurrent = () => {
          const live = current(),
            now = input.clock.sample()
          return live &&
            now &&
            now.monotonic < deadlineMono &&
            now.wall < challenge.expires_at
            ? live
            : null
        }
        const verified = await verifyExpandedInventoryServiceProof(
          wire,
          () => {
            const live = proofCurrent()
            return live
              ? {
                  binding: live.binding,
                  assignments: live.assignments,
                  challenge,
                  enrolled_connector_public_key_spki:
                    live.authority.connector_public_key_spki,
                }
              : null
          },
          input.clock,
        )
        if (!verified || !proofCurrent() || !verified.isCurrent()) return null
        let live = true
        const isCurrent = () =>
          (live = live && !!proofCurrent() && verified.isCurrent())
        const token = Object.freeze<VerifiedInventoryServiceProof>({
          [proofBrand]: true,
          statement: verified.statement,
          isCurrent,
        })
        proofs.set(token, isCurrent)
        return token
      } catch {
        return null
      } finally {
        busy = false
      }
    },
    close() {
      closed = true
      pending = null
    },
  }
}
