import { generateKeyPairSync } from 'node:crypto'
import postgres from 'postgres'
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
    commitFailure: false,
    clockTime: 2_000,
    commitDuration: 0,
    queryFailure: false,
    assignmentCount: 1,
    printerKey: 'printer',
    currentJti: jti,
    currentSpki: spki,
    browserThumbprint: browser.thumbprint,
  }
  const queries: string[] = []
  let observations = 0
  let committed = false
  const tx = async (parts: TemplateStringsArray, ...values: unknown[]) => {
    const query = parts.join('?')
    queries.push(query)
    if (state.queryFailure) throw new Error('query failed')
    if (
      query.includes('observe_signalling_session_expiry') ||
      query.includes('FROM farm.account_sessions') ||
      query.includes('FROM farm.session_accounts')
    )
      expect(values).toEqual(['session'])
    if (query.includes('FROM farm.memberships'))
      expect(values).toEqual([farmId, 'account'])
    if (query.includes('FROM farm.browser_device_keys'))
      expect(values).toEqual([keyId, farmId, 'account'])
    if (
      query.includes('FROM farm.connector_enrollments') ||
      query.includes('FROM farm.connector_credentials')
    )
      expect(values).toEqual([agentId])
    if (query.includes('FROM farm.connector_revocations'))
      expect(values).toEqual([agentId, state.currentJti, state.currentJti])
    if (query.includes('FROM farm.printer_assignments')) {
      expect(values).toEqual([farmId, agentId])
      expect(query).toContain('ORDER BY id LIMIT 17')
    }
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
              thumbprint: state.browserThumbprint,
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
              public_key_spki: state.currentSpki,
              fingerprint: connector.fingerprint,
              status: 'approved',
            },
          ]
        : []
    if (query.includes('FROM farm.connector_credentials'))
      return [
        {
          jti: state.currentJti,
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
        : Array.from({ length: state.assignmentCount }, (_, index) => ({
            id:
              index === 0
                ? assignmentId
                : `55555555-4444-4444-8444-${String(index).padStart(12, '0')}`,
            farm_id: farmId,
            agent_id: agentId,
            printer_key: index === 0 ? state.printerKey : `printer-${index}`,
            revoked_at: null,
          }))
    throw new Error(`Unexpected query: ${query}`)
  }
  const sql = postgres({ max: 1 })
  Object.defineProperty(sql, 'begin', {
    value: async (run: (transaction: typeof tx) => Promise<unknown>) => {
      observations = 0
      committed = false
      const result = await run(tx)
      if (state.commitFailure) throw new Error('commit failed')
      state.clockTime += state.commitDuration
      committed = true
      return result
    },
  })
  return {
    reader: new PostgresSignallingAuthorization(sql, config, {
      wall: () => state.clockTime,
      monotonic: () => state.clockTime - 1_900,
    }),
    state,
    queries,
    browser,
    connector,
    committed: () => committed,
  }
}

async function boundFixture(role = 'operator', assignmentCount = 1) {
  const f = await fixture(role)
  f.state.assignmentCount = assignmentCount
  const bound = await f.reader.authorize(scope)
  if (!bound.ok) throw new Error('Expected initial binding')
  return {
    ...f,
    input: {
      scope,
      expectedBoundBinding: bound.authority,
      selectedAssignment: { assignmentId, agentId, printerKey: 'printer' },
    },
  }
}

describe('inactive inventory issuance server observation', () => {
  it.each(['operator', 'admin', 'owner'])(
    'returns exact current %s facts after commit',
    async (role) => {
      const f = await boundFixture(role)
      const result = await f.reader.observeInventoryIssuance(f.input)
      expect(result).toEqual({
        ok: true,
        farmRole: role,
        scope,
        assignments: [{ assignmentId, agentId, printerKey: 'printer' }],
        selectedAssignment: { assignmentId, agentId, printerKey: 'printer' },
        authority: f.input.expectedBoundBinding,
        finalObservedAt: 2_000,
        aggregateAuthorityBudget: {
          observedAt: 2_000,
          validUntil: 90_000,
          monotonicDeadline: 88_100,
        },
      })
      expect(f.committed()).toBe(true)
    },
  )

  it('returns the complete admitted set when selecting a different current printer', async () => {
    const f = await boundFixture('operator', 2)
    const selectedAssignment = {
      assignmentId: '55555555-4444-4444-8444-000000000001',
      agentId,
      printerKey: 'printer-1',
    }
    const result = await f.reader.observeInventoryIssuance({
      ...f.input,
      selectedAssignment,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected observation')
    expect(result.selectedAssignment).toEqual(selectedAssignment)
    expect(result.assignments).toEqual([
      { assignmentId, agentId, printerKey: 'printer' },
      selectedAssignment,
    ])
    expect(result.authority.assignment_count).toBe(2)
    expect(result.authority.assignment_digest).toBe(
      (
        await assignmentSetDigest({ farmId, agentId }, [
          { assignmentId, agentId, printerKey: 'printer' },
          selectedAssignment,
        ])
      ).digest,
    )
    expect(
      await f.reader.observeInventoryIssuance({
        ...f.input,
        selectedAssignment: { ...selectedAssignment, printerKey: 'printer' },
      }),
    ).toEqual({ ok: false, reason: 'denied' })
  })
  it('preserves viewer legacy reads while denying issuance', async () => {
    const f = await boundFixture('viewer')
    expect(await f.reader.observeInventoryIssuance(f.input)).toEqual({
      ok: false,
      reason: 'denied',
    })
    const legacy = await f.reader.authorize(scope)
    expect(legacy).toEqual({
      ok: true,
      authority: f.input.expectedBoundBinding,
      observedAt: 2_000,
    })
    const expanded = await f.reader.authorizeExpandedSpoolRead(scope)
    expect(expanded).toEqual({ ok: false, reason: 'denied' })
  })
  it.each([
    'membershipRevoked',
    'keyRevoked',
    'connectorRevoked',
    'assignmentRevoked',
    'disabled',
    'sessionRevoked',
    'queryFailure',
    'commitFailure',
  ] as const)('denies %s without facts', async (field) => {
    const f = await boundFixture()
    f.state[field] = true
    expect(await f.reader.observeInventoryIssuance(f.input)).toEqual({
      ok: false,
      reason: 'denied',
    })
  })
  it.each([
    { currentJti: keyId },
    { currentSpki: 'invalid' },
    { browserThumbprint: 'changed' },
    { printerKey: 'changed' },
    { assignmentCount: 0 },
    { assignmentCount: 17 },
    { finalTime: 90_000 },
    { finalTime: 999 },
    { expiresAt: 2_000 },
    { credentialExpiresAt: 2 },
    { role: 'viewer' },
    { role: 'unknown' },
    { finalTime: 1_800_500, expiresAt: 2_000_000, credentialExpiresAt: 2_000 },
  ])('denies changed locked facts or final expiry %j', async (change) => {
    const f = await boundFixture()
    Object.assign(f.state, change)
    expect(await f.reader.observeInventoryIssuance(f.input)).toEqual({
      ok: false,
      reason: 'denied',
    })
  })
  it.each([
    'account_id',
    'key_id',
    'farm_id',
    'agent_id',
    'browser_thumbprint',
    'connector_public_key_spki',
    'connector_fingerprint',
    'credential_jti',
    'assignment_digest',
    'origin',
    'audience',
  ] as const)('compares bound %s to actual snapshot', async (field) => {
    const f = await boundFixture()
    f.input.expectedBoundBinding[field] = 'changed'
    expect(await f.reader.observeInventoryIssuance(f.input)).toEqual({
      ok: false,
      reason: 'denied',
    })
  })
  it.each(['assignmentId', 'agentId', 'printerKey'] as const)(
    'compares selected %s to actual locked set',
    async (field) => {
      const f = await boundFixture()
      f.input.selectedAssignment[field] =
        field === 'printerKey' ? 'foreign' : jti
      expect(await f.reader.observeInventoryIssuance(f.input)).toEqual({
        ok: false,
        reason: 'denied',
      })
    },
  )
  it('returns current role and lifetime rather than stale bound values', async () => {
    const f = await boundFixture('owner')
    f.state.role = 'operator'
    f.state.expiresAt = 3_000
    const result = await f.reader.observeInventoryIssuance(f.input)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected observation')
    expect(result.farmRole).toBe('operator')
    expect(result.authority.validUntil).toBe(3_000)
    expect(result.aggregateAuthorityBudget.validUntil).toBe(3_000)
  })
  it('denies when the aggregate authority expires during commit', async () => {
    const f = await boundFixture()
    f.state.commitDuration = 88_000
    expect(await f.reader.observeInventoryIssuance(f.input)).toEqual({
      ok: false,
      reason: 'denied',
    })
    expect(f.committed()).toBe(true)
  })
  it('checks assignment count and browser public key independently of other bound facts', async () => {
    const f = await boundFixture()
    f.input.expectedBoundBinding.assignment_count = 2
    expect(await f.reader.observeInventoryIssuance(f.input)).toEqual({
      ok: false,
      reason: 'denied',
    })
    f.input.expectedBoundBinding.assignment_count = 1
    const other = await fixture()
    f.input.expectedBoundBinding.browser_public_key = other.browser.publicKey
    expect(await f.reader.observeInventoryIssuance(f.input)).toEqual({
      ok: false,
      reason: 'denied',
    })
  })
  it('preserves literal legacy result shapes for an operator', async () => {
    const f = await boundFixture()
    const result = await f.reader.authorizeExpandedSpoolRead(scope)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected expanded authorization')
    expect(Object.keys(result).sort()).toEqual([
      'authority',
      'observedAt',
      'ok',
      'permission',
      'scope',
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
    'sessionRecordId',
    'farmId',
    'agentId',
    'keyId',
    'cameraPrinterId',
  ] as const)('denies foreign scope %s', async (field) => {
    const f = await boundFixture()
    expect(
      await f.reader.observeInventoryIssuance({
        ...f.input,
        scope: {
          ...scope,
          [field]: field === 'sessionRecordId' ? 'foreign' : jti,
        },
      }),
    ).toEqual({ ok: false, reason: 'denied' })
  })
  it('rejects client role in the scope before querying', async () => {
    const f = await boundFixture()
    const before = f.queries.length
    const untrustedScope = { ...scope, role: 'owner' }
    expect(
      await f.reader.observeInventoryIssuance({
        ...f.input,
        scope: untrustedScope,
      }),
    ).toEqual({ ok: false, reason: 'denied' })
    expect(f.queries).toHaveLength(before)
  })
})
