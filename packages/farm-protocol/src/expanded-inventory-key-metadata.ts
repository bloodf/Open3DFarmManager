// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod'
import { BrowserDeviceTextId } from './browser-device-proof.ts'
import { canonicalize } from './canonical.ts'
import { decodeBase64url } from './encoding.ts'
import { EXPANDED_INVENTORY_PURPOSE } from './expanded-inventory-attestation.ts'
import { parseBoundedJson } from './json.ts'
import { TrustedIssuerKey } from './trusted-keys.ts'

/**
 * Inactive public metadata for the one current expanded-inventory purpose key.
 * Parsing it grants no trust: a future caller must match it against an enabled,
 * explicitly enrolled issuer origin and purpose-pin configuration. Publishing
 * it on another route (such as a legacy trusted key set) carries no authority.
 * It is not a key set: no commands, role grants, private keys or rotation.
 */
export const EXPANDED_INVENTORY_KEY_METADATA_SCHEMA =
  'open3dfarmmanager.expanded-inventory-purpose-key-metadata' as const
export const EXPANDED_INVENTORY_KEY_METADATA_VERSION = 1 as const
export const MAX_EXPANDED_INVENTORY_KEY_METADATA_BYTES = 2048
/** Validity must be finite and bounded; renewal is a new explicit enrollment. */
export const MAX_EXPANDED_INVENTORY_KEY_VALIDITY_MS = 90 * 24 * 60 * 60 * 1000

const time = z.number().int().nonnegative().safe()
const ed25519SpkiPrefix = [
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]

function ed25519Spki(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    const bytes = decodeBase64url(value, 44)
    return ed25519SpkiPrefix.every((byte, index) => bytes[index] === byte)
      ? new Uint8Array(bytes)
      : null
  } catch {
    return null
  }
}

export const ExpandedInventoryKeyMetadata = z
  .strictObject({
    schema: z.literal(EXPANDED_INVENTORY_KEY_METADATA_SCHEMA),
    v: z.literal(EXPANDED_INVENTORY_KEY_METADATA_VERSION),
    purpose: z.literal(EXPANDED_INVENTORY_PURPOSE),
    // Same constraints as the attestation claims this key verifies.
    issuer: BrowserDeviceTextId,
    key_id: BrowserDeviceTextId,
    public_key_spki: TrustedIssuerKey.shape.public_key_spki.refine(
      (value) => ed25519Spki(value) !== null,
    ),
    not_before: time,
    not_after: time,
  })
  .refine(
    (value) =>
      value.not_after > value.not_before &&
      value.not_after - value.not_before <=
        MAX_EXPANDED_INVENTORY_KEY_VALIDITY_MS,
  )
export type ExpandedInventoryKeyMetadata = z.infer<
  typeof ExpandedInventoryKeyMetadata
>

/** Strict canonical decode; the byte limit applies before any JSON parsing. */
export function decodeExpandedInventoryKeyMetadata(
  wire: unknown,
): Readonly<ExpandedInventoryKeyMetadata> {
  if (
    typeof wire !== 'string' ||
    wire.length > MAX_EXPANDED_INVENTORY_KEY_METADATA_BYTES ||
    new TextEncoder().encode(wire).byteLength >
      MAX_EXPANDED_INVENTORY_KEY_METADATA_BYTES
  )
    throw Error('Expanded inventory key metadata byte limit')
  const metadata = ExpandedInventoryKeyMetadata.parse(
    parseBoundedJson(wire, {
      maxBytes: MAX_EXPANDED_INVENTORY_KEY_METADATA_BYTES,
      maxDepth: 2,
      maxValues: 16,
      maxStringChars: 128,
    }),
  )
  if (canonicalize(metadata) !== wire)
    throw Error('Canonical key metadata required')
  return Object.freeze(metadata)
}

export function encodeExpandedInventoryKeyMetadata(input: unknown): string {
  const wire = canonicalize(ExpandedInventoryKeyMetadata.parse(input))
  decodeExpandedInventoryKeyMetadata(wire)
  return wire
}

/** Current means not_before <= now < not_after, in milliseconds without grace. */
export function isExpandedInventoryKeyMetadataCurrent(
  metadata: ExpandedInventoryKeyMetadata,
  now: number,
): boolean {
  return (
    Number.isSafeInteger(now) &&
    now >= metadata.not_before &&
    now < metadata.not_after
  )
}

/** Decodes the wire (byte limit first) and imports a verify-only public key.
 * The result is still untrusted until matched against explicit configuration. */
export async function importExpandedInventoryKeyMetadata(
  wire: unknown,
): Promise<{
  readonly metadata: Readonly<ExpandedInventoryKeyMetadata>
  readonly publicKey: CryptoKey
}> {
  const metadata = decodeExpandedInventoryKeyMetadata(wire)
  const spki = ed25519Spki(metadata.public_key_spki)
  if (!spki) throw Error('Ed25519 public key required')
  const publicKey = await crypto.subtle.importKey(
    'spki',
    spki,
    'Ed25519',
    true,
    ['verify'],
  )
  return Object.freeze({ metadata, publicKey })
}
