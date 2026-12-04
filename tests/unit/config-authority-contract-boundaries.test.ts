import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  ConfigurationAuthority,
  ConfigurationChallengeRecord,
  ConfigurationOperationRecord,
  ConfigurationReceiptRecord,
  ConfigurationReceiptRegistration,
  ConfigurationScope,
  configurationAuthorityMatchesBinding,
  configurationAuthorityPins,
  configurationFailure,
  currentConfigurationAuthority,
  type ConfigurationAuthorityTransaction,
} from '../../apps/farm/server/services/configuration-authority-contract.ts'
import { ConfigurationSessionBinding } from '../../packages/farm-protocol/src/configuration-binding.ts'

const uuid = (digit: string) =>
  `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`
const digest = (character: string) => character.repeat(42) + 'A'
const spki = () =>
  generateKeyPairSync('ed25519')
    .publicKey.export({ type: 'spki', format: 'der' })
    .toString('base64url')

const browserKey = {
  kty: 'EC',
  crv: 'P-256',
  x: digest('x'),
  y: digest('y'),
} as const

const authority: ConfigurationAuthority = {
  account_id: 'synthetic-account',
  role: 'owner',
  farm_id: uuid('1'),
  agent_id: uuid('2'),
  key_id: uuid('3'),
  browser_public_key: browserKey,
  browser_thumbprint: digest('t'),
  connector_public_key_spki: spki(),
  connector_fingerprint: `SHA256:${digest('f')}`,
  credential_jti: uuid('4'),
  origin: 'https://farm.example.test',
  audience: 'synthetic:config',
  validUntil: 10_000,
}
const scope = {
  farmId: authority.farm_id,
  agentId: authority.agent_id,
  keyId: authority.key_id,
}

/** A different, still schema-valid value for every pinned authority field. */
const otherAuthority: Omit<ConfigurationAuthority, 'validUntil'> = {
  account_id: 'synthetic-account-2',
  role: 'admin',
  farm_id: uuid('5'),
  agent_id: uuid('6'),
  key_id: uuid('7'),
  browser_public_key: { ...browserKey, y: digest('z') },
  browser_thumbprint: digest('u'),
  connector_public_key_spki: spki(),
  connector_fingerprint: `SHA256:${digest('g')}`,
  credential_jti: uuid('8'),
  origin: 'https://other.example.test',
  audience: 'synthetic:other',
}
const pinnedFields = Object.keys(otherAuthority) as (keyof Omit<
  ConfigurationAuthority,
  'validUntil'
>)[]

/** Reading authority must never touch the ledger, so every method is a spy. */
function transaction(row: unknown, observedAt: unknown = 1_000) {
  const methods = {
    operation: vi.fn(),
    createOperation: vi.fn(),
    pinCommit: vi.fn(),
    insertChallenge: vi.fn(),
    consumeChallenge: vi.fn(),
    receipt: vi.fn(),
    registerReceipt: vi.fn(),
  }
  const tx = {
    authority: row,
    observedAt,
    ...methods,
  } as unknown as ConfigurationAuthorityTransaction
  const untouched = () => {
    for (const method of Object.values(methods))
      expect(method).not.toHaveBeenCalled()
  }
  return { tx, untouched }
}

function denied(row: unknown, observedAt?: unknown, requested = scope) {
  const { tx, untouched } = transaction(row, observedAt)
  expect(currentConfigurationAuthority(tx, requested)).toBeNull()
  untouched()
}

describe('current configuration authority', () => {
  it.each(['owner', 'admin'] as const)(
    'accepts a live %s row for the exact context without ledger effects',
    (role) => {
      const { tx, untouched } = transaction({ ...authority, role })
      expect(currentConfigurationAuthority(tx, scope)).toEqual({
        ...authority,
        role,
      })
      untouched()
    },
  )

  it.each(['viewer', 'operator', 'member', 'Owner', '', null])(
    'denies the role %j',
    (role) => denied({ ...authority, role }),
  )

  it.each([null, undefined, false, 'owner', [], [authority], {}])(
    'denies the non-row authority %j',
    (row) => denied(row),
  )

  it.each(Object.keys(authority))(
    'denies a row missing %s or null',
    (field) => {
      const missing: Record<string, unknown> = { ...authority }
      delete missing[field]
      denied(missing)
      denied({ ...authority, [field]: null })
    },
  )

  it.each([
    ['an extra grant', { scope: 'commands' }],
    ['a printer assignment', { assignment_id: uuid('9') }],
    ['a second farm list', { farm_ids: [uuid('5')] }],
  ])('denies a row carrying %s', (_label, extra) =>
    denied({ ...authority, ...extra }),
  )

  it.each([
    [
      'a private browser key parameter',
      { browser_public_key: { ...browserKey, d: digest('d') } },
    ],
    [
      'a non-P-256 browser key',
      { browser_public_key: { ...browserKey, crv: 'P-384' } },
    ],
    [
      'a non-Ed25519 Connector key',
      { connector_public_key_spki: 'A'.repeat(59) },
    ],
    ['an unprefixed fingerprint', { connector_fingerprint: digest('f') }],
    ['a plaintext remote origin', { origin: 'http://farm.example.test' }],
    ['an origin with a path', { origin: 'https://farm.example.test/' }],
    ['a wildcard audience', { audience: '*' }],
    ['a textual expiry', { validUntil: '10000' }],
    ['a fractional expiry', { validUntil: 10_000.5 }],
    ['an unbounded expiry', { validUntil: Number.POSITIVE_INFINITY }],
    ['an unsafe expiry', { validUntil: Number.MAX_SAFE_INTEGER + 1 }],
  ])('denies a row with %s', (_label, change) => {
    expect(
      ConfigurationAuthority.safeParse({ ...authority, ...change }).success,
    ).toBe(false)
    denied({ ...authority, ...change })
  })

  it.each(['farm_id', 'agent_id', 'key_id'] as const)(
    'denies a well-formed row from another %s',
    (field) => denied({ ...authority, [field]: otherAuthority[field] }),
  )

  it('denies identifiers swapped between farm, agent and key', () => {
    denied(authority, 1_000, {
      farmId: authority.agent_id,
      agentId: authority.farm_id,
      keyId: authority.key_id,
    })
    denied(authority, 1_000, {
      farmId: authority.farm_id,
      agentId: authority.key_id,
      keyId: authority.agent_id,
    })
  })

  it.each(['farmId', 'agentId', 'keyId'] as const)(
    'does not treat a missing requested %s as a wildcard',
    (field) => {
      const requested: Partial<typeof scope> = { ...scope }
      delete requested[field]
      denied(authority, 1_000, requested as typeof scope)
    },
  )

  it('expires at validUntil, not after it', () => {
    const { tx } = transaction(authority, authority.validUntil - 1)
    expect(currentConfigurationAuthority(tx, scope)).toEqual(authority)
    denied(authority, authority.validUntil)
    denied(authority, authority.validUntil + 1)
  })

  it.each([-1, 999.5, Number.NaN, Number.NEGATIVE_INFINITY, '1000', null])(
    'denies the untrustworthy storage time %j',
    (observedAt) => denied(authority, observedAt),
  )
})

describe('configuration authority pins', () => {
  const pins = configurationAuthorityPins(authority)

  it.each(pinnedFields)('changes when %s changes', (field) => {
    expect(
      configurationAuthorityPins({
        ...authority,
        [field]: otherAuthority[field],
      }),
    ).not.toBe(pins)
  })

  it('ignores only the moving expiry and property order', () => {
    const reordered = ConfigurationAuthority.parse(
      Object.fromEntries(Object.entries(authority).reverse()),
    )
    expect(
      configurationAuthorityPins({ ...reordered, validUntil: 99_999 }),
    ).toBe(pins)
    expect(Object.keys(JSON.parse(pins) as object).sort()).toEqual(
      [...pinnedFields].sort(),
    )
  })

  it('does not modify the authority it pins', () => {
    const input = structuredClone(authority)
    configurationAuthorityPins(input)
    expect(input).toEqual(authority)
  })
})

describe('configuration authority against a session binding', () => {
  const binding = ConfigurationSessionBinding.parse({
    v: 1,
    purpose: 'configuration-rtc',
    protocol: 'config-v1',
    transport_id: uuid('9'),
    farm_id: authority.farm_id,
    agent_id: authority.agent_id,
    account_id: authority.account_id,
    key_id: authority.key_id,
    browser_public_key: authority.browser_public_key,
    browser_thumbprint: authority.browser_thumbprint,
    connector_public_key_spki: authority.connector_public_key_spki,
    connector_fingerprint: authority.connector_fingerprint,
    credential_jti: authority.credential_jti,
    origin: authority.origin,
    audience: authority.audience,
    browser_nonce: digest('b'),
    connector_nonce: digest('c'),
    issued_at: 1_000,
    expires_at: 2_000,
    offer_sha256: digest('o'),
    answer_sha256: digest('a'),
    browser_dtls: Array(32).fill('AA').join(':'),
    connector_dtls: Array(32).fill('BB').join(':'),
  })

  it('matches the same context for either configuration role', () => {
    expect(configurationAuthorityMatchesBinding(authority, binding)).toBe(true)
    expect(
      configurationAuthorityMatchesBinding(
        { ...authority, role: 'admin', validUntil: 1 },
        binding,
      ),
    ).toBe(true)
  })

  it.each(pinnedFields.filter((field) => field !== 'role'))(
    'refuses a binding when authority %s differs',
    (field) => {
      expect(
        configurationAuthorityMatchesBinding(
          { ...authority, [field]: otherAuthority[field] },
          binding,
        ),
      ).toBe(false)
    },
  )
})

describe('stored configuration record boundaries', () => {
  const sessionScope = { sessionRecordId: 'synthetic-session', ...scope }
  const operation = {
    operation_id: uuid('a'),
    account_id: authority.account_id,
    farm_id: authority.farm_id,
    agent_id: authority.agent_id,
    key_id: authority.key_id,
    expected_revision: 0,
    target_sha256: digest('h'),
    commit_sha256: null,
    created_at: 1_000,
  }
  const challenge = {
    v: 1,
    purpose: 'configuration-admission',
    protocol: 'config-v1',
    challenge_id: uuid('b'),
    capability_id: uuid('c'),
    farm_id: authority.farm_id,
    agent_id: authority.agent_id,
    key_id: authority.key_id,
    transport_id: uuid('9'),
    account_id: authority.account_id,
    browser_thumbprint: authority.browser_thumbprint,
    origin: authority.origin,
    audience: authority.audience,
    configuration_binding_sha256: digest('s'),
    admission_nonce: digest('n'),
    action: 'prepare',
    operation_id: operation.operation_id,
    expected_revision: 0,
    target_sha256: operation.target_sha256,
    issued_at: 1_000,
    expires_at: 9_000,
  }
  const challengeRecord = {
    challenge,
    pins: configurationAuthorityPins(authority),
  }
  const receipt = {
    operation_id: operation.operation_id,
    receipt_sha256: digest('r'),
    assignment_id: uuid('d'),
  }
  const registration = {
    ...receipt,
    receipt_wire: '{}',
    farm_id: authority.farm_id,
    agent_id: authority.agent_id,
    account_id: authority.account_id,
    bridge_instance_id: 'moonraker-synthetic',
    device_id: 'synthetic-device',
    printer_key: `moonraker-${digest('p')}`,
    committed_revision: 1,
    registered_at: 1_000,
  }

  const records = [
    ['scope', ConfigurationScope, sessionScope],
    ['operation', ConfigurationOperationRecord, operation],
    ['challenge', ConfigurationChallengeRecord, challengeRecord],
    ['receipt', ConfigurationReceiptRecord, receipt],
    ['registration', ConfigurationReceiptRegistration, registration],
  ] as const

  it.each(records)(
    'accepts the exact %s and refuses extra or missing fields',
    (_label, schema, value) => {
      expect(schema.parse(value)).toEqual(value)
      expect(schema.safeParse({ ...value, role: 'owner' }).success).toBe(false)
      for (const field of Object.keys(value)) {
        const missing: Record<string, unknown> = { ...value }
        delete missing[field]
        expect(schema.safeParse(missing).success, field).toBe(false)
      }
    },
  )

  it.each([
    ['sessionRecordId', ''],
    ['sessionRecordId', 'a'.repeat(129)],
    ['sessionRecordId', 'session;other'],
    ['farmId', '*'],
    ['farmId', uuid('A')],
    ['agentId', ''],
    ['keyId', [uuid('3')]],
  ])('refuses the scope %s %j', (field, value) => {
    expect(
      ConfigurationScope.safeParse({ ...sessionScope, [field]: value }).success,
    ).toBe(false)
  })

  it('bounds revisions so the next revision still fits a signed 32-bit column', () => {
    const maximum = 2_147_483_646
    for (const [schema, value, field] of [
      [ConfigurationOperationRecord, operation, 'expected_revision'],
      [ConfigurationReceiptRegistration, registration, 'committed_revision'],
    ] as const) {
      expect(schema.safeParse({ ...value, [field]: maximum }).success).toBe(
        true,
      )
      for (const invalid of [-1, 0.5, maximum + 1, '0', null])
        expect(
          schema.safeParse({ ...value, [field]: invalid }).success,
          `${field} ${String(invalid)}`,
        ).toBe(false)
    }
  })

  it('accepts only a canonical digest or an explicit null commit pin', () => {
    const parse = (commit_sha256: unknown) =>
      ConfigurationOperationRecord.safeParse({ ...operation, commit_sha256 })
        .success
    expect(parse(digest('m'))).toBe(true)
    for (const invalid of [undefined, '', 'A'.repeat(42), 'A'.repeat(42) + 'B'])
      expect(parse(invalid), String(invalid)).toBe(false)
  })

  it.each([
    ['another protocol', { protocol: 'pause-v1' }],
    ['another purpose', { purpose: 'configuration-rtc' }],
    ['an unknown action', { action: 'pause' }],
    ['a lifetime over the admission maximum', { expires_at: 9_001 }],
    ['an empty lifetime', { expires_at: 1_000 }],
    ['an extra signed claim', { assignment_id: uuid('d') }],
  ])('refuses a stored challenge with %s', (_label, change) => {
    expect(
      ConfigurationChallengeRecord.safeParse({
        ...challengeRecord,
        challenge: { ...challenge, ...change },
      }).success,
    ).toBe(false)
  })

  it('bounds stored pins and receipt wire text', () => {
    for (const [schema, value, field, maximum] of [
      [ConfigurationChallengeRecord, challengeRecord, 'pins', 4096],
      [ConfigurationReceiptRegistration, registration, 'receipt_wire', 8192],
    ] as const) {
      const parse = (text: string) =>
        schema.safeParse({ ...value, [field]: text }).success
      expect(parse('a'.repeat(maximum))).toBe(true)
      expect(parse('a'.repeat(maximum + 1))).toBe(false)
      expect(parse('')).toBe(false)
    }
  })

  it.each([
    ['printer_key', digest('p')],
    ['printer_key', `octoprint-${digest('p')}`],
    ['printer_key', `moonraker-${digest('p')}-extra`],
    ['bridge_instance_id', 'http://printer.local'],
    ['device_id', '../synthetic'],
    ['device_id', 'a'.repeat(65)],
    ['assignment_id', 'synthetic-assignment'],
  ])('refuses a registration %s of %j', (field, value) => {
    expect(
      ConfigurationReceiptRegistration.safeParse({
        ...registration,
        [field]: value,
      }).success,
    ).toBe(false)
  })
})

describe('configuration refusal vocabulary', () => {
  it.each([
    'invalid-input',
    'denied',
    'conflict',
    'capacity',
    'storage-unavailable',
  ] as const)('returns only the refusal %s', (reason) => {
    expect(configurationFailure(reason)).toStrictEqual({ ok: false, reason })
    expect(configurationFailure(reason)).not.toBe(configurationFailure(reason))
  })
})
