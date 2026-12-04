/**
 * Boundaries of the Connector library download: credential and proof expiry,
 * farm and token binding, range refusal and failures before any byte is sent.
 * Every port is an in-process stand-in: no server, network or database.
 */
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
  type KeyObject,
} from 'node:crypto'
import { Readable } from 'node:stream'
import { setImmediate as tick } from 'node:timers/promises'
import { describe, expect, test } from 'vitest'
import {
  CONNECTOR_LIBRARY_PROOF_HEADER,
  CONNECTOR_LIBRARY_SIGNATURE_HEADER,
  connectorLibraryProofPayload,
  type ConnectorLibraryProof,
} from '../../packages/farm-protocol/src/connector-library-proof.ts'
import { issueConnectorCredential } from '../../apps/farm/server/utils/connector-credentials.ts'
import { BlobStoreError } from '../../apps/farm/server/utils/library/blob-store.ts'
import {
  createConnectorLibraryAuthenticator,
  createConnectorLibraryDownload,
  type ConnectorLibraryDownloadDeps,
  type DownloadAuditEntry,
  type LibraryBlobRecord,
} from '../../apps/farm/server/utils/library/connector-download.ts'

const farm = randomUUID()
const otherFarm = randomUUID()
const agent = randomUUID()
const sha = createHash('sha256').update('G28\n').digest('hex')

/** Whole seconds, so credential and proof boundaries are exact. */
const ISSUED = 1_800_000_000
const TTL_SECONDS = 600
const NOW = (ISSUED + 10) * 1000

async function credentials() {
  const issuer = (await crypto.subtle.generateKey('Ed25519', true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair
  const connector = generateKeyPairSync('ed25519')
  const publicKeySpki = connector.publicKey
    .export({ format: 'der', type: 'spki' })
    .toString('base64url')
  const policy = {
    issuer: 'https://farm.test',
    audience: 'connector-telemetry',
    ttlSeconds: TTL_SECONDS,
  }
  const token = await issueConnectorCredential({
    ...policy,
    kid: 'k1',
    privateKey: issuer.privateKey,
    agentId: agent,
    farmId: farm,
    publicKeySpki,
    nowSeconds: ISSUED,
    jti: randomUUID(),
  })
  const state = { at: NOW, status: 'approved' as string | null }
  const authenticate = createConnectorLibraryAuthenticator({
    credentials: {
      ...policy,
      publicKeys: new Map([['k1', issuer.publicKey]]),
    },
    // The same key is enrolled in both farms, so only the claims bind a farm.
    enrollments: {
      find: async () =>
        state.status === null ? null : { status: state.status, publicKeySpki },
    },
    now: () => state.at,
  })

  function headers(
    claims: Partial<ConnectorLibraryProof> = {},
    options: { key?: KeyObject; farmId?: string; agentId?: string } = {},
  ) {
    const proof: ConnectorLibraryProof = {
      v: 1,
      purpose: 'connector-library',
      agent_id: agent,
      farm_id: farm,
      token_hash: createHash('sha256').update(token).digest('base64url'),
      nonce: randomBytes(32).toString('base64url'),
      issued_at: state.at,
      expires_at: state.at + 30_000,
      ...claims,
    }
    // Signed bytes and header bytes both come from the same claims.
    const payload = Buffer.from(connectorLibraryProofPayload(proof))
    return new Headers({
      authorization: `Bearer ${token}`,
      'x-connector-agent': options.agentId ?? agent,
      'x-connector-farm': options.farmId ?? farm,
      [CONNECTOR_LIBRARY_PROOF_HEADER]: payload
        .subarray(payload.indexOf(0) + 1)
        .toString('base64url'),
      [CONNECTOR_LIBRARY_SIGNATURE_HEADER]: sign(
        null,
        payload,
        options.key ?? connector.privateKey,
      ).toString('base64url'),
    })
  }
  return { authenticate, headers, state }
}

const identity = { agentId: agent, farmId: farm }

describe('Connector download authentication', () => {
  test('a proof is refused from the instant it expires', async () => {
    const f = await credentials()
    const at = f.state.at
    expect(
      await f.authenticate(
        f.headers({ issued_at: at - 30_000, expires_at: at }),
      ),
    ).toBeNull()
    expect(
      await f.authenticate(
        f.headers({ issued_at: at - 30_000, expires_at: at + 1 }),
      ),
    ).toEqual(identity)
  })

  test('a proof from the future is accepted only within the clock skew', async () => {
    const f = await credentials()
    const at = f.state.at
    expect(
      await f.authenticate(
        f.headers({ issued_at: at + 30_001, expires_at: at + 60_000 }),
      ),
    ).toBeNull()
    expect(
      await f.authenticate(
        f.headers({ issued_at: at + 30_000, expires_at: at + 90_000 }),
      ),
    ).toEqual(identity)
  })

  test('a fresh proof does not extend an expired credential', async () => {
    const f = await credentials()
    f.state.at = (ISSUED + TTL_SECONDS) * 1000
    expect(await f.authenticate(f.headers())).toBeNull()
    f.state.at -= 1000
    expect(await f.authenticate(f.headers())).toEqual(identity)
  })

  test('proof and credential are bound to one farm, agent and token', async () => {
    const f = await credentials()
    const otherHash = createHash('sha256').update('other').digest('base64url')
    for (const claims of [
      { farm_id: otherFarm },
      { agent_id: randomUUID() },
      { token_hash: otherHash },
    ])
      expect(await f.authenticate(f.headers(claims))).toBeNull()
    // A proof restating another farm cannot move the credential there.
    expect(
      await f.authenticate(
        f.headers({ farm_id: otherFarm }, { farmId: otherFarm }),
      ),
    ).toBeNull()
    const otherAgent = randomUUID()
    expect(
      await f.authenticate(
        f.headers({ agent_id: otherAgent }, { agentId: otherAgent }),
      ),
    ).toBeNull()
  })

  test('only a currently approved enrollment authenticates', async () => {
    const f = await credentials()
    for (const status of [null, 'pending', 'revoked']) {
      f.state.status = status
      expect(await f.authenticate(f.headers())).toBeNull()
    }
  })

  test('a refused signature does not consume the nonce', async () => {
    const f = await credentials()
    const nonce = randomBytes(32).toString('base64url')
    const stranger = generateKeyPairSync('ed25519').privateKey
    expect(
      await f.authenticate(f.headers({ nonce }, { key: stranger })),
    ).toBeNull()
    const genuine = f.headers({ nonce })
    expect(await f.authenticate(genuine)).toEqual(identity)
    expect(await f.authenticate(genuine)).toBeNull()
  })
})

function setup(overrides: Partial<ConnectorLibraryDownloadDeps> = {}) {
  const calls: string[] = []
  const audits: DownloadAuditEntry[] = []
  let blob: LibraryBlobRecord | null = {
    storageLocation: 'server',
    sizeBytes: 10,
  }
  const streams: Readable[] = []
  const deps: ConnectorLibraryDownloadDeps = {
    authenticate: async () => {
      calls.push('authenticate')
      return identity
    },
    findBlob: async (farmId, hash) => {
      calls.push(`find ${farmId} ${hash}`)
      return blob
    },
    blobs: {
      read: async (hash, range) => {
        calls.push(`read ${hash}`)
        const stream = new Readable({ read() {} })
        streams.push(stream)
        return { size: 10, range, stream }
      },
    },
    audit: async (entry) => void audits.push(entry),
    ...overrides,
  }
  return {
    download: createConnectorLibraryDownload(deps),
    calls,
    audits,
    streams,
    setBlob: (next: LibraryBlobRecord | null) => (blob = next),
  }
}

const noHeaders = () => new Headers()
const auditDown = async () => {
  throw new Error('audit down')
}
const unavailable = {
  status: 503,
  headers: { 'cache-control': 'no-store' },
  body: { error: 'Biblioteca indisponível.' },
}

describe('Connector download refusals', () => {
  test('a malformed hash is refused before authentication', async () => {
    const f = setup()
    for (const hash of ['', sha.slice(1), `${sha}0`, `${sha}\n`])
      expect((await f.download(hash, noHeaders())).status).toBe(400)
    expect(f.calls).toEqual([])
    expect(f.audits).toEqual([])
  })

  test('the lookup is bound to the authenticated farm and requested hash', async () => {
    const f = setup()
    f.setBlob(null)
    const response = await f.download(
      sha,
      new Headers({ 'x-connector-farm': otherFarm }),
    )
    expect(response.status).toBe(404)
    expect(f.calls).toEqual(['authenticate', `find ${farm} ${sha}`])
    expect(f.audits).toMatchObject([
      { farmId: farm, agentId: agent, sha256: sha, outcome: 'not-found' },
    ])
  })

  test.each([
    '',
    'bytes=',
    'bytes=-',
    'bytes=-0',
    'bytes=5-4',
    'bytes=10-',
    'bytes=0-1,3-4',
    'items=0-1',
    'bytes=9007199254740992-',
  ])('range %j is refused before the store is opened', async (range) => {
    const f = setup()
    const response = await f.download(sha, new Headers({ range }))
    expect(response.status).toBe(416)
    expect(response.headers['content-range']).toBe('bytes */10')
    expect(f.streams).toEqual([])
    expect(f.audits).toMatchObject([
      { outcome: 'bad-range', range: null, bytes: 0 },
    ])
  })

  test('no range of an empty file is satisfiable', async () => {
    const f = setup()
    f.setBlob({ storageLocation: 'server', sizeBytes: 0 })
    for (const range of ['bytes=0-', 'bytes=-1'])
      expect((await f.download(sha, new Headers({ range }))).status).toBe(416)
    expect(f.streams).toEqual([])
  })

  const server = { storageLocation: 'server', sizeBytes: 10 } as const
  test.each<[string, LibraryBlobRecord | null, string | null, number]>([
    ['not found', null, null, 30],
    [
      'kept on Connector',
      { ...server, storageLocation: 'connector' },
      null,
      30,
    ],
    ['bad range', server, 'bytes=10-', 30],
    ['rate limited', server, null, 1],
  ])(
    'an unwritable audit answers 503 when %s',
    async (_name, record, range, perMinute) => {
      let down = false
      const f = setup({
        perMinute,
        audit: async () => {
          if (down) await auditDown()
        },
      })
      // Spends the only token of the rate-limited case.
      await f.download(sha, noHeaders())
      f.setBlob(record)
      down = true
      await expect(
        f.download(sha, new Headers(range === null ? {} : { range })),
      ).resolves.toEqual(unavailable)
    },
  )
})

describe('Connector download store failures', () => {
  const missing = {
    read: async () => {
      throw new BlobStoreError('not-found', 'Blob not found')
    },
  }

  test('a file missing from the store is audited as not found', async () => {
    const f = setup({ blobs: missing })
    const response = await f.download(sha, noHeaders())
    expect(response.status).toBe(404)
    expect(response.body).toEqual({ error: 'Arquivo não encontrado.' })
    expect(f.audits).toMatchObject([
      { outcome: 'not-found', range: null, bytes: 0 },
    ])
  })

  test('a missing file with an unwritable audit answers 503', async () => {
    const f = setup({ blobs: missing, audit: auditDown })
    await expect(f.download(sha, noHeaders())).resolves.toEqual(unavailable)
  })

  test('a stream that fails while the audit is written is not served', async () => {
    const stream = new Readable({ read() {} })
    const f = setup({
      blobs: {
        read: async (_hash, range) => ({ size: 10, range, stream }),
      },
      audit: async () => {
        stream.destroy(new Error('EACCES'))
        await tick()
      },
    })
    await expect(f.download(sha, noHeaders())).resolves.toEqual(unavailable)
  })
})
