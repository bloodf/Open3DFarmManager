/**
 * #576: boundaries of the integration apps service. The store is an in-memory
 * double, so ownership, revocation and farm isolation inside PostgreSQL are
 * not proven here; these cases cover what the service itself accepts,
 * forwards and discloses.
 */
import { describe, expect, it } from 'vitest'
import {
  hashClientSecret,
  INTEGRATION_SCOPES,
  IntegrationAppsService,
  newClientCredential,
  secretMatches,
  validScopes,
  type IntegrationAppsStore,
  type IntegrationGrant,
  type NewGrant,
  type StoredCredential,
  type StoreFailure,
} from '../../apps/farm/server/services/integration-apps.ts'

const NOW = 70_000
const failures: StoreFailure[] = [
  'not-found',
  'invalid-input',
  'sandbox-violation',
  'printer-unavailable',
  'conflict',
]

const grantInput: NewGrant = {
  appId: 'app-a',
  farmId: 'farm-a',
  printerAssignmentId: 'assignment-a',
  scopes: ['printers:read', 'jobs:read'],
  requiresApproval: true,
}

const grant: IntegrationGrant = {
  id: 'grant-a',
  appId: 'app-a',
  farmId: 'farm-a',
  printerAssignmentId: 'assignment-a',
  scopes: ['printers:read'],
  requiresApproval: false,
  createdAt: 1,
  disabledAt: null,
  disabledReason: null,
}

/** Records every store call; each method answers with what the test supplies. */
function recording(answers: Partial<IntegrationAppsStore> = {}) {
  const calls: { method: string; args: unknown[] }[] = []
  const defaults: IntegrationAppsStore = {
    createApp: async () => 'not-found',
    revokeApp: async () => 'not-found',
    addCredential: async () => 'not-found',
    revokeCredential: async () => 'not-found',
    createGrant: async () => 'not-found',
    revokeGrant: async () => 'not-found',
    listApps: async () => null,
    listGrants: async () => null,
    findActiveCredential: async () => null,
    effectiveGrants: async () => [],
  }
  const merged = { ...defaults, ...answers }
  const store = Object.fromEntries(
    Object.entries(merged).map(([method, answer]) => [
      method,
      (...args: unknown[]) => {
        calls.push({ method, args })
        return (answer as (...input: unknown[]) => unknown)(...args)
      },
    ]),
  ) as unknown as IntegrationAppsStore
  return { calls, service: new IntegrationAppsService(store, () => NOW) }
}

/** Lists with holes, which `Array.prototype.every` silently skips. */
function sparseScopeLists(): unknown[][] {
  const trailingHole: unknown[] = ['printers:read']
  trailingHole.length = 2
  const leadingHole: unknown[] = []
  leadingHole[1] = 'control:emergency'
  return [new Array(1), trailingHole, leadingHole]
}

const refusedScopeLists: unknown[] = [
  undefined,
  null,
  'printers:read',
  [],
  ['*'],
  ['printers:read', 'printers:write'],
  ['printers:read', 'printers:read'],
  ['printers:read', undefined],
  ...sparseScopeLists(),
]

describe('requested scopes', () => {
  it('refuses a list with a hole instead of an explicit scope', () => {
    for (const [index, scopes] of sparseScopeLists().entries())
      expect(validScopes(scopes), `sparse list ${index}`).toBe(false)
  })

  it('never reaches the store with an invalid list', async () => {
    const { calls, service } = recording()
    for (const [index, scopes] of refusedScopeLists.entries())
      await expect(
        service.createGrant('owner-a', {
          ...grantInput,
          scopes: scopes as NewGrant['scopes'],
        }),
        `list ${index}`,
      ).resolves.toBe('invalid-input')
    expect(calls).toEqual([])
  })

  it('forwards a valid request without widening or rewriting it', async () => {
    const created = { ...grant }
    const { calls, service } = recording({
      createGrant: async () => created,
    })
    const input = structuredClone(grantInput)
    await expect(service.createGrant('owner-a', input)).resolves.toBe(created)
    expect(calls).toEqual([
      { method: 'createGrant', args: ['owner-a', grantInput, NOW] },
    ])
  })

  it('accepts the full declared list as an explicit owner choice', async () => {
    const { calls, service } = recording({ createGrant: async () => grant })
    await service.createGrant('owner-a', {
      appId: 'app-a',
      farmId: 'farm-a',
      scopes: [...INTEGRATION_SCOPES],
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.args[1]).toStrictEqual({
      appId: 'app-a',
      farmId: 'farm-a',
      scopes: [...INTEGRATION_SCOPES],
    })
  })
})

describe('owner operations', () => {
  it('returns each store refusal unchanged after a single attempt', async () => {
    for (const failure of failures) {
      const { calls, service } = recording({
        createApp: async () => failure,
        createGrant: async () => failure,
        revokeApp: async () => failure,
        revokeCredential: async () => failure,
        revokeGrant: async () => failure,
      })
      await expect(
        service.createApp('actor', {
          farmId: 'farm-a',
          name: 'Painel',
          sandbox: false,
        }),
      ).resolves.toBe(failure)
      await expect(service.createGrant('actor', grantInput)).resolves.toBe(
        failure,
      )
      await expect(service.revokeApp('actor', 'app-a')).resolves.toBe(failure)
      await expect(service.revokeCredential('actor', 'cred-a')).resolves.toBe(
        failure,
      )
      await expect(service.revokeGrant('actor', 'grant-a')).resolves.toBe(
        failure,
      )
      expect(calls.map((call) => call.method)).toEqual([
        'createApp',
        'createGrant',
        'revokeApp',
        'revokeCredential',
        'revokeGrant',
      ])
    }
  })

  it('keeps the actor and the farm restriction on every call', async () => {
    const { calls, service } = recording()
    await service.createApp('actor', {
      farmId: 'farm-a',
      name: 'Painel',
      sandbox: true,
    })
    await service.revokeApp('actor', 'app-a')
    await service.revokeCredential('actor', 'cred-a', 'farm-a')
    await service.revokeGrant('actor', 'grant-a', 'farm-a')
    await expect(service.listApps('actor', 'farm-a')).resolves.toBeNull()
    await expect(service.listGrants('actor', 'app-a')).resolves.toBeNull()
    expect(calls).toEqual([
      {
        method: 'createApp',
        args: [
          'actor',
          { farmId: 'farm-a', name: 'Painel', sandbox: true },
          NOW,
        ],
      },
      { method: 'revokeApp', args: ['actor', 'app-a', NOW] },
      {
        method: 'revokeCredential',
        args: ['actor', 'cred-a', NOW, 'farm-a'],
      },
      { method: 'revokeGrant', args: ['actor', 'grant-a', NOW, 'farm-a'] },
      { method: 'listApps', args: ['actor', 'farm-a'] },
      { method: 'listGrants', args: ['actor', 'app-a'] },
    ])
  })
})

describe('client secrets', () => {
  it('generates independent values and a digest of the secret only', () => {
    const first = newClientCredential()
    const second = newClientCredential()
    // 32 random bytes for the secret and 18 for the public identifier.
    expect(first.secret).toMatch(/^ofs_[A-Za-z0-9_-]{43}$/)
    expect(first.clientId).toMatch(/^ofc_[A-Za-z0-9_-]{24}$/)
    expect(first.secretHash).toBe(hashClientSecret(first.secret))
    expect(first.secretHash).not.toContain(first.secret.slice(4))
    expect(second.secret).not.toBe(first.secret)
    expect(second.clientId).not.toBe(first.clientId)
    expect(secretMatches(first.secretHash, first.secret)).toBe(true)
    expect(secretMatches(first.secretHash, second.secret)).toBe(false)
  })

  it('stores a SHA-256 digest', () => {
    expect(hashClientSecret('abc')).toBe(
      'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  it('refuses the digest, near misses and malformed stored values', () => {
    const secret = 'synthetic-secret'
    const stored = hashClientSecret(secret)
    for (const presented of [
      '',
      stored,
      stored.slice(7),
      secret + ' ',
      secret.toUpperCase(),
      secret.slice(0, -1),
    ])
      expect(secretMatches(stored, presented), presented).toBe(false)
    for (const malformed of [
      '',
      secret,
      stored.slice(7),
      stored.slice(0, -1),
      stored + '0',
      stored + '\n',
      'sha256:' + stored.slice(7).toUpperCase(),
      'sha256:' + '0'.repeat(64),
    ])
      expect(secretMatches(malformed, secret), malformed).toBe(false)
  })
})

describe('credential issue', () => {
  it('hands the store the digest and returns the secret once', async () => {
    const { calls, service } = recording({
      addCredential: async (_actor, appId, input, now) => ({
        id: 'cred-a',
        appId,
        clientId: input.clientId,
        createdAt: now,
        revokedAt: null,
      }),
    })
    const issued = await service.issueCredential('owner-a', 'app-a')
    if (typeof issued === 'string') throw new Error(issued)
    expect(calls).toEqual([
      {
        method: 'addCredential',
        args: [
          'owner-a',
          'app-a',
          {
            clientId: issued.credential.clientId,
            secretHash: hashClientSecret(issued.secret),
          },
          NOW,
        ],
      },
    ])
    expect(JSON.stringify(calls)).not.toContain(issued.secret)
    expect(Object.keys(issued).sort()).toEqual(['credential', 'secret'])
    expect(JSON.stringify(issued.credential)).not.toContain(issued.secret)
    expect(JSON.stringify(issued.credential)).not.toContain('sha256:')
  })

  it('discloses no secret when the store refuses', async () => {
    for (const failure of failures) {
      const { calls, service } = recording({
        addCredential: async () => failure,
      })
      await expect(service.issueCredential('actor', 'app-a')).resolves.toBe(
        failure,
      )
      expect(calls).toHaveLength(1)
    }
  })

  it('propagates an uncertain store failure without issuing again', async () => {
    const outage = new Error('synthetic outage')
    const { calls, service } = recording({
      addCredential: async () => {
        throw outage
      },
    })
    await expect(service.issueCredential('owner-a', 'app-a')).rejects.toBe(
      outage,
    )
    expect(calls).toHaveLength(1)
  })
})

describe('client authentication', () => {
  const secret = 'synthetic-secret'
  const stored: StoredCredential = {
    id: 'cred-a',
    appId: 'app-a',
    clientId: 'client-a',
    secretHash: hashClientSecret(secret),
    createdAt: 1,
    revokedAt: null,
  }
  const store = () =>
    recording({
      findActiveCredential: async (clientId) =>
        clientId === stored.clientId ? stored : null,
      effectiveGrants: async () => [grant],
    })

  it('returns only the app and its effective grants', async () => {
    const { calls, service } = store()
    await expect(
      service.authenticate(stored.clientId, secret),
    ).resolves.toStrictEqual({ appId: 'app-a', grants: [grant] })
    expect(calls).toEqual([
      { method: 'findActiveCredential', args: ['client-a'] },
      { method: 'effectiveGrants', args: ['app-a'] },
    ])
  })

  it('reads no grants for a wrong secret or an unknown client', async () => {
    for (const [clientId, presented] of [
      [stored.clientId, 'wrong-secret'],
      [stored.clientId, stored.secretHash],
      [stored.clientId, ''],
      // Also what a revoked app or credential looks like to the service.
      ['client-gone', secret],
    ] as const) {
      const { calls, service } = store()
      await expect(
        service.authenticate(clientId, presented),
      ).resolves.toBeNull()
      expect(calls).toEqual([
        { method: 'findActiveCredential', args: [clientId] },
      ])
    }
  })

  it('invents no grant when none is effective', async () => {
    const { service } = recording({
      findActiveCredential: async () => stored,
    })
    await expect(
      service.authenticate(stored.clientId, secret),
    ).resolves.toStrictEqual({ appId: 'app-a', grants: [] })
  })
})
