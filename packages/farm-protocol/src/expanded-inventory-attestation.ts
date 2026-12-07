// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod'
import {
  BrowserDeviceUuid,
  BrowserDeviceTextId,
} from './browser-device-proof.ts'
import { canonicalize } from './canonical.ts'
import { base64url, decodeBase64url } from './encoding.ts'
import { parseBoundedJson } from './json.ts'
import { RtcSessionBindingV2 } from './rtc-session-binding.ts'
import { RtcAssignmentRef, assignmentSetDigest } from './rtc-assignment-set.ts'
import { SpoolReadScope } from './spool-inventory-read.ts'

/**
 * Inactive protocol foundation. No issuer configuration or transport is installed.
 * `service_id` is relayed from the Connector-authenticated current-service
 * assertion; it is not independently observed by the server. Consumers must
 * bind it to their own trusted enrolled/current service context.
 */
export const EXPANDED_INVENTORY_PURPOSE =
  'expanded-inventory-current-role' as const
export const MAX_EXPANDED_INVENTORY_ATTESTATION_BYTES = 2048
const domain = 'Open3DFarmManager/expanded-inventory-current-role/v1\0'
const time = z.number().int().nonnegative().safe()
const digest = z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/)
const role = z.enum(['operator', 'admin', 'owner'])
export const ExpandedInventoryAttestationClaims = z
  .strictObject({
    v: z.literal(1),
    purpose: z.literal(EXPANDED_INVENTORY_PURPOSE),
    issuer: BrowserDeviceTextId,
    key_id: BrowserDeviceTextId,
    attestation_id: BrowserDeviceUuid,
    issued_at: time,
    expires_at: time,
    commands_enabled: z.literal(false),
    farm_role: role,
    account_id: BrowserDeviceTextId,
    browser_key_id: BrowserDeviceUuid,
    browser_thumbprint: digest,
    farm_id: BrowserDeviceUuid,
    agent_id: BrowserDeviceUuid,
    credential_jti: BrowserDeviceUuid,
    connector_fingerprint: z
      .string()
      .regex(/^SHA256:[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/),
    transport_id: BrowserDeviceUuid,
    binding_digest: digest,
    assignment_id: BrowserDeviceUuid,
    printer_key: RtcAssignmentRef.shape.printerKey,
    service_id: BrowserDeviceUuid,
    observation_generation: BrowserDeviceUuid,
  })
  .refine(
    (value) =>
      value.expires_at > value.issued_at &&
      value.expires_at - value.issued_at <= 30_000,
  )
export type ExpandedInventoryAttestationClaims = z.infer<
  typeof ExpandedInventoryAttestationClaims
>
const Envelope = z.strictObject({
  claims: ExpandedInventoryAttestationClaims,
  signature: z.string().regex(/^[A-Za-z0-9_-]{85}[AQgw]$/),
})

export function decodeExpandedInventoryAttestation(wire: unknown) {
  if (
    typeof wire !== 'string' ||
    wire.length > MAX_EXPANDED_INVENTORY_ATTESTATION_BYTES ||
    new TextEncoder().encode(wire).byteLength >
      MAX_EXPANDED_INVENTORY_ATTESTATION_BYTES
  )
    throw Error('Expanded inventory attestation byte limit')
  const envelope = Envelope.parse(
    parseBoundedJson(wire, {
      maxBytes: MAX_EXPANDED_INVENTORY_ATTESTATION_BYTES,
      maxDepth: 3,
      maxValues: 64,
      maxStringChars: 128,
    }),
  )
  if (canonicalize(envelope) !== wire)
    throw Error('Canonical attestation required')
  return envelope
}

export async function expandedInventoryBindingDigest(
  binding: unknown,
): Promise<string> {
  return base64url(
    new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(
          canonicalize(RtcSessionBindingV2.parse(binding)),
        ),
      ),
    ),
  )
}

function payload(claims: ExpandedInventoryAttestationClaims) {
  return new TextEncoder().encode(domain + canonicalize(claims))
}

function verifyPurposeSignature(
  claims: ExpandedInventoryAttestationClaims,
  signature: string,
  pin: ExpandedInventoryPurposePin,
): Promise<boolean> {
  return crypto.subtle.verify(
    'Ed25519',
    pin.publicKey,
    new Uint8Array(decodeBase64url(signature, 64)),
    payload(claims),
  )
}

function boundObservationClaims(
  b: z.infer<typeof RtcSessionBindingV2>,
  scope: z.infer<typeof SpoolReadScope>,
  generation: string,
) {
  return {
    account_id: b.account_id,
    browser_key_id: b.key_id,
    browser_thumbprint: b.browser_thumbprint,
    farm_id: b.farm_id,
    agent_id: b.agent_id,
    credential_jti: b.credential_jti,
    connector_fingerprint: b.connector_fingerprint,
    transport_id: b.transport_id,
    assignment_id: scope.assignmentId,
    printer_key: scope.printerKey,
    service_id: scope.serviceId,
    observation_generation: generation,
  }
}

function matchesAssignmentScope(
  b: z.infer<typeof RtcSessionBindingV2>,
  scope: z.infer<typeof SpoolReadScope>,
  assignments: z.infer<typeof RtcAssignmentRef>[],
): boolean {
  return (
    scope.farmId === b.farm_id &&
    scope.agentId === b.agent_id &&
    assignments.some(
      (a) =>
        a.assignmentId === scope.assignmentId &&
        a.printerKey === scope.printerKey &&
        a.agentId === b.agent_id,
    )
  )
}

/** Caller supplies an authoritative observation and a separately provisioned purpose key.
 * This primitive neither resolves service authority nor provisions or trusts keys. */
export async function signExpandedInventoryAttestation(
  input: unknown,
  key: CryptoKey,
): Promise<string> {
  const claims = ExpandedInventoryAttestationClaims.parse(input)
  // Check complete wire budget before any crypto operation.
  decodeExpandedInventoryAttestation(
    canonicalize({ claims, signature: 'A'.repeat(86) }),
  )
  if (
    key.type !== 'private' ||
    key.extractable ||
    key.algorithm.name !== 'Ed25519'
  )
    throw Error('Purpose signing key required')
  const signature = base64url(
    new Uint8Array(await crypto.subtle.sign('Ed25519', key, payload(claims))),
  )
  const wire = canonicalize({ claims, signature })
  decodeExpandedInventoryAttestation(wire)
  return wire
}

const CurrentAuthority = z.strictObject({
  binding: RtcSessionBindingV2,
  assignments: z.array(RtcAssignmentRef).min(1).max(16),
  scope: SpoolReadScope,
  farm_role: role,
  observation_generation: BrowserDeviceUuid,
  observed_at: time,
  // Every deadline is mandatory; unavailable authority must return null instead.
  deadlines: z.strictObject({
    session: time,
    browser_key: time,
    membership: time,
    credential: time,
    assignment: time,
    service: time,
    observation: time,
    issuer_pin: time,
  }),
})
export type ExpandedInventoryCurrentAuthority = z.infer<typeof CurrentAuthority>

/** Must originate in external trusted configuration, never a browser frame or
 * a pin for commands, configuration, pairing or recovery. No key import here. */
export interface ExpandedInventoryPurposePin {
  readonly purpose: typeof EXPANDED_INVENTORY_PURPOSE
  readonly issuer: string
  readonly key_id: string
  readonly publicKey: CryptoKey
}
export interface ExpandedInventoryTrustedState {
  readonly authority: ExpandedInventoryCurrentAuthority
  readonly pin: ExpandedInventoryPurposePin
}
export interface ExpandedInventoryClock {
  /** Null means clock uncertainty. Values are milliseconds, without grace. */
  sample(): { wall: number; monotonic: number } | null
}

/** Revalidate through isCurrent before dispatch and after asynchronous work.
 * Null current state revokes permanently. No in-place renewal or offline grace.
 * Replay on another binding/scope/generation is rejected; duplicate delivery and
 * attestation-ID consumption must be enforced by the future unmounted carrier. */
export async function verifyExpandedInventoryAttestation(
  wire: unknown,
  current: () => ExpandedInventoryTrustedState | null,
  clock: ExpandedInventoryClock,
): Promise<{
  readonly claims: ExpandedInventoryAttestationClaims
  isCurrent(): boolean
} | null> {
  try {
    const { claims, signature } = decodeExpandedInventoryAttestation(wire)
    const initial = current()
    const start = clock.sample()
    if (!initial || !start || !validClock(start)) return null
    const authority = CurrentAuthority.parse(initial.authority)
    const pin = { ...initial.pin }
    if (
      pin.purpose !== EXPANDED_INVENTORY_PURPOSE ||
      pin.issuer !== claims.issuer ||
      pin.key_id !== claims.key_id ||
      pin.publicKey.type !== 'public' ||
      pin.publicKey.algorithm.name !== 'Ed25519'
    )
      return null
    const b = authority.binding
    const scope = authority.scope
    const assignments = await assignmentSetDigest(
      { farmId: b.farm_id, agentId: b.agent_id },
      authority.assignments,
    )
    const expected = {
      ...boundObservationClaims(b, scope, authority.observation_generation),
      farm_role: authority.farm_role,
      binding_digest: await expandedInventoryBindingDigest(b),
    }
    if (
      Object.entries(expected).some(
        ([key, value]) => Reflect.get(claims, key) !== value,
      ) ||
      assignments.count !== b.assignment_count ||
      assignments.digest !== b.assignment_digest ||
      !matchesAssignmentScope(b, scope, authority.assignments)
    )
      return null
    const deadline = Math.min(
      b.expires_at,
      ...Object.values(authority.deadlines),
    )
    if (
      claims.issued_at < b.issued_at ||
      claims.issued_at < authority.observed_at ||
      claims.issued_at > start.wall ||
      claims.expires_at > deadline ||
      start.wall >= claims.expires_at
    )
      return null
    const monotonicDeadline = start.monotonic + (claims.expires_at - start.wall)
    if (!Number.isFinite(monotonicDeadline)) return null
    const snapshot = canonicalize(authority)
    let lastWall = start.wall
    let lastMonotonic = start.monotonic
    let live = true
    const isCurrent = () => {
      try {
        const state = current(),
          now = clock.sample()
        live =
          live &&
          !!state &&
          !!now &&
          validClock(now) &&
          now.wall >= lastWall &&
          now.monotonic >= lastMonotonic &&
          now.wall < claims.expires_at &&
          now.monotonic < monotonicDeadline &&
          canonicalize(CurrentAuthority.parse(state.authority)) === snapshot &&
          state.pin.publicKey === pin.publicKey &&
          state.pin.purpose === EXPANDED_INVENTORY_PURPOSE &&
          state.pin.issuer === claims.issuer &&
          state.pin.key_id === claims.key_id
        if (now) {
          lastWall = now.wall
          lastMonotonic = now.monotonic
        }
        return live
      } catch {
        live = false
        return false
      }
    }
    if (!(await verifyPurposeSignature(claims, signature, pin)) || !isCurrent())
      return null
    return { claims: Object.freeze(claims), isCurrent }
  } catch {
    return null
  }
}

function validClock(sample: { wall: number; monotonic: number }): boolean {
  return (
    Number.isSafeInteger(sample.wall) &&
    sample.wall >= 0 &&
    Number.isFinite(sample.monotonic) &&
    sample.monotonic >= 0
  )
}

const LocalObservationContext = z.strictObject({
  binding: RtcSessionBindingV2,
  assignments: z.array(RtcAssignmentRef).min(1).max(16),
  scope: SpoolReadScope,
  service_epoch: BrowserDeviceUuid,
  configuration_revision: z.number().int().positive().safe(),
  // Retained original local budgets, never reconstructed from the wire.
  valid_until: time,
  monotonic_deadline: z.number().finite().nonnegative(),
  admitted: z.literal(true),
  expanded_revalidation_current: z.literal(true),
  invalidated: z.literal(false),
})
const RecordedObservationChallenge = z
  .strictObject({
    challenge_id: BrowserDeviceUuid,
    binding_digest: digest,
    assignment: RtcAssignmentRef,
    service_id: BrowserDeviceUuid,
    service_epoch: BrowserDeviceUuid,
    configuration_revision: z.number().int().positive().safe(),
    issued_at: time,
    expires_at: time,
    monotonic_deadline: z.number().finite().nonnegative(),
  })
  .refine(
    (c) => c.expires_at > c.issued_at && c.expires_at - c.issued_at <= 10_000,
  )
export type ExpandedInventoryObservationChallenge = Readonly<
  z.infer<typeof RecordedObservationChallenge>
>

/** Connector-owned state only. Browser frames cannot provision this callback,
 * pin or record. Null, including missing expanded revalidation, revokes authority.
 * consumeChallenge must synchronously compare-and-consume the exact record into
 * the active context, retain its consumed marker, and refuse replacements. */
export interface ExpandedInventoryObservationLocalState {
  readonly context: z.infer<typeof LocalObservationContext>
  readonly pin: ExpandedInventoryPurposePin
  readonly challenge: ExpandedInventoryObservationChallenge
  readonly consumeChallenge: (
    record: ExpandedInventoryObservationChallenge,
  ) => boolean
}

const observationToken = Symbol('authenticated inventory observation')
const consumedObservationChallenges = new WeakSet<object>()
class AuthenticatedObservation {
  readonly #current: () => boolean
  readonly claims: Readonly<ExpandedInventoryAttestationClaims>
  constructor(
    token: symbol,
    claims: ExpandedInventoryAttestationClaims,
    current: () => boolean,
  ) {
    if (token !== observationToken)
      throw Error('Authenticated observation required')
    this.claims = Object.freeze(claims)
    this.#current = current
    Object.freeze(this)
  }
  isCurrent(): boolean {
    return this.#current()
  }
}
Object.freeze(AuthenticatedObservation.prototype)
export type AuthenticatedExpandedInventoryObservation = AuthenticatedObservation

/** Authenticate server facts without pretending to independently read farm DB
 * authority. Issuer aggregate-budget enforcement remains a server obligation.
 * This inactive API installs no carrier, trust, service resolver or runtime. */
export async function authenticateExpandedInventoryObservation(
  wire: unknown,
  localCurrent: () => ExpandedInventoryObservationLocalState | null,
  clock: ExpandedInventoryClock,
): Promise<AuthenticatedExpandedInventoryObservation | null> {
  try {
    const { claims, signature } = decodeExpandedInventoryAttestation(wire)
    const initial = localCurrent(),
      start = clock.sample()
    if (!initial || !start || !validClock(start)) return null
    const context = LocalObservationContext.parse(initial.context)
    const challenge = RecordedObservationChallenge.parse(initial.challenge)
    const record = initial.challenge,
      consume = initial.consumeChallenge
    const pin = { ...initial.pin },
      b = context.binding,
      scope = context.scope
    if (
      pin.purpose !== EXPANDED_INVENTORY_PURPOSE ||
      pin.issuer !== claims.issuer ||
      pin.key_id !== claims.key_id ||
      pin.publicKey.type !== 'public' ||
      pin.publicKey.algorithm.name !== 'Ed25519' ||
      consumedObservationChallenges.has(record) ||
      !Object.isFrozen(record) ||
      !Object.isFrozen(record.assignment)
    )
      return null
    if (
      challenge.service_epoch !== context.service_epoch ||
      challenge.configuration_revision !== context.configuration_revision ||
      challenge.service_id !== scope.serviceId ||
      challenge.assignment.assignmentId !== scope.assignmentId ||
      challenge.assignment.printerKey !== scope.printerKey ||
      challenge.assignment.agentId !== b.agent_id ||
      scope.farmId !== b.farm_id ||
      scope.agentId !== b.agent_id ||
      challenge.issued_at < b.issued_at ||
      challenge.issued_at > start.wall ||
      challenge.expires_at > b.expires_at ||
      start.wall >= challenge.expires_at ||
      start.monotonic >= challenge.monotonic_deadline ||
      claims.issued_at < b.issued_at ||
      claims.issued_at < challenge.issued_at ||
      claims.issued_at > start.wall ||
      claims.expires_at > b.expires_at ||
      claims.expires_at > context.valid_until ||
      start.wall >= claims.expires_at
    )
      return null
    const expected = boundObservationClaims(b, scope, challenge.challenge_id)
    if (
      Object.entries(expected).some(
        ([key, value]) => Reflect.get(claims, key) !== value,
      ) ||
      !matchesAssignmentScope(b, scope, context.assignments)
    )
      return null
    const snapshot = canonicalize(context),
      challengeSnapshot = canonicalize(challenge)
    const deadline = Math.min(
      start.monotonic + claims.expires_at - start.wall,
      context.monotonic_deadline,
    )
    if (!Number.isFinite(deadline)) return null
    let live = true,
      active = false,
      lastWall = start.wall,
      lastMonotonic = start.monotonic
    const isCurrent = () => {
      try {
        const state = localCurrent(),
          now = clock.sample()
        live =
          live &&
          !!state &&
          !!now &&
          validClock(now) &&
          now.wall >= lastWall &&
          now.monotonic >= lastMonotonic &&
          now.wall < claims.expires_at &&
          now.monotonic < deadline &&
          (active ||
            (now.wall < challenge.expires_at &&
              now.monotonic < challenge.monotonic_deadline)) &&
          canonicalize(LocalObservationContext.parse(state.context)) ===
            snapshot &&
          state.challenge === record &&
          canonicalize(RecordedObservationChallenge.parse(state.challenge)) ===
            challengeSnapshot &&
          state.consumeChallenge === consume &&
          state.pin.publicKey === pin.publicKey &&
          state.pin.purpose === pin.purpose &&
          state.pin.issuer === pin.issuer &&
          state.pin.key_id === pin.key_id
        if (now) {
          lastWall = now.wall
          lastMonotonic = now.monotonic
        }
        return live
      } catch {
        live = false
        return false
      }
    }
    const bindingDigest = await expandedInventoryBindingDigest(b)
    if (
      !isCurrent() ||
      bindingDigest !== claims.binding_digest ||
      bindingDigest !== challenge.binding_digest
    )
      return null
    const assignments = await assignmentSetDigest(
      { farmId: b.farm_id, agentId: b.agent_id },
      context.assignments,
    )
    if (
      !isCurrent() ||
      assignments.count !== b.assignment_count ||
      assignments.digest !== b.assignment_digest
    )
      return null
    const valid = await verifyPurposeSignature(claims, signature, pin)
    if (!isCurrent() || !valid || consumedObservationChallenges.has(record))
      return null
    // No await between the marker and the trusted context's atomic activation.
    // Failed activation burns this record too; retries cannot create authority.
    consumedObservationChallenges.add(record)
    if (!consume(record) || !isCurrent()) return null
    active = true
    if (!isCurrent()) return null
    return new AuthenticatedObservation(observationToken, claims, isCurrent)
  } catch {
    return null
  }
}
