// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod'
import { BrowserDeviceUuid } from './browser-device-proof.ts'
import { canonicalize } from './canonical.ts'
import { base64url, decodeBase64url } from './encoding.ts'
import { parseBoundedJson } from './json.ts'
import { RtcSessionBindingV2 } from './rtc-session-binding.ts'
import { RtcAssignmentRef, assignmentSetDigest } from './rtc-assignment-set.ts'
import {
  expandedInventoryBindingDigest,
  type ExpandedInventoryClock,
} from './expanded-inventory-attestation.ts'

/** Inactive: no carrier, handler, header, or service resolver is installed. */
export const EXPANDED_INVENTORY_SERVICE_PURPOSE =
  'expanded-inventory-current-service' as const
export const MAX_EXPANDED_INVENTORY_SERVICE_BYTES = 2048
const domain = 'Open3DFarmManager/expanded-inventory-current-service/v1\0'
const time = z.number().int().nonnegative().safe()
const digest = z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/)
/** Parser compatibility only. A hint never establishes support or authority. */
export const ExpandedInventoryServiceSupportHint = z.literal(
  'expanded-inventory-current-service-v1',
)
const challengeFields = z.strictObject({
  v: z.literal(1),
  purpose: z.literal(EXPANDED_INVENTORY_SERVICE_PURPOSE),
  binding_digest: digest,
  transport_id: BrowserDeviceUuid,
  farm_id: BrowserDeviceUuid,
  agent_id: BrowserDeviceUuid,
  credential_jti: BrowserDeviceUuid,
  connector_fingerprint: RtcSessionBindingV2.shape.connector_fingerprint,
  assignment_id: BrowserDeviceUuid,
  printer_key: RtcAssignmentRef.shape.printerKey,
  challenge_id: BrowserDeviceUuid,
  nonce: digest,
  issued_at: time,
  expires_at: time,
})
const lifetime = (c: { issued_at: number; expires_at: number }) =>
  c.expires_at > c.issued_at && c.expires_at - c.issued_at <= 10_000
export const ExpandedInventoryServiceChallenge =
  challengeFields.refine(lifetime)
export type ExpandedInventoryServiceChallenge = z.infer<
  typeof ExpandedInventoryServiceChallenge
>
export const ExpandedInventoryServiceStatement = challengeFields
  .extend({
    current_service_id: BrowserDeviceUuid,
    // Provider instance identity, never authorization observation_generation.
    service_epoch: BrowserDeviceUuid,
    configuration_revision: z.number().int().positive().safe(),
  })
  .refine(lifetime)
export type ExpandedInventoryServiceStatement = z.infer<
  typeof ExpandedInventoryServiceStatement
>
const Envelope = z.strictObject({
  statement: ExpandedInventoryServiceStatement,
  signature: z.string().regex(/^[A-Za-z0-9_-]{85}[AQgw]$/),
})
function raw(wire: unknown): unknown {
  if (
    typeof wire !== 'string' ||
    wire.length > 2048 ||
    new TextEncoder().encode(wire).length > 2048
  )
    throw Error('Service proof byte limit')
  const value = parseBoundedJson(wire, {
    maxBytes: 2048,
    maxDepth: 3,
    maxValues: 64,
    maxStringChars: 128,
  })
  if (canonicalize(value) !== wire)
    throw Error('Canonical service proof required')
  return value
}
export function decodeExpandedInventoryServiceChallenge(wire: unknown) {
  return ExpandedInventoryServiceChallenge.parse(raw(wire))
}
export function encodeExpandedInventoryServiceChallenge(
  input: unknown,
): string {
  const wire = canonicalize(ExpandedInventoryServiceChallenge.parse(input))
  decodeExpandedInventoryServiceChallenge(wire)
  return wire
}
export function decodeExpandedInventoryServiceProof(wire: unknown) {
  return Envelope.parse(raw(wire))
}
function payload(statement: ExpandedInventoryServiceStatement) {
  return new TextEncoder().encode(domain + canonicalize(statement))
}
/** Connector adapter must supply its existing enrollment key and a durable local
 * service observation. This function cannot discover the current runtime service. */
export async function signExpandedInventoryServiceProof(
  input: unknown,
  key: CryptoKey,
): Promise<string> {
  const statement = ExpandedInventoryServiceStatement.parse(input)
  decodeExpandedInventoryServiceProof(
    canonicalize({ statement, signature: 'A'.repeat(86) }),
  )
  if (
    key.type !== 'private' ||
    key.extractable ||
    key.algorithm.name !== 'Ed25519'
  )
    throw Error('Connector enrollment signing key required')
  const signature = base64url(
    new Uint8Array(
      await crypto.subtle.sign('Ed25519', key, payload(statement)),
    ),
  )
  const wire = canonicalize({ statement, signature })
  decodeExpandedInventoryServiceProof(wire)
  return wire
}
const Context = z.strictObject({
  // Supplied only by the admitted v2 transport, never by the received proof.
  binding: RtcSessionBindingV2,
  assignments: z.array(RtcAssignmentRef).min(1).max(16),
  challenge: ExpandedInventoryServiceChallenge,
  enrolled_connector_public_key_spki:
    RtcSessionBindingV2.shape.connector_public_key_spki,
})
export type ExpandedInventoryServiceContext = z.infer<typeof Context>

/** Future caller MUST atomically consume challenge ID AND nonce before invoking
 * this async function, retaining the consumed challenge for equality checks.
 * It must reject duplicate invocations and recheck isCurrent after every await.
 * No browser service ID or support hint supplies authority. Even a valid signature
 * cannot establish the Connector's current runtime service without a trusted adapter. */
export async function verifyExpandedInventoryServiceProof(
  wire: unknown,
  current: () => ExpandedInventoryServiceContext | null,
  clock: ExpandedInventoryClock,
): Promise<{
  readonly statement: Readonly<ExpandedInventoryServiceStatement>
  isCurrent(): boolean
} | null> {
  try {
    const { statement, signature } = decodeExpandedInventoryServiceProof(wire)
    const initial = current(),
      start = clock.sample()
    if (!initial || !start || !validClock(start)) return null
    const context = Context.parse(initial),
      b = context.binding,
      c = context.challenge
    const snapshot = canonicalize(context)
    if (
      Object.keys(challengeFields.shape).some(
        (key) => Reflect.get(statement, key) !== Reflect.get(c, key),
      ) ||
      c.issued_at < b.issued_at ||
      c.issued_at > start.wall ||
      c.expires_at > b.expires_at ||
      start.wall >= c.expires_at ||
      b.connector_public_key_spki !==
        context.enrolled_connector_public_key_spki ||
      c.transport_id !== b.transport_id ||
      c.farm_id !== b.farm_id ||
      c.agent_id !== b.agent_id ||
      c.credential_jti !== b.credential_jti ||
      c.connector_fingerprint !== b.connector_fingerprint ||
      !context.assignments.some(
        (a) =>
          a.assignmentId === c.assignment_id &&
          a.printerKey === c.printer_key &&
          a.agentId === b.agent_id,
      )
    )
      return null
    const deadline = start.monotonic + c.expires_at - start.wall
    if (!Number.isFinite(deadline)) return null
    let live = true,
      lastWall = start.wall,
      lastMonotonic = start.monotonic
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
          now.wall < c.expires_at &&
          now.monotonic < deadline &&
          canonicalize(Context.parse(state)) === snapshot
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
    if (!isCurrent() || bindingDigest !== c.binding_digest) return null
    const set = await assignmentSetDigest(
      { farmId: b.farm_id, agentId: b.agent_id },
      context.assignments,
    )
    if (
      !isCurrent() ||
      set.count !== b.assignment_count ||
      set.digest !== b.assignment_digest
    )
      return null
    const spki = new Uint8Array(
      decodeBase64url(context.enrolled_connector_public_key_spki, 44),
    )
    const fingerprint = base64url(
      new Uint8Array(await crypto.subtle.digest('SHA-256', spki)),
    )
    if (!isCurrent() || 'SHA256:' + fingerprint !== b.connector_fingerprint)
      return null
    const key = await crypto.subtle.importKey('spki', spki, 'Ed25519', false, [
      'verify',
    ])
    if (!isCurrent()) return null
    const valid = await crypto.subtle.verify(
      'Ed25519',
      key,
      new Uint8Array(decodeBase64url(signature, 64)),
      payload(statement),
    )
    return valid && isCurrent()
      ? { statement: Object.freeze(statement), isCurrent }
      : null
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
