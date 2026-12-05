// SPDX-License-Identifier: AGPL-3.0-or-later
import { constants, type Stats } from 'node:fs'
import { lstat, open, type FileHandle } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { BrowserDeviceTextId } from '../../../../packages/farm-protocol/src/browser-device-proof.ts'
import { base64url } from '../../../../packages/farm-protocol/src/encoding.ts'
import {
  EXPANDED_INVENTORY_PURPOSE,
  type ExpandedInventoryPurposePin,
} from '../../../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import { parseBoundedJson } from '../../../../packages/farm-protocol/src/json.ts'

/**
 * Inactive loader for the expanded inventory purpose signing key.
 * Nothing calls it yet: no global configuration, route, transport or key
 * provisioning is installed. It never falls back to command, configuration,
 * pairing or recovery keys, and a disabled configuration performs no I/O.
 */
const MAX_FILE_BYTES = 4096
const fingerprint = z
  .string()
  .regex(/^SHA256:[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/)
const Enabled = z.strictObject({
  enabled: z.literal(true),
  purpose: z.literal(EXPANDED_INVENTORY_PURPOSE),
  path: z.string().min(1).max(2048),
  issuer: BrowserDeviceTextId,
  keyId: BrowserDeviceTextId,
  publicKeySpki: z.string().regex(/^[A-Za-z0-9_-]{59}$/),
  publicFingerprint: fingerprint,
  otherPurposeFingerprints: z.array(fingerprint).max(32).optional(),
})
const Config = z.discriminatedUnion('enabled', [
  z.strictObject({ enabled: z.literal(false) }),
  Enabled,
])
const File = z.strictObject({
  version: z.literal(1),
  purpose: z.literal(EXPANDED_INVENTORY_PURPOSE),
  issuer: BrowserDeviceTextId,
  kid: BrowserDeviceTextId,
  privateKeyPkcs8: z.string().regex(/^[A-Za-z0-9_-]{64}$/),
})

export type SpoolReadPurposeKeyFailure =
  | 'config'
  | 'closed'
  | 'file'
  | 'changed'
  | 'format'
  | 'identity'
  | 'key'
  | 'reuse'

/** Carries only a fixed reason; never a path, key byte or underlying error. */
export class SpoolReadPurposeKeyError extends Error {
  readonly reason: SpoolReadPurposeKeyFailure
  constructor(reason: SpoolReadPurposeKeyFailure) {
    super(`Expanded inventory purpose key unavailable (${reason})`)
    this.name = 'SpoolReadPurposeKeyError'
    this.reason = reason
  }
}

export type SpoolReadPurposeKey =
  | Readonly<{ status: 'disabled' }>
  | Readonly<{
      status: 'loaded'
      signingKey: CryptoKey
      pin: ExpandedInventoryPurposePin
      publicFingerprint: string
    }>

function fail(reason: SpoolReadPurposeKeyFailure): never {
  throw new SpoolReadPurposeKeyError(reason)
}
function privateFile(stat: Stats): void {
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    process.platform === 'win32' ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o077) !== 0 ||
    stat.size < 2 ||
    stat.size > MAX_FILE_BYTES
  )
    fail('file')
}
function unchanged(left: Stats, right: Stats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
  )
}
function assertOpen(signal: AbortSignal | undefined): void {
  if (signal?.aborted) fail('closed')
}
async function spkiFingerprint(spki: Uint8Array<ArrayBuffer>) {
  return (
    'SHA256:' +
    base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', spki)))
  )
}

async function readPrivateFile(path: string, bytes: Buffer): Promise<number> {
  let before: Stats
  let file: FileHandle
  try {
    before = await lstat(path)
  } catch {
    return fail('file')
  }
  privateFile(before)
  try {
    file = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
  } catch {
    return fail('file')
  }
  try {
    const opened = await file.stat()
    privateFile(opened)
    if (!unchanged(before, opened)) fail('changed')
    let size = 0
    while (size < bytes.length) {
      const read = await file.read(bytes, size, bytes.length - size, size)
      if (!read.bytesRead) break
      size += read.bytesRead
    }
    const after = await file.stat()
    privateFile(after)
    if (
      size !== opened.size ||
      size > MAX_FILE_BYTES ||
      !unchanged(opened, after)
    )
      fail('changed')
    return size
  } catch (error) {
    if (error instanceof SpoolReadPurposeKeyError) throw error
    return fail('file')
  } finally {
    await file.close().catch(() => undefined)
  }
}

/**
 * Loads the dedicated purpose key only when explicitly enabled. The file is
 * not authority: it must match the independently configured issuer, key id,
 * public key and fingerprint, and must not reuse another purpose's key.
 */
export async function loadSpoolReadPurposeKey(
  input: unknown,
  options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<SpoolReadPurposeKey> {
  const parsed = Config.safeParse(input)
  if (!parsed.success) fail('config')
  const config = parsed.data
  if (!config.enabled) return Object.freeze({ status: 'disabled' as const })
  assertOpen(options.signal)
  const path = config.path
  if (!isAbsolute(path) || path.includes('\0')) fail('config')
  const publicDer = Buffer.from(config.publicKeySpki, 'base64url')
  if (
    publicDer.length !== 44 ||
    publicDer.toString('base64url') !== config.publicKeySpki
  )
    fail('config')
  const spki = new Uint8Array(publicDer)
  const computed = await spkiFingerprint(spki)
  if (computed !== config.publicFingerprint) fail('identity')
  if (config.otherPurposeFingerprints?.includes(computed)) fail('reuse')

  const bytes = Buffer.alloc(MAX_FILE_BYTES + 1)
  let privateDer: Buffer | undefined
  let privateBytes: Uint8Array<ArrayBuffer> | undefined
  try {
    const size = await readPrivateFile(path, bytes)
    assertOpen(options.signal)
    let value: z.infer<typeof File>
    try {
      value = File.parse(
        parseBoundedJson(
          new TextDecoder('utf-8', { fatal: true }).decode(
            bytes.subarray(0, size),
          ),
          {
            maxBytes: MAX_FILE_BYTES,
            maxDepth: 2,
            maxValues: 8,
            maxStringChars: 256,
          },
        ),
      )
    } catch {
      return fail('format')
    }
    if (value.issuer !== config.issuer || value.kid !== config.keyId)
      fail('identity')
    privateDer = Buffer.from(value.privateKeyPkcs8, 'base64url')
    if (
      privateDer.length !== 48 ||
      privateDer.toString('base64url') !== value.privateKeyPkcs8
    )
      fail('format')
    privateBytes = new Uint8Array(privateDer)
    let signingKey: CryptoKey
    let publicKey: CryptoKey
    try {
      signingKey = await crypto.subtle.importKey(
        'pkcs8',
        privateBytes,
        'Ed25519',
        false,
        ['sign'],
      )
      publicKey = await crypto.subtle.importKey(
        'spki',
        spki,
        'Ed25519',
        false,
        ['verify'],
      )
    } catch {
      return fail('key')
    }
    const check = new TextEncoder().encode(
      'Open3DFarmManager/expanded-inventory-purpose-key-check/v1\0',
    )
    const signature = await crypto.subtle.sign('Ed25519', signingKey, check)
    if (!(await crypto.subtle.verify('Ed25519', publicKey, signature, check)))
      fail('key')
    assertOpen(options.signal)
    const pin: ExpandedInventoryPurposePin = Object.freeze({
      purpose: EXPANDED_INVENTORY_PURPOSE,
      issuer: config.issuer,
      key_id: config.keyId,
      publicKey,
    })
    return Object.freeze({
      status: 'loaded' as const,
      signingKey,
      pin,
      publicFingerprint: computed,
    })
  } finally {
    bytes.fill(0)
    privateDer?.fill(0)
    privateBytes?.fill(0)
  }
}
