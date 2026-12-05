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

/** Inactive protocol foundation. No issuer configuration or transport is installed. */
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
      farm_role: authority.farm_role,
      account_id: b.account_id,
      browser_key_id: b.key_id,
      browser_thumbprint: b.browser_thumbprint,
      farm_id: b.farm_id,
      agent_id: b.agent_id,
      credential_jti: b.credential_jti,
      connector_fingerprint: b.connector_fingerprint,
      transport_id: b.transport_id,
      binding_digest: await expandedInventoryBindingDigest(b),
      assignment_id: scope.assignmentId,
      printer_key: scope.printerKey,
      service_id: scope.serviceId,
      observation_generation: authority.observation_generation,
    }
    if (
      Object.entries(expected).some(
        ([key, value]) => Reflect.get(claims, key) !== value,
      ) ||
      scope.farmId !== b.farm_id ||
      scope.agentId !== b.agent_id ||
      assignments.count !== b.assignment_count ||
      assignments.digest !== b.assignment_digest ||
      !authority.assignments.some(
        (a) =>
          a.assignmentId === scope.assignmentId &&
          a.printerKey === scope.printerKey &&
          a.agentId === b.agent_id,
      )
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
    if (
      !(await crypto.subtle.verify(
        'Ed25519',
        pin.publicKey,
        new Uint8Array(decodeBase64url(signature, 64)),
        payload(claims),
      )) ||
      !isCurrent()
    )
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
