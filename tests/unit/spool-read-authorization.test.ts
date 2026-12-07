import { generateKeyPairSync } from 'node:crypto'
import type { Sql } from 'postgres'
import { describe, expect, it } from 'vitest'
import { PostgresSignallingAuthorization } from '../../apps/farm/server/storage/postgres-signalling-authorization.ts'
import { connectorKeyBinding } from '../../apps/farm/server/utils/connector-credentials.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'

const farmId = '11111111-1111-4111-8111-111111111111'
const agentId = '22222222-2222-4222-8222-222222222222'
const keyId = '33333333-3333-4333-8333-333333333333'
const assignmentId = '44444444-4444-4444-8444-444444444444'
const jti = '55555555-5555-4555-8555-555555555555'
const scope = { sessionRecordId: 'session', farmId, agentId, keyId }
const config = {
  issuer: 'farm',
  origin: 'https://farm.example',
  audience: 'https://farm.example',
  idleTimeoutMs: 1_800_000,
}

async function fixture(role = 'operator') {
  const jwk = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  }).publicKey.export({ format: 'jwk' })
  const browser = await validateBrowserDevicePublicKey({
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
  })
  const spki = generateKeyPairSync('ed25519')
    .publicKey.export({ format: 'der', type: 'spki' })
    .toString('base64url')
  const connector = await connectorKeyBinding(spki)
  const state = {
    role,
    membershipRevoked: false,
    keyRevoked: false,
    connectorRevoked: false,
    assignmentRevoked: false,
    disabled: false,
    sessionRevoked: false,
    expiresAt: 100_000,
    credentialExpiresAt: 90,
    finalTime: 2_000,
  }
  const queries: string[] = []
  let observations = 0
  let committed = false
  const tx = async (parts: TemplateStringsArray, ...values: unknown[]) => {
    const query = parts.join('?')
    queries.push(query)
    if (query.startsWith('SET LOCAL')) return []
    if (query.includes('observe_signalling_session_expiry')) {
      observations++
      return [
        {
          observed_at:
            values[0] === scope.sessionRecordId
              ? observations === 1
                ? 1_000
                : state.finalTime
              : null,
        },
      ]
    }
    if (query.includes('FROM farm.session_accounts'))
      return [{ id: 'account', sessionVersion: 1, disabled: state.disabled }]
    if (query.includes('FROM farm.account_sessions'))
      return [
        {
          id: 'session',
          accountId: 'account',
          accountVersion: 1,
          createdAt: 0,
          lastSeenAt: 500,
          absoluteExpiresAt: state.expiresAt,
          revokedAt: state.sessionRevoked ? 800 : null,
        },
      ]
    if (query.includes('FROM farm.memberships'))
      return values[0] === farmId
        ? [
            {
              role: state.role,
              revoked_at: state.membershipRevoked ? 800 : null,
            },
          ]
        : []
    if (query.includes('FROM farm.browser_device_keys'))
      return values[0] === keyId
        ? [
            {
              public_key: browser.publicKey,
              thumbprint: browser.thumbprint,
              status: 'approved',
              revoked_at: state.keyRevoked ? 800 : null,
              approved_at: 500,
            },
          ]
        : []
    if (query.includes('FROM farm.connector_enrollments'))
      return values[0] === agentId
        ? [
            {
              farm_id: farmId,
              public_key_spki: spki,
              fingerprint: connector.fingerprint,
              status: 'approved',
            },
          ]
        : []
    if (query.includes('FROM farm.connector_credentials'))
      return [
        {
          jti,
          farm_id: farmId,
          ...connector,
          issuer: config.issuer,
          audience: config.audience,
          issued_at: 0,
          expires_at: state.credentialExpiresAt,
        },
      ]
    if (query.includes('to_regclass')) return [{ allowed: false }]
    if (query.includes('FROM farm.connector_revocations'))
      return state.connectorRevoked ? [{ agent_id: agentId }] : []
    if (query.includes('FROM farm.printer_assignments'))
      return state.assignmentRevoked
        ? []
        : [
            {
              id: assignmentId,
              farm_id: farmId,
              agent_id: agentId,
              printer_key: 'printer',
              revoked_at: null,
            },
          ]
    throw new Error(`Unexpected query: ${query}`)
  }
  const sql = {
    begin: async (run: (transaction: typeof tx) => Promise<unknown>) => {
      observations = 0
      const result = await run(tx)
      committed = true
      return result
    },
  } as unknown as Sql
  return {
    reader: new PostgresSignallingAuthorization(sql, config),
    state,
    queries,
    browser,
    connector,
    committed: () => committed,
  }
}

describe('inactive expanded spool read authorization', () => {
  it.each(['owner', 'admin', 'operator'])(
    'authorizes %s using the exact verified context and database lifetime',
    async (role) => {
      const f = await fixture(role)
      const digest = await assignmentSetDigest({ farmId, agentId }, [
        { assignmentId, agentId, printerKey: 'printer' },
      ])
      expect(await f.reader.authorizeExpandedSpoolRead(scope)).toEqual({
        ok: true,
        permission: 'expanded-current-spool-read',
        scope,
        observedAt: 2_000,
        authority: {
          farm_id: farmId,
          agent_id: agentId,
          account_id: 'account',
          key_id: keyId,
          browser_public_key: f.browser.publicKey,
          browser_thumbprint: f.browser.thumbprint,
          connector_public_key_spki: expect.any(String),
          connector_fingerprint: f.connector.fingerprint,
          credential_jti: jti,
          assignment_count: 1,
          assignment_digest: digest.digest,
          origin: config.origin,
          audience: config.audience,
          validUntil: 90_000,
        },
      })
      expect(f.committed()).toBe(true)
      expect(
        f.queries.filter((q) =>
          q.includes('observe_signalling_session_expiry'),
        ),
      ).toHaveLength(2)
      expect(
        f.queries.find((q) => q.includes('FROM farm.memberships')),
      ).toContain('FOR SHARE')
    },
  )

  it.each(['viewer', 'unknown', 'OPERATOR'])(
    'denies %s without leaking context',
    async (role) => {
      const f = await fixture(role)
      expect(await f.reader.authorizeExpandedSpoolRead(scope)).toEqual({
        ok: false,
        reason: 'denied',
      })
      expect(f.committed()).toBe(true)
    },
  )

  it('preserves legacy viewer authority and its strict field shape', async () => {
    const f = await fixture('viewer')
    const result = await f.reader.authorize(scope)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected legacy viewer authorization')
    expect(Object.keys(result).sort()).toEqual([
      'authority',
      'observedAt',
      'ok',
    ])
    expect(Object.keys(result.authority).sort()).toEqual([
      'account_id',
      'agent_id',
      'assignment_count',
      'assignment_digest',
      'audience',
      'browser_public_key',
      'browser_thumbprint',
      'connector_fingerprint',
      'connector_public_key_spki',
      'credential_jti',
      'farm_id',
      'key_id',
      'origin',
      'validUntil',
    ])
  })

  it.each([
    'membershipRevoked',
    'keyRevoked',
    'connectorRevoked',
    'assignmentRevoked',
    'disabled',
    'sessionRevoked',
  ] as const)('denies current %s', async (field) => {
    const f = await fixture()
    f.state[field] = true
    expect(await f.reader.authorizeExpandedSpoolRead(scope)).toEqual({
      ok: false,
      reason: 'denied',
    })
  })

  it.each([
    'sessionRecordId',
    'farmId',
    'agentId',
    'keyId',
    'cameraPrinterId',
  ] as const)('denies wrong %s', async (field) => {
    const f = await fixture()
    expect(
      await f.reader.authorizeExpandedSpoolRead({
        ...scope,
        [field]: field === 'sessionRecordId' ? 'foreign-session' : jti,
      }),
    ).toEqual({ ok: false, reason: 'denied' })
  })

  it.each([
    { expiresAt: 2_000 },
    { credentialExpiresAt: 2 },
    { finalTime: 1_800_500, expiresAt: 2_000_000, credentialExpiresAt: 2_000 },
    { finalTime: 999 },
  ])('denies expired or regressed database observations %j', async (change) => {
    const f = await fixture()
    Object.assign(f.state, change)
    expect(await f.reader.authorizeExpandedSpoolRead(scope)).toEqual({
      ok: false,
      reason: 'denied',
    })
    expect(f.committed()).toBe(true)
  })

  it('caps validity at the session deadline even with a longer Connector credential', async () => {
    const f = await fixture()
    f.state.expiresAt = 3_000
    const result = await f.reader.authorizeExpandedSpoolRead({
      ...scope,
      cameraPrinterId: assignmentId,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected current authorization')
    expect(result.authority.validUntil).toBe(3_000)
    expect(result.scope).toEqual({ ...scope, cameraPrinterId: assignmentId })
  })

  it.each([{ role: 'owner' }, { acknowledged: true }])(
    'rejects browser authority fields %j before querying',
    async (extra) => {
      const f = await fixture()
      expect(
        await f.reader.authorizeExpandedSpoolRead({ ...scope, ...extra }),
      ).toEqual({ ok: false, reason: 'denied' })
      expect(f.queries).toEqual([])
    },
  )

  it('denies storage failure with the same non-disclosing result', async () => {
    const reader = new PostgresSignallingAuthorization(
      {
        begin: async () => {
          throw new Error('offline')
        },
      } as unknown as Sql,
      config,
    )
    expect(await reader.authorizeExpandedSpoolRead(scope)).toEqual({
      ok: false,
      reason: 'denied',
    })
  })
})
