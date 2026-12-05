import {
  constants,
  type Stats,
  openSync,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  fsyncSync,
  linkSync,
  unlinkSync,
  existsSync,
} from 'node:fs'
import { join } from 'node:path'
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  createHash,
  sign,
  type KeyObject,
} from 'node:crypto'

import { signPairingProof } from './pairing-proof.ts'
import { signCredentialProof } from './credential-proof.ts'
import { signTelemetryProof } from './telemetry-proof.ts'
import { signLibraryProof } from './library-proof.ts'
import { signRenewalIntent, signRenewalProof } from './renewal-proof.ts'

import { z } from 'zod'
import { canonicalize } from '../../../farm-protocol/src/canonical.ts'
import {
  ExpandedInventoryServiceStatement,
  decodeExpandedInventoryServiceProof,
} from '../../../farm-protocol/src/expanded-inventory-service.ts'
import { BrowserDeviceUuid } from '../../../farm-protocol/src/browser-device-proof.ts'
import {
  RtcSessionBinding,
  ConnectorRtcProof,
  rtcSessionProofPayload,
} from '../../../farm-protocol/src/rtc-session-binding.ts'
import {
  CameraPurposeStatement,
  cameraPurposeProofPayload,
  encodeCameraPurposeProof,
} from '../../../farm-protocol/src/camera-purpose-statement.ts'
import {
  ControlSessionBinding,
  ConnectorControlProof,
  validateControlSessionBinding,
  controlSessionProofPayload,
  encodeControlProof,
} from '../../../farm-protocol/src/control-session-binding.ts'
import {
  ConnectorConfigurationProof,
  configurationSessionProofPayload,
  encodeConfigurationSessionProof,
  validateConfigurationSessionBinding,
} from '../../../farm-protocol/src/configuration-binding.ts'
import {
  ConfigurationReceiptClaims,
  SignedConfigurationReceipt,
  configurationReceiptPayload,
  encodeConfigurationReceipt,
  type SignedConfigurationReceipt as SignedReceipt,
} from '../../../farm-protocol/src/configuration-receipt.ts'

const RtcProofInput = z.strictObject({
  binding: RtcSessionBinding,
  expectedAgentId: BrowserDeviceUuid,
})
const CameraProofInput = z.strictObject({
  statement: CameraPurposeStatement,
  expectedAgentId: BrowserDeviceUuid,
})
const ControlProofInput = z.strictObject({
  binding: ControlSessionBinding,
  expectedAgentId: BrowserDeviceUuid,
})
const InventoryServiceProofInput = z.strictObject({
  statement: ExpandedInventoryServiceStatement,
  expectedAgentId: BrowserDeviceUuid,
})
/**
 * Domain separation for the expanded-inventory current-service proof. This is
 * the same literal the protocol module signs and verifies; it is not exported
 * there, so this signer restates it and every produced wire is re-validated
 * through `decodeExpandedInventoryServiceProof` before it leaves this method.
 */
const EXPANDED_INVENTORY_SERVICE_DOMAIN =
  'Open3DFarmManager/expanded-inventory-current-service/v1\0'

const KEY_FILE = 'identity.json'
const LIMIT = 1024
function privateEntry(stat: Stats, directory = false) {
  if (
    stat.isSymbolicLink() ||
    (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
  )
    throw new Error('Identity storage requires regular private files')
  if (
    process.platform !== 'win32' &&
    ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.())
  )
    throw new Error(
      'Identity storage must be private and owned by the current user',
    )
}
function syncDirectory(directory: string) {
  const fd = openSync(directory, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export class ConnectorIdentity {
  readonly fingerprint: string
  readonly publicKeySpki: string
  #key: KeyObject
  constructor(key: KeyObject) {
    if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519')
      throw new Error('Expected an Ed25519 private key')
    this.#key = key
    const publicDer = createPublicKey(key).export({
      format: 'der',
      type: 'spki',
    })
    this.publicKeySpki = publicDer.toString('base64url')
    this.fingerprint =
      'SHA256:' + createHash('sha256').update(publicDer).digest('base64url')
  }
  // Domain-separated proof only. Not a printer-command signer or an authorization decision.
  signProof(challenge: Uint8Array): string {
    if (!(challenge instanceof Uint8Array) || challenge.byteLength !== 32)
      throw new Error('Proof challenge must contain exactly 32 bytes')
    const message = Buffer.concat([
      Buffer.from('Open3DFarmManager/connector-proof/v1\0'),
      Buffer.from(challenge),
    ])
    return sign(null, message, this.#key).toString('base64url')
  }
  /** Signs only the validated pairing domain, retaining the existing private key internally. */
  signTelemetryProof(
    input: Omit<Parameters<typeof signTelemetryProof>[0], 'privateKey'>,
  ): string {
    return signTelemetryProof({ ...input, privateKey: this.#key })
  }
  /** Proof-of-possession headers for one library download or relay request. */
  signLibraryProof(
    input: Omit<Parameters<typeof signLibraryProof>[0], 'privateKey'>,
  ): Record<string, string> {
    return signLibraryProof({ ...input, privateKey: this.#key })
  }
  signCredentialProof(
    input: Omit<Parameters<typeof signCredentialProof>[0], 'privateKey'>,
  ): string {
    return signCredentialProof({ ...input, privateKey: this.#key })
  }
  signRenewalProof(
    input: Omit<Parameters<typeof signRenewalProof>[0], 'privateKey'>,
  ): string {
    return signRenewalProof({ ...input, privateKey: this.#key })
  }
  signRenewalIntent(
    input: Omit<Parameters<typeof signRenewalIntent>[0], 'privateKey'>,
  ): string {
    return signRenewalIntent({ ...input, privateKey: this.#key })
  }
  signPairingProof(
    input: Omit<Parameters<typeof signPairingProof>[0], 'privateKey'>,
  ): string {
    return signPairingProof({ ...input, privateKey: this.#key })
  }
  /**
   * Signs only the Connector RTC domain. expectedAgentId must come from trusted
   * enrollment/runtime configuration, never from the received binding or frame.
   * This proves key possession, not enrollment, current authorization, DTLS
   * agreement or permission to send media or commands. The caller checks those.
   */
  signRtcSessionProof(input: {
    binding: unknown
    expectedAgentId: string
  }): ConnectorRtcProof {
    const { binding, expectedAgentId } = RtcProofInput.parse(input)
    const publicDer = createPublicKey(this.#key).export({
      format: 'der',
      type: 'spki',
    })
    if (
      binding.agent_id !== expectedAgentId ||
      binding.connector_public_key_spki !== publicDer.toString('base64url') ||
      binding.connector_fingerprint !==
        'SHA256:' + createHash('sha256').update(publicDer).digest('base64url')
    )
      throw new Error('RTC binding does not match trusted Connector identity')
    return ConnectorRtcProof.parse({
      v: binding.v,
      role: 'connector',
      binding,
      signature: sign(
        null,
        rtcSessionProofPayload(binding, 'connector'),
        this.#key,
      ).toString('base64url'),
    })
  }
  /** Connector camera-purpose proof wire. Possession only; the caller derives the
   * statement from its admitted binding and local camera configuration. */
  signCameraPurposeProof(input: {
    statement: unknown
    expectedAgentId: string
  }): string {
    const { statement, expectedAgentId } = CameraProofInput.parse(input)
    const publicDer = createPublicKey(this.#key).export({
      format: 'der',
      type: 'spki',
    })
    if (
      statement.agent_id !== expectedAgentId ||
      statement.connector_public_key_spki !== publicDer.toString('base64url') ||
      statement.connector_fingerprint !==
        'SHA256:' + createHash('sha256').update(publicDer).digest('base64url')
    )
      throw new Error(
        'Camera statement does not match trusted Connector identity',
      )
    return encodeCameraPurposeProof({
      v: 3,
      role: 'connector',
      binding: statement,
      signature: sign(
        null,
        cameraPurposeProofPayload(statement, 'connector'),
        this.#key,
      ).toString('base64url'),
    })
  }
  /** Possession proof for a new control peer, never capability or command authorization. */
  async signControlSessionProof(input: {
    binding: unknown
    expectedAgentId: string
  }): Promise<ConnectorControlProof> {
    // Snapshot before native crypto awaits. Expected agent comes from trusted enrollment.
    const parsed = ControlProofInput.parse(input)
    const binding = await validateControlSessionBinding(parsed.binding)
    const publicDer = createPublicKey(this.#key).export({
      format: 'der',
      type: 'spki',
    })
    if (
      binding.agent_id !== parsed.expectedAgentId ||
      binding.connector_public_key_spki !== publicDer.toString('base64url') ||
      binding.connector_fingerprint !==
        'SHA256:' + createHash('sha256').update(publicDer).digest('base64url')
    )
      throw new Error(
        'Control binding does not match trusted Connector identity',
      )
    const proof = ConnectorControlProof.parse({
      v: 1,
      role: 'connector',
      binding,
      signature: sign(
        null,
        controlSessionProofPayload(binding, 'connector'),
        this.#key,
      ).toString('base64url'),
    })
    encodeControlProof(proof)
    return proof
  }
  /**
   * config-v1 Connector session proof. Signs only the configuration binding
   * domain after the binding matches this key and the trusted enrolled agent.
   * Possession only: it grants no configuration permission.
   */
  async signConfigurationSessionProof(input: {
    binding: unknown
    expectedAgentId: string
  }): Promise<z.infer<typeof ConnectorConfigurationProof>> {
    const expectedAgentId = BrowserDeviceUuid.parse(input?.expectedAgentId)
    const binding = await validateConfigurationSessionBinding(input?.binding)
    if (
      binding.agent_id !== expectedAgentId ||
      binding.connector_public_key_spki !== this.publicKeySpki ||
      binding.connector_fingerprint !== this.fingerprint
    )
      throw new Error(
        'Configuration binding does not match trusted Connector identity',
      )
    const proof = ConnectorConfigurationProof.parse({
      v: 1,
      role: 'connector',
      binding,
      signature: sign(
        null,
        configurationSessionProofPayload(binding, 'connector'),
        this.#key,
      ).toString('base64url'),
    })
    encodeConfigurationSessionProof(proof)
    return proof
  }
  /**
   * config-v1 receipt signer bound to this identity. It signs only receipt
   * claims for this Connector fingerprint; the private key never leaves.
   */
  configurationReceiptSigner(): {
    fingerprint: string
    signReceipt(claims: unknown): Promise<SignedReceipt>
  } {
    const key = this.#key
    const fingerprint = this.fingerprint
    return Object.freeze({
      fingerprint,
      async signReceipt(input: unknown): Promise<SignedReceipt> {
        const claims = ConfigurationReceiptClaims.parse(input)
        if (claims.connector_fingerprint !== fingerprint)
          throw new Error('Receipt fingerprint does not match identity')
        const signed = SignedConfigurationReceipt.parse({
          ...claims,
          signature: sign(
            null,
            configurationReceiptPayload(claims),
            key,
          ).toString('base64url'),
        })
        encodeConfigurationReceipt(signed)
        return signed
      },
    })
  }
  toJSON() {
    return {
      algorithm: 'Ed25519',
      fingerprint: this.fingerprint,
      publicKeySpki: this.publicKeySpki,
    }
  }
  /**
   * Purpose-bound signer for the expanded-inventory current-service proof.
   *
   * It signs only the expanded-inventory-current-service domain, and only for a
   * statement that already names this Connector's enrolled agent and
   * fingerprint. The private key never leaves this instance and is never
   * exported, imported or wrapped, so no caller can obtain a generic signing
   * oracle: an unrelated payload, another agent's statement or another
   * fingerprint is refused before any signature is produced.
   *
   * Possession only. It grants no inventory read, role, membership or command
   * authority; the responder re-verifies every produced wire against the
   * enrolled public key before it is used.
   */
  signExpandedInventoryServiceProof(input: {
    statement: unknown
    expectedAgentId: string
  }): string {
    const { statement, expectedAgentId } =
      InventoryServiceProofInput.parse(input)
    if (
      statement.agent_id !== expectedAgentId ||
      statement.connector_fingerprint !== this.fingerprint
    )
      throw new Error(
        'Inventory service statement does not match trusted Connector identity',
      )
    const signature = sign(
      null,
      Buffer.from(
        EXPANDED_INVENTORY_SERVICE_DOMAIN + canonicalize(statement),
        'utf8',
      ),
      this.#key,
    ).toString('base64url')
    const wire = canonicalize({ statement, signature })
    decodeExpandedInventoryServiceProof(wire)
    return wire
  }
}

function readIdentity(path: string): ConnectorIdentity {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stat = fstatSync(fd)
    privateEntry(stat)
    if (stat.size > LIMIT) throw new Error('Identity file exceeds size limit')
    const data = readFileSync(fd)
    const text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(data)
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      throw new Error('Invalid identity JSON')
    }
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('Invalid identity format')
    const stored = value as Record<string, unknown>
    if (
      Object.keys(stored).sort().join(',') !== 'privateKey,version' ||
      stored.version !== 1 ||
      typeof stored.privateKey !== 'string' ||
      !/^[A-Za-z0-9_-]{64}$/.test(stored.privateKey)
    )
      throw new Error('Invalid identity format')
    // The writer has one representation; alternate or duplicate fields fail closed.
    if (
      JSON.stringify({ version: 1, privateKey: stored.privateKey }) + '\n' !==
      text
    )
      throw new Error('Noncanonical identity file')
    const der = Buffer.from(stored.privateKey, 'base64url')
    const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
    if (!key.export({ format: 'der', type: 'pkcs8' }).equals(der))
      throw new Error('Noncanonical private key')
    return new ConnectorIdentity(key)
  } finally {
    closeSync(fd)
  }
}

/** Read-only lookup: never creates a directory, lock or identity. */
export function loadExistingIdentity(directory: string): ConnectorIdentity {
  if (process.platform === 'win32')
    throw new Error('Windows identity permissions need an ACL implementation')
  privateEntry(lstatSync(directory), true)
  return readIdentity(join(directory, KEY_FILE))
}

/** Initializes only when explicitly called. Never replaces an existing or corrupt identity. */
export function loadOrCreateIdentity(directory: string): ConnectorIdentity {
  if (process.platform === 'win32')
    throw new Error('Windows identity permissions need an ACL implementation')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  privateEntry(lstatSync(directory), true)
  const path = join(directory, KEY_FILE)
  try {
    return readIdentity(path)
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !('code' in error) ||
      error.code !== 'ENOENT'
    )
      throw error
  }
  const lock = join(directory, 'identity.init.lock')
  const temporary = join(directory, 'identity.pending')
  const lockFd = openSync(lock, 'wx', 0o600)
  let pendingCreated = false
  try {
    writeFileSync(lockFd, 'initializing\n')
    fsyncSync(lockFd)
    syncDirectory(directory)
    // A competing initializer may have completed before this lock was acquired.
    try {
      return readIdentity(path)
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !('code' in error) ||
        error.code !== 'ENOENT'
      )
        throw error
    }
    // An orphan may hold an already-generated identity: never discard or rotate it silently.
    if (existsSync(temporary))
      throw new Error('Pending identity requires explicit recovery')
    const { privateKey } = generateKeyPairSync('ed25519')
    const encoded = privateKey
      .export({ format: 'der', type: 'pkcs8' })
      .toString('base64url')
    const fd = openSync(temporary, 'wx', 0o600)
    pendingCreated = true
    try {
      writeFileSync(
        fd,
        JSON.stringify({ version: 1, privateKey: encoded }) + '\n',
      )
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    // Hard-link publication is atomic and refuses to overwrite an existing path.
    linkSync(temporary, path)
    unlinkSync(temporary)
    pendingCreated = false
    syncDirectory(directory)
    return readIdentity(path)
  } finally {
    closeSync(lockFd)
    // Failed writes retain the pending file for recovery, preventing silent key regeneration.
    if (!pendingCreated) {
      unlinkSync(lock)
      syncDirectory(directory)
    }
  }
}
