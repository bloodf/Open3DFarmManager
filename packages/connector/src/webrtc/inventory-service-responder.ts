// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod'
import { canonicalize } from '../../../farm-protocol/src/canonical.ts'
import {
  expandedInventoryBindingDigest,
  type ExpandedInventoryClock,
} from '../../../farm-protocol/src/expanded-inventory-attestation.ts'
import {
  decodeExpandedInventoryServiceChallenge,
  ExpandedInventoryServiceStatement,
  signExpandedInventoryServiceProof,
  verifyExpandedInventoryServiceProof,
} from '../../../farm-protocol/src/expanded-inventory-service.ts'
import {
  RtcAssignmentRef,
  assignmentSetDigest,
} from '../../../farm-protocol/src/rtc-assignment-set.ts'
import { RtcSessionBindingV2 } from '../../../farm-protocol/src/rtc-session-binding.ts'
import type { createInventoryServiceObservationSource } from '../runtime/inventory-service-observation.ts'

const time = z.number().int().nonnegative().safe()
const contextSchema = z.strictObject({
  binding: RtcSessionBindingV2,
  assignments: z.array(RtcAssignmentRef).min(1).max(16),
  enrollment: z.strictObject({
    farmId: RtcSessionBindingV2.shape.farm_id,
    agentId: RtcSessionBindingV2.shape.agent_id,
    credentialJti: RtcSessionBindingV2.shape.credential_jti,
    fingerprint: RtcSessionBindingV2.shape.connector_fingerprint,
    publicKeySpki: RtcSessionBindingV2.shape.connector_public_key_spki,
    expiresAt: time,
  }),
  // Both deadlines originate in admission, never in a received frame or retry.
  deadline: z.strictObject({
    wall: time,
    monotonic: z.number().finite().nonnegative(),
  }),
})
const trustedContextSchema = contextSchema
  .extend({
    privateKey: z.instanceof(CryptoKey).optional(),
    signServiceStatement: z
      .custom<InventoryServiceStatementSigner>(
        (value) => typeof value === 'function',
        'Purpose-bound service statement signer required',
      )
      .optional(),
  })
  .refine(
    (value) =>
      (value.privateKey === undefined) !==
      (value.signServiceStatement === undefined),
    'Exactly one service statement signer source is required',
  )
export type InventoryServiceResponderContext = z.infer<
  typeof trustedContextSchema
>
/**
 * Purpose-bound signer supplied by the Connector identity. It receives only a
 * validated current-service statement for this exact enrolled identity and
 * returns the canonical proof wire. It never receives, returns or exposes key
 * material, and every returned wire is re-verified against the enrolled public
 * key below, so a replaced or forged signer cannot emit an accepted proof.
 */
export type InventoryServiceStatementSigner = (
  statement: Readonly<ExpandedInventoryServiceStatement>,
) => string | Promise<string>
const handleBrand: unique symbol = Symbol('inventory-service-record')
export type InventoryServiceRecordHandle = Readonly<{
  [handleBrand]: true
}>
const maxChallenges = 128

/** INACTIVE. A future authenticated signalling adapter must supply admitted v2
 * state and the existing enrollment key, and call update(null) synchronously on
 * every context/key/source transition, including replacement followed by ABA.
 * Keep one responder across transports: consumption is never reset by update.
 * No browser field, capability hint or current boolean can admit this context.
 * Neither a proof nor its retained record grants a role or exhaustive inventory.
 */
export function createInventoryServiceResponder(options: {
  source: ReturnType<typeof createInventoryServiceObservationSource>
  clock: ExpandedInventoryClock
}) {
  const source = options.source
  const readClock = options.clock.sample.bind(options.clock)
  let context: InventoryServiceResponderContext | null = null
  let generation = 0
  let closed = false
  let last: { wall: number; monotonic: number } | null = null
  const ids = new Set<string>()
  const nonces = new Set<string>()
  const admissions = new Map<string, string>()
  const records = new WeakMap<
    InventoryServiceRecordHandle,
    {
      statement: Readonly<ExpandedInventoryServiceStatement>
      check: () => Promise<boolean>
      current: () => boolean
    }
  >()

  function invalidate() {
    generation++
    context = null
  }
  function sample() {
    try {
      const value = readClock()
      if (
        !value ||
        !Number.isSafeInteger(value.wall) ||
        value.wall < 0 ||
        !Number.isFinite(value.monotonic) ||
        value.monotonic < 0 ||
        (last && (value.wall < last.wall || value.monotonic < last.monotonic))
      ) {
        invalidate()
        return null
      }
      last = { ...value }
      return last
    } catch {
      invalidate()
      return null
    }
  }

  function update(input: unknown): boolean {
    invalidate()
    if (closed || !input) return false
    try {
      const { privateKey, signServiceStatement, ...state } =
        trustedContextSchema.parse(input)
      const b = state.binding
      const e = state.enrollment
      const now = sample()
      if (
        !now ||
        (privateKey !== undefined &&
          (privateKey.type !== 'private' ||
            privateKey.extractable ||
            privateKey.algorithm.name !== 'Ed25519' ||
            !privateKey.usages.includes('sign'))) ||
        e.farmId !== b.farm_id ||
        e.agentId !== b.agent_id ||
        e.credentialJti !== b.credential_jti ||
        e.fingerprint !== b.connector_fingerprint ||
        e.publicKeySpki !== b.connector_public_key_spki ||
        b.issued_at > now.wall ||
        state.deadline.wall > Math.min(b.expires_at, e.expiresAt) ||
        now.wall >= state.deadline.wall ||
        now.monotonic >= state.deadline.monotonic
      )
        return false
      const admission = canonicalize(state)
      const previous = admissions.get(b.transport_id)
      // A renewed transport context cannot refresh an old admission's deadline.
      if (
        (previous !== undefined && previous !== admission) ||
        (previous === undefined && admissions.size >= maxChallenges)
      )
        return false
      admissions.set(b.transport_id, admission)
      Object.freeze(b.browser_public_key)
      Object.freeze(b)
      for (const assignment of state.assignments) Object.freeze(assignment)
      Object.freeze(state.assignments)
      Object.freeze(e)
      Object.freeze(state.deadline)
      context = Object.freeze({
        ...state,
        ...(privateKey === undefined ? {} : { privateKey }),
        ...(signServiceStatement === undefined ? {} : { signServiceStatement }),
      })
      return true
    } catch {
      return false
    }
  }

  async function respond(wire: unknown): Promise<Readonly<{
    wire: string
    recordHandle: InventoryServiceRecordHandle
  }> | null> {
    try {
      const c = decodeExpandedInventoryServiceChallenge(wire)
      if (
        closed ||
        ids.has(c.challenge_id) ||
        nonces.has(c.nonce) ||
        ids.size >= maxChallenges
      )
        return null
      // Burn both identifiers before the first await, even on later failure.
      ids.add(c.challenge_id)
      nonces.add(c.nonce)
      const state = context
      const start = sample()
      if (!state || !start) return null
      const b = state.binding
      const originalDeadline = state.deadline
      if (
        c.transport_id !== b.transport_id ||
        c.farm_id !== b.farm_id ||
        c.agent_id !== b.agent_id ||
        c.credential_jti !== b.credential_jti ||
        c.connector_fingerprint !== b.connector_fingerprint ||
        c.issued_at < b.issued_at ||
        c.issued_at > start.wall ||
        c.expires_at > state.deadline.wall ||
        !state.assignments.some(
          (a) =>
            a.agentId === b.agent_id &&
            a.assignmentId === c.assignment_id &&
            a.printerKey === c.printer_key,
        )
      )
        return null
      const epoch = generation
      const deadline = Math.min(
        // Preserve elapsed admission time even if the wall clock stops moving.
        originalDeadline.monotonic - (originalDeadline.wall - c.expires_at),
        start.monotonic + c.expires_at - start.wall,
      )
      let live = true
      function current() {
        const now = sample()
        live =
          live &&
          !closed &&
          context === state &&
          generation === epoch &&
          now !== null &&
          now.wall < c.expires_at &&
          now.wall < originalDeadline.wall &&
          now.monotonic < deadline
        return live
      }
      if (!current()) return null
      const observation = await source.current({
        assignmentId: c.assignment_id,
        printerKey: c.printer_key,
      })
      if (!current() || !observation) return null
      const observedService = observation
      const statement = Object.freeze(
        ExpandedInventoryServiceStatement.parse({
          ...c,
          current_service_id: observation.serviceId,
          service_epoch: observation.epoch,
          configuration_revision: observation.configurationRevision,
        }),
      )
      if (
        observation.farmId !== b.farm_id ||
        observation.agentId !== b.agent_id ||
        observation.assignmentId !== c.assignment_id ||
        observation.printerKey !== c.printer_key
      )
        return null
      async function check() {
        if (!current()) return false
        try {
          const observed = await observedService.isCurrent()
          live = observed && current()
        } catch {
          live = false
        }
        return live
      }
      if (!(await check()) || !current()) return null
      const digest = await expandedInventoryBindingDigest(b)
      if (!(await check()) || !current() || digest !== c.binding_digest)
        return null
      const assignments = await assignmentSetDigest(
        { farmId: b.farm_id, agentId: b.agent_id },
        state.assignments,
      )
      if (
        !(await check()) ||
        !current() ||
        assignments.count !== b.assignment_count ||
        assignments.digest !== b.assignment_digest
      )
        return null
      const proofWire =
        state.signServiceStatement === undefined
          ? await signExpandedInventoryServiceProof(
              statement,
              state.privateKey!,
            )
          : await state.signServiceStatement(statement)
      if (!(await check()) || !current()) return null
      // Match the actual signature to the admitted enrollment public key as well
      // as its claimed identity. Browser or replacement keys cannot emit a proof.
      const proof = await verifyExpandedInventoryServiceProof(
        proofWire,
        () =>
          current()
            ? {
                binding: b,
                assignments: state.assignments,
                challenge: c,
                enrolled_connector_public_key_spki:
                  state.enrollment.publicKeySpki,
              }
            : null,
        { sample },
      )
      if (!proof || !(await check()) || !proof.isCurrent() || !current())
        return null
      const recordHandle: InventoryServiceRecordHandle = Object.freeze({
        [handleBrand]: true,
      })
      records.set(recordHandle, { statement, check, current })
      return Object.freeze({ wire: proofWire, recordHandle })
    } catch {
      return null
    }
  }

  return Object.freeze({
    update,
    respond,
    /** Retained equality evidence for a later observation authenticator only. */
    async pendingRecord(handle: InventoryServiceRecordHandle) {
      const record = records.get(handle)
      return record && (await record.check()) && record.current()
        ? record.statement
        : null
    },
    close() {
      closed = true
      invalidate()
    },
  })
}
