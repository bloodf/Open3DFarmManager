// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto'
import { canonicalize } from '../../../../packages/farm-protocol/src/canonical.ts'
import {
  EXPANDED_INVENTORY_PURPOSE,
  decodeExpandedInventoryAttestation,
  expandedInventoryBindingDigest,
  signExpandedInventoryAttestation,
  type ExpandedInventoryClock,
} from '../../../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import {
  decodeExpandedInventoryKeyMetadata,
  importExpandedInventoryKeyMetadata,
  isExpandedInventoryKeyMetadataCurrent,
} from '../../../../packages/farm-protocol/src/expanded-inventory-key-metadata.ts'
import { signallingRemaining } from '../services/signalling-clock.ts'
import type { PostgresSignallingAuthorization } from '../storage/postgres-signalling-authorization.ts'
import {
  consumeInventoryServiceProof,
  type InventoryServiceAdmission,
  type VerifiedInventoryServiceProof,
} from './inventory-service-challenge-manager.ts'
import { loadSpoolReadPurposeKey } from './spool-read-purpose-key-loader.ts'

type Result =
  | Readonly<{ status: 'unavailable' }>
  | Readonly<{ status: 'available'; wire: string }>
type Config =
  | Readonly<{ enabled: false }>
  | Readonly<{
      enabled: true
      current: () => InventoryServiceAdmission | null
      /** Explicitly enrolled metadata, never metadata supplied by the browser. */
      currentPin: () => string | null
      keyConfig: unknown
      roleObservationMs: number
      clock: ExpandedInventoryClock
      reader: Pick<PostgresSignallingAuthorization, 'observeInventoryIssuance'>
    }>
const unavailable: Result = Object.freeze({ status: 'unavailable' })

/** Inactive composition only. No Coordinator, route, carrier or key provisioning. */
export function createSpoolReadAttestationIssuer(
  config: Config = { enabled: false },
  options: Readonly<{ loadKey?: typeof loadSpoolReadPurposeKey }> = {},
) {
  const challenges = new Set<string>()
  return Object.freeze({
    async issue(proof: VerifiedInventoryServiceProof): Promise<Result> {
      if (!config.enabled) return unavailable
      try {
        // Consume before callbacks, storage and every await. Failure never restores it.
        const statement = consumeInventoryServiceProof(proof)
        if (!statement || challenges.has(statement.challenge_id))
          return unavailable
        challenges.add(statement.challenge_id)
        if (
          !Number.isSafeInteger(config.roleObservationMs) ||
          config.roleObservationMs <= 0 ||
          config.roleObservationMs > 30_000
        )
          return unavailable
        const admission = config.current(),
          start = config.clock.sample()
        const pinWire = config.currentPin()
        if (!admission || !start || !pinWire) return unavailable
        const snapshot = canonicalize(admission)
        const metadata = decodeExpandedInventoryKeyMetadata(pinWire)
        let last = { ...start }
        let expiresAt = statement.expires_at
        let deadlineMono = start.monotonic + expiresAt - start.wall
        const check = () => {
          const current = config.current(),
            now = config.clock.sample()
          if (
            current !== admission ||
            !now ||
            canonicalize(current) !== snapshot ||
            config.currentPin() !== pinWire ||
            !proof.isCurrent() ||
            now.wall < last.wall ||
            now.monotonic < last.monotonic ||
            !isExpandedInventoryKeyMetadataCurrent(metadata, now.wall)
          )
            throw Error('Unavailable')
          const remaining = signallingRemaining({
            anchor: admission.anchor,
            now,
            authorization: admission.budget,
            previousDeadline: admission.deadlineMono,
          })
          if (
            now.wall >=
              Math.min(
                expiresAt,
                admission.deadline,
                admission.binding.expires_at,
                admission.authority.validUntil,
                admission.budget.validUntil,
              ) ||
            now.monotonic >= Math.min(deadlineMono, remaining.monotonicDeadline)
          )
            throw Error('Unavailable')
          last = { ...now }
          return now
        }
        check()
        const b = admission.binding
        const digest = await expandedInventoryBindingDigest(b)
        check()
        if (
          statement.binding_digest !== digest ||
          statement.transport_id !== b.transport_id ||
          statement.farm_id !== b.farm_id ||
          statement.agent_id !== b.agent_id ||
          statement.credential_jti !== b.credential_jti ||
          statement.connector_fingerprint !== b.connector_fingerprint ||
          statement.assignment_id !==
            admission.selectedAssignment.assignmentId ||
          statement.printer_key !== admission.selectedAssignment.printerKey
        )
          return unavailable
        const final = await config.reader.observeInventoryIssuance({
          scope: admission.scope,
          expectedBoundBinding: admission.authority,
          selectedAssignment: admission.selectedAssignment,
        })
        const observed = check()
        if (
          !final.ok ||
          canonicalize(final.scope) !== canonicalize(admission.scope) ||
          canonicalize(final.selectedAssignment) !==
            canonicalize(admission.selectedAssignment) ||
          !['operator', 'admin', 'owner'].includes(final.farmRole) ||
          Object.entries(admission.authority).some(
            ([key, value]) =>
              key !== 'validUntil' &&
              canonicalize(Reflect.get(final.authority, key)) !==
                canonicalize(value),
          ) ||
          final.finalObservedAt !== final.aggregateAuthorityBudget.observedAt ||
          final.finalObservedAt < b.issued_at ||
          final.finalObservedAt > observed.wall
        )
          return unavailable
        const budget = signallingRemaining({
          anchor: start,
          now: observed,
          authorization: final.aggregateAuthorityBudget,
          previousDeadline: admission.deadlineMono,
        })
        expiresAt = Math.floor(
          Math.min(
            expiresAt,
            b.expires_at,
            admission.deadline,
            admission.authority.validUntil,
            admission.budget.validUntil,
            final.authority.validUntil,
            final.aggregateAuthorityBudget.validUntil,
            final.finalObservedAt + config.roleObservationMs,
            metadata.not_after,
            observed.wall + budget.remaining,
            observed.wall +
              admission.budget.monotonicDeadline -
              observed.monotonic,
          ),
        )
        deadlineMono = Math.min(
          deadlineMono,
          budget.monotonicDeadline,
          observed.monotonic + expiresAt - observed.wall,
        )
        check()
        const imported = await importExpandedInventoryKeyMetadata(pinWire)
        check()
        const key = await (options.loadKey ?? loadSpoolReadPurposeKey)(
          config.keyConfig,
        )
        check()
        if (
          key.status !== 'loaded' ||
          key.pin.purpose !== EXPANDED_INVENTORY_PURPOSE ||
          key.pin.issuer !== metadata.issuer ||
          key.pin.key_id !== metadata.key_id
        )
          return unavailable
        const wire = await signExpandedInventoryAttestation(
          {
            v: 1,
            purpose: EXPANDED_INVENTORY_PURPOSE,
            issuer: metadata.issuer,
            key_id: metadata.key_id,
            attestation_id: randomUUID(),
            issued_at: final.finalObservedAt,
            expires_at: expiresAt,
            commands_enabled: false,
            farm_role: final.farmRole,
            account_id: b.account_id,
            browser_key_id: b.key_id,
            browser_thumbprint: b.browser_thumbprint,
            farm_id: b.farm_id,
            agent_id: b.agent_id,
            credential_jti: b.credential_jti,
            connector_fingerprint: b.connector_fingerprint,
            transport_id: b.transport_id,
            binding_digest: digest,
            assignment_id: statement.assignment_id,
            printer_key: statement.printer_key,
            service_id: statement.current_service_id,
            observation_generation: statement.challenge_id,
          },
          key.signingKey,
        )
        check()
        // Qualify the actual signer against both the loaded pin and enrolled metadata.
        const envelope = decodeExpandedInventoryAttestation(wire)
        const signature = new Uint8Array(
          Buffer.from(envelope.signature, 'base64url'),
        )
        const payload = new TextEncoder().encode(
          'Open3DFarmManager/expanded-inventory-current-role/v1\0' +
            canonicalize(envelope.claims),
        )
        const enrolled = await crypto.subtle.verify(
          'Ed25519',
          imported.publicKey,
          signature,
          payload,
        )
        check()
        const loaded = await crypto.subtle.verify(
          'Ed25519',
          key.pin.publicKey,
          signature,
          payload,
        )
        check()
        if (!enrolled || !loaded) return unavailable
        return Object.freeze({ status: 'available', wire })
      } catch {
        return unavailable
      }
    },
  })
}
