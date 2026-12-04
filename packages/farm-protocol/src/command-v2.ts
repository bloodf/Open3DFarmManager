import {
  ExtendedControlAction,
  ControlArguments,
  GCODE_LINE_MAX_BYTES,
  LibraryPrintArgs,
} from './control-actions.ts'
import { z } from 'zod'
import { canonicalize } from './canonical.ts'
import { parseBoundedJson } from './json.ts'
import { base64url, decodeBase64url } from './encoding.ts'
import {
  BrowserDeviceUuid,
  BrowserDeviceTextId,
  validateBrowserDevicePublicKey,
} from './browser-device-proof.ts'

export const MAX_COMMAND_V2_WIRE_BYTES = 8192
export const MAX_COMMAND_V2_LIFETIME_MS = 5000
const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const fields = {
  v: z.literal(2),
  purpose: z.enum(['printer-pause', 'printer-control']),
  cmd_id: BrowserDeviceUuid,
  farm_id: BrowserDeviceUuid,
  agent_id: BrowserDeviceUuid,
  account_id: BrowserDeviceTextId,
  key_id: BrowserDeviceUuid,
  transport_id: BrowserDeviceUuid,
  capability_id: BrowserDeviceUuid,
  assignment_id: BrowserDeviceUuid,
  action: ExtendedControlAction,
  args: z.record(z.string(), z.unknown()),
  issued_at: time,
  expires_at: time,
  nonce: z.string().regex(/^[A-Za-z0-9_-]{21}[AQgw]$/),
}
const lifetime = (value: { issued_at: number; expires_at: number }) =>
  value.expires_at > value.issued_at &&
  value.expires_at - value.issued_at <= MAX_COMMAND_V2_LIFETIME_MS
const validActionPurpose = (value: { purpose: string; action: string }) =>
  value.action === 'pause'
    ? value.purpose === 'printer-pause'
    : value.purpose === 'printer-control'
export const UnsignedCommandV2 = z
  .strictObject(fields)
  .refine(
    (value) =>
      ControlArguments.safeParse({ action: value.action, args: value.args })
        .success,
  )
  .refine(lifetime)
  .refine(validActionPurpose)
export type UnsignedCommandV2 = z.infer<typeof UnsignedCommandV2>
export const SignedCommandV2 = z
  .strictObject({
    ...fields,
    sig: z.string().regex(/^[A-Za-z0-9_-]{85}[AQgw]$/),
  })
  .refine(
    (value) =>
      ControlArguments.safeParse({ action: value.action, args: value.args })
        .success,
  )
  .refine(lifetime)
  .refine(validActionPurpose)
export type SignedCommandV2 = z.infer<typeof SignedCommandV2>
export const CommandV2 = UnsignedCommandV2
export type CommandV2 = UnsignedCommandV2
// Parser limits sized to the widest shape the schema accepts: a print start
// with a full AMS mapping and a full-length G-code line. The schema still
// decides what is valid.
const AMS_MAPPING_MAX_ENTRIES = 64 // AmsMapping's maximum length
const MAX_COMMAND_V2_VALUES =
  1 + // root object
  Object.keys(fields).length +
  1 + // sig
  Object.keys(LibraryPrintArgs.shape).length +
  AMS_MAPPING_MAX_ENTRIES
export function encodeCommandV2(input: unknown): string {
  const wire = canonicalize(SignedCommandV2.parse(input))
  if (new TextEncoder().encode(wire).byteLength > MAX_COMMAND_V2_WIRE_BYTES)
    throw new Error('Command v2 byte limit exceeded')
  return wire
}
export function decodeCommandV2(wire: unknown): SignedCommandV2 {
  if (typeof wire !== 'string' || wire.length > MAX_COMMAND_V2_WIRE_BYTES)
    throw new Error('Invalid command v2 frame')
  const parsed = SignedCommandV2.parse(
    parseBoundedJson(wire, {
      maxBytes: MAX_COMMAND_V2_WIRE_BYTES,
      maxDepth: 4,
      maxValues: MAX_COMMAND_V2_VALUES,
      maxStringChars: GCODE_LINE_MAX_BYTES,
    }),
  )
  if (encodeCommandV2(parsed) !== wire)
    throw new Error('Canonical command v2 required')
  return parsed
}
export function commandV2Payload(input: unknown): Uint8Array<ArrayBuffer> {
  const wire = canonicalize(UnsignedCommandV2.parse(input))
  if (new TextEncoder().encode(wire).byteLength > MAX_COMMAND_V2_WIRE_BYTES)
    throw new Error('Command v2 byte limit exceeded')
  return new TextEncoder().encode(
    'Open3DFarmManager/printer-command/v2\0' + wire,
  )
}
/** Cryptographic helper only. Caller must establish capability, scope, freshness and live peer authority separately. */
export async function signCommandV2(
  input: unknown,
  key: CryptoKey,
): Promise<SignedCommandV2> {
  if (
    key.type !== 'private' ||
    key.extractable ||
    key.algorithm.name !== 'ECDSA' ||
    !('namedCurve' in key.algorithm) ||
    key.algorithm.namedCurve !== 'P-256'
  )
    throw new Error('Nonextractable P-256 private key required')
  const command = UnsignedCommandV2.parse(input)
  const sig = base64url(
    new Uint8Array(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        commandV2Payload(command),
      ),
    ),
  )
  const signed = SignedCommandV2.parse({ ...command, sig })
  encodeCommandV2(signed)
  return signed
}
export async function verifyCommandV2(
  input: unknown,
  publicKey: unknown,
): Promise<boolean> {
  try {
    const { sig, ...command } = SignedCommandV2.parse(input)
    const binding = await validateBrowserDevicePublicKey(publicKey)
    const key = await crypto.subtle.importKey(
      'jwk',
      binding.publicKey,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    )
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      new Uint8Array(decodeBase64url(sig, 64)),
      commandV2Payload(command),
    )
  } catch {
    return false
  }
}
