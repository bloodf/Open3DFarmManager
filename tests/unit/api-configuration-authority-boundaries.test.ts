import { randomBytes, randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  validateBrowserDevicePublicKey,
  type BrowserDevicePublicKey,
} from '../../packages/farm-protocol/src/browser-device-proof.ts'
import {
  configurationBindingHash,
  connectorFingerprintFromSpki,
  encodeConfigurationSessionProof,
  signConfigurationSessionProof,
  type ConfigurationSessionBinding,
} from '../../packages/farm-protocol/src/configuration-binding.ts'
import {
  encodeConfigurationAdmissionProof,
  signConfigurationAdmissionProof,
  verifyConfigurationCapability,
} from '../../packages/farm-protocol/src/configuration-capability.ts'
import type { ConfigurationAction } from '../../packages/farm-protocol/src/configuration-common.ts'
import {
  ConfigurationChallengeRecord,
  ConfigurationOperationRecord,
  type ConfigurationAuthority,
  type ConfigurationAuthorityStore,
  type ConfigurationAuthorityTransaction,
  type ConfigurationReceiptRecord,
} from '../../apps/farm/server/services/configuration-authority-contract.ts'
import { createConfigurationAuthorityService } from '../../apps/farm/server/services/configuration-authority.ts'

const NOW = 1_800_000_000_000
const sessionRecordId = 'synthetic-configuration-session'
const origin = 'https://farm.example.invalid'
const audience = 'synthetic:configuration'
const digest = () => randomBytes(32).toString('base64url')
const dtls = (pair: string) => Array(32).fill(pair).join(':')

interface Keys {
  browser: CryptoKeyPair
  connector: CryptoKeyPair
  issuer: CryptoKeyPair
  browserPublicKey: BrowserDevicePublicKey
  browserThumbprint: string
  spki: string
  fingerprint: string
}
let keys: Keys

beforeAll(async () => {
  const ed = async () =>
    (await crypto.subtle.generateKey('Ed25519', false, [
      'sign',
      'verify',
    ])) as CryptoKeyPair
  const [issuer, connector] = await Promise.all([ed(), ed()])
  const browser = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    browser.publicKey,
  )
  const validated = await validateBrowserDevicePublicKey({ kty, crv, x, y })
  const spki = Buffer.from(
    await crypto.subtle.exportKey('spki', connector.publicKey),
  ).toString('base64url')
  keys = {
    browser,
    connector,
    issuer,
    browserPublicKey: validated.publicKey,
    browserThumbprint: validated.thumbprint,
    spki,
    fingerprint: await connectorFingerprintFromSpki(spki),
  }
})

interface Ledger {
  operations: Map<string, ConfigurationOperationRecord>
  challenges: Map<
    string,
    { record: ConfigurationChallengeRecord; consumed: boolean }
  >
  receipts: Map<string, ConfigurationReceiptRecord>
}
type Write = 'createOperation' | 'pinCommit' | 'insertChallenge'

/**
 * Transactional double of the store contract: writes are staged, kept when the
 * callback resolves and dropped when it (or the commit) rejects. Challenge ID,
 * capability ID and admission nonce are unique, consumed rows included.
 */
function memoryStore(authority: ConfigurationAuthority) {
  const control = {
    authority: authority as unknown,
    attempts: 0,
    failCommit: false,
    throwOn: null as Write | null,
    refuse: null as Write | null,
  }
  let ledger: Ledger = {
    operations: new Map(),
    challenges: new Map(),
    receipts: new Map(),
  }
  const write = (name: Write) => {
    if (control.throwOn === name) throw new Error('synthetic write failure')
    return control.refuse !== name
  }
  const store: ConfigurationAuthorityStore = {
    async transaction(_scope, work) {
      control.attempts++
      const staged = structuredClone(ledger)
      const tx: ConfigurationAuthorityTransaction = {
        authority: structuredClone(control.authority) as ConfigurationAuthority,
        observedAt: NOW,
        operation: async (id) => staged.operations.get(id) ?? null,
        createOperation: async (input) => {
          if (!write('createOperation')) return false
          const record = ConfigurationOperationRecord.parse(input)
          if (staged.operations.has(record.operation_id)) return false
          staged.operations.set(record.operation_id, record)
          return true
        },
        pinCommit: async (id, commit) => {
          if (!write('pinCommit')) return false
          const op = staged.operations.get(id)
          if (!op || op.commit_sha256 !== null) return false
          staged.operations.set(id, { ...op, commit_sha256: commit })
          return true
        },
        insertChallenge: async (input) => {
          if (!write('insertChallenge')) return false
          const record = ConfigurationChallengeRecord.parse(input)
          const { challenge } = record
          for (const { record: other } of staged.challenges.values())
            if (
              other.challenge.challenge_id === challenge.challenge_id ||
              other.challenge.capability_id === challenge.capability_id ||
              other.challenge.admission_nonce === challenge.admission_nonce
            )
              return false
          staged.challenges.set(challenge.challenge_id, {
            record,
            consumed: false,
          })
          return true
        },
        consumeChallenge: async (id) => {
          const row = staged.challenges.get(id)
          if (!row || row.consumed) return null
          row.consumed = true
          return row.record
        },
        receipt: async (id) => staged.receipts.get(id) ?? null,
        registerReceipt: async () => {
          throw new Error('the capability issuer never registers receipts')
        },
      }
      const result = await work(tx)
      if (control.failCommit) throw new Error('synthetic commit failure')
      ledger = staged
      return result
    },
  }
  return {
    control,
    store,
    get ledger() {
      return ledger
    },
  }
}

async function fixture(role: 'owner' | 'admin' = 'owner') {
  const authority: ConfigurationAuthority = {
    account_id: 'synthetic-owner',
    role,
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    key_id: randomUUID(),
    browser_public_key: keys.browserPublicKey,
    browser_thumbprint: keys.browserThumbprint,
    connector_public_key_spki: keys.spki,
    connector_fingerprint: keys.fingerprint,
    credential_jti: randomUUID(),
    origin,
    audience,
    validUntil: NOW + 3_600_000,
  }
  const binding: ConfigurationSessionBinding = {
    v: 1,
    purpose: 'configuration-rtc',
    protocol: 'config-v1',
    transport_id: randomUUID(),
    farm_id: authority.farm_id,
    agent_id: authority.agent_id,
    account_id: authority.account_id,
    key_id: authority.key_id,
    browser_public_key: authority.browser_public_key,
    browser_thumbprint: authority.browser_thumbprint,
    connector_public_key_spki: authority.connector_public_key_spki,
    connector_fingerprint: authority.connector_fingerprint,
    credential_jti: authority.credential_jti,
    origin,
    audience,
    browser_nonce: digest(),
    connector_nonce: digest(),
    issued_at: NOW,
    expires_at: NOW + 30_000,
    offer_sha256: digest(),
    answer_sha256: digest(),
    browser_dtls: dtls('AA'),
    connector_dtls: dtls('BB'),
  }
  const proofWire = async (role: 'browser' | 'connector') =>
    encodeConfigurationSessionProof({
      v: 1,
      role,
      binding,
      signature: await signConfigurationSessionProof(
        binding,
        role,
        keys[role].privateKey,
      ),
    })
  const browserProofWire = await proofWire('browser')
  const connectorProofWire = await proofWire('connector')
  const bindingSha256 = await configurationBindingHash(binding)
  const memory = memoryStore(authority)
  const service = createConfigurationAuthorityService({
    store: memory.store,
    registry: {
      bound: (hash) =>
        hash === bindingSha256
          ? {
              transportId: binding.transport_id,
              farmId: binding.farm_id,
              agentId: binding.agent_id,
              credentialJti: binding.credential_jti,
              expiresAt: binding.expires_at,
            }
          : null,
      advertised: () => null,
      activeContext: () => null,
    },
    issuer: {
      issuer: 'synthetic:issuer',
      kid: 'synthetic-1',
      privateKey: keys.issuer.privateKey,
    },
  })

  interface AdmissionRequest {
    action: ConfigurationAction
    operationId: string
    targetSha256: string
    expectedRevision?: number
    admissionNonce?: string
  }
  const challenge = (request: AdmissionRequest) =>
    service.issueChallenge({
      sessionRecordId,
      request: {
        browserProofWire,
        connectorProofWire,
        admissionNonce: digest(),
        expectedRevision: 7,
        ...request,
      },
    })
  async function admitted(request: AdmissionRequest) {
    const result = await challenge(request)
    if (!result.ok) throw new Error(`challenge refused: ${result.reason}`)
    const wire = encodeConfigurationAdmissionProof(
      await signConfigurationAdmissionProof(
        result.challenge,
        keys.browser.privateKey,
      ),
    )
    return {
      challenge: result.challenge,
      capability: () =>
        service.issueCapability({
          sessionRecordId,
          request: { admissionProofWire: wire },
        }),
    }
  }
  /** A prepared operation, as every commit/status/cancel case starts from one. */
  async function prepared() {
    const operationId = randomUUID()
    const targetSha256 = digest()
    const admission = await admitted({
      action: 'prepare',
      operationId,
      targetSha256,
    })
    return { operationId, targetSha256, admission }
  }
  const register = (operationId: string) =>
    memory.ledger.receipts.set(operationId, {
      operation_id: operationId,
      receipt_sha256: digest(),
      assignment_id: randomUUID(),
    })

  return {
    authority,
    memory,
    control: memory.control,
    service,
    challenge,
    admitted,
    prepared,
    register,
  }
}

const denied = { ok: false, reason: 'denied' }
const unavailable = { ok: false, reason: 'storage-unavailable' }

describe('a refused configuration challenge leaves no ledger write', () => {
  it('does not pin a commit hash when the commit challenge is refused', async () => {
    const f = await fixture()
    const { operationId, admission } = await f.prepared()

    expect(
      await f.challenge({
        action: 'commit',
        operationId,
        targetSha256: digest(),
        admissionNonce: admission.challenge.admission_nonce,
      }),
    ).toEqual(denied)
    expect(
      f.memory.ledger.operations.get(operationId)?.commit_sha256,
    ).toBeNull()
    expect(f.memory.ledger.challenges.size).toBe(1)

    const commitSha256 = digest()
    const commit = await f.admitted({
      action: 'commit',
      operationId,
      targetSha256: commitSha256,
    })
    expect(await commit.capability()).toMatchObject({
      ok: true,
      capability: { action: 'commit', target_sha256: commitSha256 },
    })
  })

  it.each(['prepare', 'status'] as const)(
    'does not claim a new operation id for a refused %s challenge',
    async (action) => {
      const f = await fixture()
      const { admission } = await f.prepared()
      const operationId = randomUUID()

      expect(
        await f.challenge({
          action,
          operationId,
          targetSha256: digest(),
          admissionNonce: admission.challenge.admission_nonce,
        }),
      ).toEqual(denied)
      expect(f.memory.ledger.operations.has(operationId)).toBe(false)
      expect(f.memory.ledger.challenges.size).toBe(1)
      // The refused request pinned nothing, so another target may use the id.
      expect(
        await f.challenge({ action, operationId, targetSha256: digest() }),
      ).toMatchObject({ ok: true })
    },
  )

  it('keeps the earlier admission usable after a refused replay', async () => {
    const f = await fixture()
    const { operationId, targetSha256, admission } = await f.prepared()
    expect(
      await f.challenge({
        action: 'prepare',
        operationId,
        targetSha256,
        admissionNonce: admission.challenge.admission_nonce,
      }),
    ).toEqual(denied)
    expect(await admission.capability()).toMatchObject({ ok: true })
  })
})

describe('a failed configuration write is never reported as success', () => {
  it.each(['createOperation', 'insertChallenge'] as const)(
    'refuses a prepare when %s reports no write',
    async (name) => {
      const f = await fixture()
      f.control.refuse = name
      expect(
        await f.challenge({
          action: 'prepare',
          operationId: randomUUID(),
          targetSha256: digest(),
        }),
      ).toEqual(denied)
      expect(f.memory.ledger.operations.size).toBe(0)
      expect(f.memory.ledger.challenges.size).toBe(0)
    },
  )

  it.each(['pinCommit', 'insertChallenge'] as const)(
    'refuses a commit when %s reports no write',
    async (name) => {
      const f = await fixture()
      const { operationId } = await f.prepared()
      f.control.refuse = name
      expect(
        await f.challenge({
          action: 'commit',
          operationId,
          targetSha256: digest(),
        }),
      ).toEqual(denied)
      expect(
        f.memory.ledger.operations.get(operationId)?.commit_sha256,
      ).toBeNull()
      expect(f.memory.ledger.challenges.size).toBe(1)
    },
  )

  it.each(['pinCommit', 'insertChallenge'] as const)(
    'reports unavailable storage once when %s throws, keeping nothing',
    async (name) => {
      const f = await fixture()
      const { operationId } = await f.prepared()
      f.control.throwOn = name
      f.control.attempts = 0
      expect(
        await f.challenge({
          action: 'commit',
          operationId,
          targetSha256: digest(),
        }),
      ).toEqual(unavailable)
      expect(f.control.attempts).toBe(1)
      expect(
        f.memory.ledger.operations.get(operationId)?.commit_sha256,
      ).toBeNull()
      expect(f.memory.ledger.challenges.size).toBe(1)
    },
  )

  it('returns no challenge when its transaction does not commit', async () => {
    const f = await fixture()
    f.control.failCommit = true
    expect(
      await f.challenge({
        action: 'prepare',
        operationId: randomUUID(),
        targetSha256: digest(),
      }),
    ).toStrictEqual(unavailable)
    expect(f.control.attempts).toBe(1)
    expect(f.memory.ledger.operations.size).toBe(0)
    expect(f.memory.ledger.challenges.size).toBe(0)
  })

  it('withholds a signed capability when its transaction does not commit', async () => {
    const f = await fixture()
    const { admission } = await f.prepared()
    f.control.failCommit = true
    f.control.attempts = 0
    expect(await admission.capability()).toStrictEqual(unavailable)
    expect(f.control.attempts).toBe(1)
  })
})

describe('configuration capability role identity', () => {
  it.each(['owner', 'admin'] as const)(
    'signs the current %s role and the admitted revision',
    async (role) => {
      const f = await fixture(role)
      const { operationId, targetSha256, admission } = await f.prepared()
      const result = await admission.capability()
      if (!result.ok) throw new Error(`capability refused: ${result.reason}`)
      expect(result.capability).toMatchObject({
        role,
        account_id: f.authority.account_id,
        key_id: f.authority.key_id,
        operation_id: operationId,
        expected_revision: 7,
        target_sha256: targetSha256,
        capability_id: admission.challenge.capability_id,
      })
      expect(
        await verifyConfigurationCapability(
          result.capability,
          keys.issuer.publicKey,
        ),
      ).toBe(true)
    },
  )

  it.each([
    ['owner', 'admin'],
    ['admin', 'owner'],
  ] as const)(
    'refuses a challenge issued to %s after the role became %s, for good',
    async (before, after) => {
      const f = await fixture(before)
      const { admission } = await f.prepared()
      f.control.authority = { ...f.authority, role: after }
      expect(await admission.capability()).toEqual(denied)
      // The refusal consumed the challenge; the old role cannot revive it.
      f.control.authority = f.authority
      expect(await admission.capability()).toEqual(denied)
    },
  )

  it.each(['member', 'viewer'])(
    'writes nothing for the %s role',
    async (role) => {
      const f = await fixture()
      f.control.authority = { ...f.authority, role }
      expect(
        await f.challenge({
          action: 'prepare',
          operationId: randomUUID(),
          targetSha256: digest(),
        }),
      ).toEqual(denied)
      expect(f.memory.ledger.operations.size).toBe(0)
      expect(f.memory.ledger.challenges.size).toBe(0)
    },
  )
})

describe('configuration operation revision and target identity', () => {
  it.each(['prepare', 'commit', 'status', 'cancel'] as const)(
    'refuses %s under a revision other than the prepared one',
    async (action) => {
      const f = await fixture()
      const { operationId, targetSha256 } = await f.prepared()
      const before = structuredClone(f.memory.ledger)
      for (const expectedRevision of [6, 8])
        expect(
          await f.challenge({
            action,
            operationId,
            targetSha256,
            expectedRevision,
          }),
        ).toEqual(denied)
      expect(f.memory.ledger).toEqual(before)
    },
  )

  it.each(['prepare', 'status', 'cancel'] as const)(
    'refuses %s for a target other than the prepared one',
    async (action) => {
      const f = await fixture()
      const { operationId } = await f.prepared()
      expect(
        await f.challenge({ action, operationId, targetSha256: digest() }),
      ).toEqual(denied)
      expect(f.memory.ledger.challenges.size).toBe(1)
    },
  )

  it.each(['commit', 'cancel'] as const)(
    'never creates an operation from %s',
    async (action) => {
      const f = await fixture()
      expect(
        await f.challenge({
          action,
          operationId: randomUUID(),
          targetSha256: digest(),
        }),
      ).toEqual(denied)
      expect(f.memory.ledger.operations.size).toBe(0)
    },
  )

  it('admits only the first pinned commit hash', async () => {
    const f = await fixture()
    const { operationId } = await f.prepared()
    const commitSha256 = digest()
    await f.admitted({
      action: 'commit',
      operationId,
      targetSha256: commitSha256,
    })
    expect(
      await f.challenge({
        action: 'commit',
        operationId,
        targetSha256: digest(),
      }),
    ).toEqual(denied)
    expect(
      await f.challenge({
        action: 'commit',
        operationId,
        targetSha256: commitSha256,
      }),
    ).toMatchObject({ ok: true })
    expect(f.memory.ledger.operations.get(operationId)?.commit_sha256).toBe(
      commitSha256,
    )
  })

  it.each([
    ['account_id', 'synthetic-other'],
    ['agent_id', '11111111-1111-4111-8111-111111111111'],
    ['key_id', '11111111-1111-4111-8111-111111111111'],
    ['expected_revision', 8],
    ['target_sha256', 'A'.repeat(43)],
  ] as const)(
    'signs nothing when the ledger %s no longer matches the challenge',
    async (field, value) => {
      const f = await fixture()
      const { operationId, admission } = await f.prepared()
      const op = f.memory.ledger.operations.get(operationId)!
      f.memory.ledger.operations.set(operationId, { ...op, [field]: value })
      expect(await admission.capability()).toEqual(denied)
    },
  )
})

describe('configuration receipts against later admissions', () => {
  it('refuses new prepare and commit admissions once a receipt exists', async () => {
    const f = await fixture()
    const { operationId, targetSha256 } = await f.prepared()
    f.register(operationId)
    for (const action of ['prepare', 'commit'] as const)
      expect(await f.challenge({ action, operationId, targetSha256 })).toEqual(
        denied,
      )
    expect(
      f.memory.ledger.operations.get(operationId)?.commit_sha256,
    ).toBeNull()
    for (const action of ['status', 'cancel'] as const) {
      const admission = await f.admitted({ action, operationId, targetSha256 })
      expect(await admission.capability()).toMatchObject({
        ok: true,
        capability: { action },
      })
    }
  })

  it.each(['prepare', 'commit'] as const)(
    'signs no %s capability for a receipt that arrived after the challenge',
    async (action) => {
      const f = await fixture()
      const { operationId, admission } = await f.prepared()
      const pending =
        action === 'prepare'
          ? admission
          : await f.admitted({ action, operationId, targetSha256: digest() })
      f.register(operationId)
      expect(await pending.capability()).toEqual(denied)
    },
  )
})
