import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  INTEGRATION_SCOPES,
  type IntegrationScope,
} from '../../apps/farm/app/utils/integration-scopes.ts'
import {
  hashClientSecret,
  type IntegrationGrant,
  validScopes,
} from '../../apps/farm/server/services/integration-apps.ts'
import {
  IntegrationAuth,
  type IntegrationAuthStore,
  parseIntegrationTokenConfig,
} from '../../apps/farm/server/utils/integration-auth.ts'

// The UI module only declares the labels. Refusal of bad input belongs to the
// server consumers of that list, so they are exercised here through it.

const clientId = 'ofc_bounds_test_only'
const secret = 'bounds-fixture-secret'
const NOW = 50_000

const lookalikes: string[] = [
  '',
  ' ',
  'printers',
  'printers:',
  ':read',
  'printers:write',
  'plates:read',
  'camera:control',
  'control',
  'control:*',
  '*',
  'Jobs:Start',
  'CONTROL:BASIC',
  ' jobs:start',
  'jobs:start ',
  'jobs:start\n',
  'jobs:start\u0000',
  'jobs:start​',
  'jobs：start',
  'jobs:start:extra',
  'jobs:read jobs:start',
  'jobs:read,jobs:start',
  '__proto__',
  'constructor',
  'toString',
  'length',
  '0',
]

/** An in-memory grant store; `scopes` may hold values the types forbid. */
function authWith(scopes: string[]) {
  const grant: IntegrationGrant = {
    id: 'grant',
    appId: 'app',
    farmId: 'farm',
    printerAssignmentId: null,
    scopes: scopes as IntegrationScope[],
    requiresApproval: false,
    createdAt: NOW,
    disabledAt: null,
    disabledReason: null,
  }
  const store: IntegrationAuthStore = {
    async findActiveCredential(id) {
      return id === clientId
        ? {
            id: 'credential',
            appId: 'app',
            clientId,
            secretHash: hashClientSecret(secret),
            createdAt: NOW,
            revokedAt: null,
          }
        : null
    },
    async effectiveGrants() {
      return [grant]
    },
    async activePrinterFarm() {
      return null
    },
  }
  const config = parseIntegrationTokenConfig({
    signingKey: Buffer.alloc(32, 7).toString('base64url'),
    tokenTtlSeconds: 60,
  })
  return new IntegrationAuth(store, config, () => NOW)
}

async function issued(auth: IntegrationAuth, requested?: string[]) {
  const result = await auth.issue(clientId, secret, requested)
  assert.ok(typeof result !== 'string', `refused: ${String(result)}`)
  const principal = await auth.verify(result.access_token)
  assert.ok(principal)
  return { scope: result.scope, principal }
}

test('declared labels are unique, well formed and fit a positive token mask', () => {
  assert.equal(new Set(INTEGRATION_SCOPES).size, INTEGRATION_SCOPES.length)
  for (const scope of INTEGRATION_SCOPES) assert.match(scope, /^[a-z]+:[a-z]+$/)
  // One bit per index in a signed 32-bit integer; bit 31 stays unused.
  assert.ok(INTEGRATION_SCOPES.length <= 31)
})

test('every declared label stays valid alone and together, in any order', () => {
  for (const scope of INTEGRATION_SCOPES)
    assert.equal(validScopes([scope]), true, scope)
  const reversed = [...INTEGRATION_SCOPES].reverse()
  const before = [...reversed]
  assert.equal(validScopes(reversed), true)
  assert.deepEqual(reversed, before)
})

test('unknown or look-alike labels are never normalised into a known scope', () => {
  for (const bad of lookalikes) {
    assert.equal(validScopes([bad]), false, JSON.stringify(bad))
    assert.equal(
      validScopes(['printers:read', bad]),
      false,
      `mixed ${JSON.stringify(bad)}`,
    )
  }
})

test('a repeated label refuses the whole list, even when not adjacent', () => {
  for (const scope of INTEGRATION_SCOPES)
    assert.equal(validScopes([scope, scope]), false, scope)
  assert.equal(
    validScopes(['jobs:start', 'printers:read', 'jobs:start']),
    false,
  )
  assert.equal(validScopes([...INTEGRATION_SCOPES, 'printers:read']), false)
})

test('values that are not a non-empty array of strings are refused', () => {
  const inputs: unknown[] = [
    undefined,
    null,
    true,
    0,
    'jobs:start',
    {},
    [],
    { 0: 'jobs:start', length: 1 },
    new Set(['jobs:start']),
    [undefined],
    [null],
    [0],
    [true],
    [{}],
    [['jobs:start']],
    [new String('jobs:start')],
    [{ toString: () => 'jobs:start' }],
    ['jobs:start', null],
  ]
  for (const [index, input] of inputs.entries())
    assert.equal(validScopes(input), false, `input ${index}`)
})

test('asking for an unknown or malformed label is refused, not trimmed', async () => {
  const auth = authWith([...INTEGRATION_SCOPES])
  for (const bad of lookalikes) {
    assert.equal(
      await auth.issue(clientId, secret, [bad]),
      'invalid_scope',
      JSON.stringify(bad),
    )
    assert.equal(
      await auth.issue(clientId, secret, ['jobs:start', bad]),
      'invalid_scope',
      `mixed ${JSON.stringify(bad)}`,
    )
  }
})

test('a repeated request does not widen the token beyond the one scope', async () => {
  const auth = authWith(['jobs:read', 'jobs:start'])
  const { scope, principal } = await issued(auth, ['jobs:read', 'jobs:read'])
  assert.equal(scope, 'jobs:read')
  assert.deepEqual(principal.scopes, ['jobs:read'])
  assert.deepEqual(principal.grants[0]?.scopes, ['jobs:read'])
})

test('bad labels held by a stored grant convey no permission', async () => {
  const auth = authWith([
    ...lookalikes,
    'printers:read',
    'printers:read',
    'inventory:read',
  ])
  const { scope, principal } = await issued(auth)
  assert.equal(scope, 'printers:read inventory:read')
  assert.deepEqual(principal.scopes, ['printers:read', 'inventory:read'])
  assert.deepEqual(principal.grants[0]?.scopes, [
    'printers:read',
    'inventory:read',
  ])
})

test('requesting a bad label that a stored grant holds yields no scopes', async () => {
  for (const bad of ['printers:write', 'control:*', 'Jobs:Start']) {
    const { scope, principal } = await issued(authWith([bad]), [bad])
    assert.equal(scope, '', bad)
    assert.deepEqual(principal.scopes, [], bad)
    assert.deepEqual(principal.grants, [], bad)
  }
})
