// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod'
import { BrowserDeviceUuid } from './browser-device-proof.ts'
import { MAX_EXPANDED_INVENTORY_ATTESTATION_BYTES } from './expanded-inventory-attestation.ts'
import {
  MAX_EXPANDED_INVENTORY_SERVICE_BYTES,
  ExpandedInventoryServiceStatement,
} from './expanded-inventory-service.ts'
import { RtcAssignmentRef } from './rtc-assignment-set.ts'
import {
  MAX_SIGNALLING_SOCKET_BYTES,
  SignallingClientFrame,
  SignallingServerFrame,
  parseSignallingSocketWire,
  utf8Bytes,
} from './signalling-socket.ts'

/** Inactive negotiation foundation. No carrier handler, inventory channel, role
 * issuer or observation adapter is installed by this module. Every exported
 * contract below is frozen for the later client and server carrier units. */

/** Opt-in read-only signalling token. The legacy token stays in the boundary. */
export const EXPANDED_INVENTORY_SIGNALLING_PROTOCOL =
  'open3dfarm.inventory-signalling.v1'
/** Connector capability hint only. It proves Connector parser support and
 * never establishes support, a role or any authority on its own. */
export const EXPANDED_INVENTORY_SERVICE_SUPPORT_HEADER =
  'open3dfarm-expanded-inventory-service'
export const EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE = '1'
/** Reserved for the later channel unit; nothing creates this channel yet. */
export const EXPANDED_INVENTORY_CHANNEL_LABEL = 'readonly-inventory-v1'
export const EXPANDED_INVENTORY_CHANNEL_PROTOCOL =
  'open3dfarm.inventory-read.v1'
export const EXPANDED_INVENTORY_ACCEPT_WIRE =
  '{"t":"inventory.read.accept","v":1}'

/** Per-transport server state. It is never derived from a client boolean, a
 * metadata GET, another connection or a previously successful connection. */
export const EXPANDED_INVENTORY_NEGOTIATION_STATES = Object.freeze([
  'unsupported',
  'support-known',
  'unavailable',
] as const)
export type ExpandedInventoryNegotiationState =
  (typeof EXPANDED_INVENTORY_NEGOTIATION_STATES)[number]

/** Facts read from one actual native socket, never from a request field. */
export interface ExpandedInventoryEndpointSupport {
  /** The token the native upgrade actually selected and echoed. */
  readonly selectedProtocol: string
  /** Exact `1` on the Connector upgrade request only. */
  readonly serviceSupportHeader: boolean
}

/** The single authority for mutual support. Both endpoints must have selected
 * the opt-in token on their own socket and the Connector header must equal 1. */
export function expandedInventoryMutualSupport(input: {
  readonly browser: ExpandedInventoryEndpointSupport
  readonly connector: ExpandedInventoryEndpointSupport
}): boolean {
  return (
    input.browser.selectedProtocol === EXPANDED_INVENTORY_SIGNALLING_PROTOCOL &&
    input.connector.selectedProtocol ===
      EXPANDED_INVENTORY_SIGNALLING_PROTOCOL &&
    input.connector.serviceSupportHeader
  )
}

const base = { v: z.literal(1) }
/** Inner wires stay opaque and bounded here; their own modules verify them. */
const serviceWire = z
  .string()
  .min(1)
  .max(MAX_EXPANDED_INVENTORY_SERVICE_BYTES)
  .refine((wire) => utf8Bytes(wire) <= MAX_EXPANDED_INVENTORY_SERVICE_BYTES)
const attestationWire = z
  .string()
  .min(1)
  .max(MAX_EXPANDED_INVENTORY_ATTESTATION_BYTES)
  .refine((wire) => utf8Bytes(wire) <= MAX_EXPANDED_INVENTORY_ATTESTATION_BYTES)
/** Coarse expected refusals only; no foreign existence or role is disclosed. */
export const EXPANDED_INVENTORY_UNAVAILABLE_REASONS = Object.freeze([
  'unsupported',
  'unavailable',
  'expired',
] as const)

/** Server → both peers. Grants no role, channel, row or command. */
export const ExpandedInventoryServerControl = z.discriminatedUnion('t', [
  z.strictObject({
    ...base,
    t: z.literal('rtc.inventory-support'),
    transport_id: BrowserDeviceUuid,
  }),
  z.strictObject({
    ...base,
    t: z.literal('connector.inventory-service-challenge'),
    transport_id: BrowserDeviceUuid,
    wire: serviceWire,
  }),
  z.strictObject({
    ...base,
    t: z.literal('connector.inventory-role-observation'),
    transport_id: BrowserDeviceUuid,
    wire: attestationWire,
  }),
  z.strictObject({
    ...base,
    t: z.literal('browser.inventory-role-observation'),
    transport_id: BrowserDeviceUuid,
    wire: attestationWire,
    context: z.strictObject({
      provenance: z.literal('connector-assertion'),
      statement: ExpandedInventoryServiceStatement,
    }),
  }),
  z.strictObject({
    ...base,
    t: z.literal('rtc.inventory-unavailable'),
    transport_id: BrowserDeviceUuid,
    reason: z.enum(EXPANDED_INVENTORY_UNAVAILABLE_REASONS),
  }),
])
export type ExpandedInventoryServerControl = z.infer<
  typeof ExpandedInventoryServerControl
>

/** Peer → server. Permitted only after `rtc.inventory-support` on the same
 * admitted transport. Neither carrier can populate role, service or binding. */
export const ExpandedInventoryClientControl = z.discriminatedUnion('t', [
  z.strictObject({
    ...base,
    t: z.literal('connector.inventory-service-proof'),
    transport_id: BrowserDeviceUuid,
    wire: serviceWire,
  }),
  z.strictObject({
    ...base,
    t: z.literal('browser.inventory-request'),
    transport_id: BrowserDeviceUuid,
    assignment_id: BrowserDeviceUuid,
    printer_key: RtcAssignmentRef.shape.printerKey,
    service_id: BrowserDeviceUuid.optional(),
  }),
])
export type ExpandedInventoryClientControl = z.infer<
  typeof ExpandedInventoryClientControl
>

/** Legacy frames are unchanged; the extension only widens an opted-in session. */
export const NegotiatedSignallingClientFrame = z.union([
  SignallingClientFrame,
  ExpandedInventoryClientControl,
])
export type NegotiatedSignallingClientFrame = z.infer<
  typeof NegotiatedSignallingClientFrame
>
export const NegotiatedSignallingServerFrame = z.union([
  SignallingServerFrame,
  ExpandedInventoryServerControl,
])
export type NegotiatedSignallingServerFrame = z.infer<
  typeof NegotiatedSignallingServerFrame
>

/** Server-side admission of a recognized carrier. It never grants a role or a
 * row: it only decides whether an expected refusal answers with one bounded
 * `rtc.inventory-unavailable` control or is refused without any new bytes. */
export type ExpandedInventoryCarrierDecision = 'unavailable' | 'silent'

export function expandedInventoryCarrierDecision(input: {
  readonly role: 'browser' | 'connector'
  readonly support: ExpandedInventoryNegotiationState
  readonly transportId: string | null
  readonly control: ExpandedInventoryClientControl
  readonly latched: boolean
}): ExpandedInventoryCarrierDecision {
  // A machine cannot act as a browser and a browser cannot prove a service.
  const permitted =
    input.role === 'browser'
      ? 'browser.inventory-request'
      : 'connector.inventory-service-proof'
  return input.support === 'support-known' &&
    input.transportId !== null &&
    input.control.transport_id === input.transportId &&
    input.control.t === permitted &&
    !input.latched
    ? 'unavailable'
    : 'silent'
}

export function decodeNegotiatedSignallingClientFrame(
  wire: unknown,
): NegotiatedSignallingClientFrame {
  return NegotiatedSignallingClientFrame.parse(parseSignallingSocketWire(wire))
}

export function decodeNegotiatedSignallingServerFrame(
  wire: unknown,
): NegotiatedSignallingServerFrame {
  return NegotiatedSignallingServerFrame.parse(parseSignallingSocketWire(wire))
}

export function encodeExpandedInventoryServerFrame(
  input: ExpandedInventoryServerControl,
): string {
  const wire = JSON.stringify(ExpandedInventoryServerControl.parse(input))
  if (utf8Bytes(wire) > MAX_SIGNALLING_SOCKET_BYTES)
    throw new Error('Signalling socket frame too large')
  return wire
}
