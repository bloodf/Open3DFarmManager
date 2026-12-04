import type { Sql } from 'postgres'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createPauseAuthorityService } from '../../apps/farm/server/services/pause-authority.ts'
import type { PauseAuthorityIssuerConfig } from '../../apps/farm/server/storage/postgres-pause-authority.ts'
import {
  decodeControlProof,
  encodeControlProof,
  type ControlSessionBinding,
} from '../../packages/farm-protocol/src/control-session-binding.ts'
import {
  encodePauseAdmissionProof,
  type PauseAdmissionChallenge,
  type SignedPauseCapabilityV1,
} from '../../packages/farm-protocol/src/pause-capability.ts'

// In-process double only: no SQL, issuer key, socket, Connector or printer is reachable.
const storage = vi.hoisted(() => ({
  issueChallenge: vi.fn<(input: unknown) => Promise<unknown>>(),
  issueCapability: vi.fn<(input: unknown) => Promise<unknown>>(),
}))
vi.mock('../../apps/farm/server/storage/postgres-pause-authority.ts', () => ({
  PostgresPauseAuthority: class {
    issueChallenge(input: unknown) {
      return storage.issueChallenge(input)
    }
    issueCapability(input: unknown) {
      return storage.issueCapability(input)
    }
  },
}))

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const digest = (letter: string) => letter.repeat(42) + 'A'
const signature = 'A'.repeat(86)
const spki = (fill: number) =>
  Buffer.concat([
    Buffer.from('302a300506032b6570032100', 'hex'),
    Buffer.alloc(32, fill),
  ]).toString('base64url')
const browserPublicKey = {
  kty: 'EC' as const,
  crv: 'P-256' as const,
  x: digest('B'),
  y: digest('C'),
}
// Structurally valid synthetic values; cryptographic checks belong to storage.
const binding: ControlSessionBinding = {
  v: 1,
  purpose: 'pause-rtc',
  transport_id: uuid(1),
  farm_id: uuid(2),
  agent_id: uuid(3),
  account_id: 'account_a',
  key_id: uuid(4),
  assignment_id: uuid(5),
  browser_public_key: browserPublicKey,
  browser_thumbprint: digest('D'),
  connector_public_key_spki: spki(1),
  connector_fingerprint: 'SHA256:' + digest('E'),
  credential_jti: uuid(6),
  origin: 'https://farm.example',
  audience: 'open3dfarmmanager:pause',
  browser_nonce: digest('F'),
  connector_nonce: digest('G'),
  issued_at: 1000,
  expires_at: 30000,
  offer_sha256: digest('H'),
  answer_sha256: digest('I'),
  browser_dtls: Array(32).fill('AA').join(':'),
  connector_dtls: Array(32).fill('BB').join(':'),
}
const wire = (role: 'browser' | 'connector', value = binding) =>
  encodeControlProof({ v: 1, role, binding: value, signature })
const challenge: PauseAdmissionChallenge = {
  v: 1,
  purpose: 'pause-admission',
  challenge_id: uuid(7),
  farm_id: binding.farm_id,
  agent_id: binding.agent_id,
  key_id: binding.key_id,
  assignment_id: binding.assignment_id,
  transport_id: binding.transport_id,
  account_id: binding.account_id,
  browser_thumbprint: binding.browser_thumbprint,
  origin: binding.origin,
  audience: binding.audience,
  control_binding_sha256: digest('J'),
  admission_nonce: digest('K'),
  issued_at: 1000,
  expires_at: 9000,
}
const capability: SignedPauseCapabilityV1 = {
  v: 1,
  purpose: 'pause-authority',
  capability_id: uuid(8),
  kid: 'issuer-1',
  issuer: 'farm:issuer',
  audience: binding.audience,
  origin: binding.origin,
  issued_at: 1000,
  expires_at: 30000,
  account_id: binding.account_id,
  role: 'operator',
  farm_id: binding.farm_id,
  agent_id: binding.agent_id,
  key_id: binding.key_id,
  assignment_id: binding.assignment_id,
  transport_id: binding.transport_id,
  browser_public_key: browserPublicKey,
  browser_thumbprint: binding.browser_thumbprint,
  connector_fingerprint: binding.connector_fingerprint,
  credential_jti: binding.credential_jti,
  printer_key: 'printer-a',
  control_binding_sha256: challenge.control_binding_sha256,
  admission_nonce: challenge.admission_nonce,
  actions: ['pause'],
  signature,
}
const challengeRequest = {
  browserProofWire: wire('browser'),
  connectorProofWire: wire('connector'),
  admissionNonce: challenge.admission_nonce,
}
const capabilityRequest = {
  admissionProofWire: encodePauseAdmissionProof({ challenge, signature }),
}
const operations = [
  {
    name: 'issueChallenge' as const,
    request: challengeRequest,
    success: () => ({ ok: true, challenge: structuredClone(challenge) }),
  },
  {
    name: 'issueCapability' as const,
    request: capabilityRequest,
    success: () => ({ ok: true, capability: structuredClone(capability) }),
  },
]

const pool = { begin: vi.fn(), end: vi.fn() }
const createService = () =>
  createPauseAuthorityService(
    pool as unknown as Sql,
    {} as PauseAuthorityIssuerConfig,
  )
const invalid = { ok: false, reason: 'invalid-input' }
const denied = { ok: false, reason: 'denied' }
const unavailable = { ok: false, reason: 'storage-unavailable' }
const storageCalls = () =>
  storage.issueChallenge.mock.calls.length +
  storage.issueCapability.mock.calls.length

beforeEach(() => {
  vi.resetAllMocks()
})
afterEach(() => {
  vi.useRealTimers()
  expect(pool.begin).not.toHaveBeenCalled()
  expect(pool.end).not.toHaveBeenCalled()
})

describe('pause authority scope boundary', () => {
  const substitutions: Partial<ControlSessionBinding>[] = [
    { farm_id: uuid(90) },
    { agent_id: uuid(90) },
    { account_id: 'account_b' },
    { key_id: uuid(90) },
    { assignment_id: uuid(90) },
    { transport_id: uuid(90) },
    { credential_jti: uuid(90) },
    { browser_public_key: { ...browserPublicKey, x: digest('Z') } },
    { browser_thumbprint: digest('Z') },
    { connector_public_key_spki: spki(2) },
    { connector_fingerprint: 'SHA256:' + digest('Z') },
    { origin: 'https://other.example' },
    { audience: 'other:pause' },
    { browser_nonce: digest('Z') },
    { connector_nonce: digest('Z') },
    { issued_at: 1001 },
    { expires_at: 29999 },
    { offer_sha256: digest('Z') },
    { answer_sha256: digest('Z') },
    { browser_dtls: Array(32).fill('CC').join(':') },
    { connector_dtls: Array(32).fill('CC').join(':') },
  ]

  it.each(substitutions)(
    'rejects a proof pair that disagrees on %o',
    async (change) => {
      const other = wire('connector', { ...binding, ...change })
      // The substituted proof is well formed, so only the pairing can reject it.
      expect(decodeControlProof(other).role).toBe('connector')
      await expect(
        createService().issueChallenge({
          sessionRecordId: 'session',
          request: { ...challengeRequest, connectorProofWire: other },
        }),
      ).resolves.toEqual(invalid)
      expect(storageCalls()).toBe(0)
    },
  )

  it.each([
    ['connector', 'browser'],
    ['browser', 'browser'],
    ['connector', 'connector'],
  ] as const)(
    'rejects %s and %s proofs in the browser and connector slots',
    async (first, second) => {
      await expect(
        createService().issueChallenge({
          sessionRecordId: 'session',
          request: {
            ...challengeRequest,
            browserProofWire: wire(first),
            connectorProofWire: wire(second),
          },
        }),
      ).resolves.toEqual(invalid)
      expect(storageCalls()).toBe(0)
    },
  )

  describe.each(operations)('$name input', ({ name, request, success }) => {
    it.each([
      { farm_id: uuid(90) },
      { agent_id: uuid(90) },
      { assignment_id: uuid(90) },
      { printer_key: 'printer-b' },
      { account_id: 'account_b' },
      { credential_jti: uuid(90) },
      { role: 'owner' },
      { actions: ['gcode'] },
      { expires_at: Number.MAX_SAFE_INTEGER },
    ])('refuses a caller-supplied %o at either level', async (extra) => {
      const service = createService()
      for (const input of [
        { sessionRecordId: 'session', request, ...extra },
        { sessionRecordId: 'session', request: { ...request, ...extra } },
      ])
        await expect(service[name](input)).resolves.toEqual(invalid)
      expect(storageCalls()).toBe(0)
    })

    it.each([
      undefined,
      42,
      '',
      'a'.repeat(129),
      'session:other',
      'session.other',
      'session other',
      'session\n',
    ])('refuses the session reference %j', async (sessionRecordId) => {
      await expect(
        createService()[name]({ sessionRecordId, request }),
      ).resolves.toEqual(invalid)
      expect(storageCalls()).toBe(0)
    })

    it('delegates once with a frozen copy that caller mutation cannot rescope', async () => {
      storage[name].mockResolvedValue(success())
      const sessionRecordId = 'a'.repeat(128)
      const input = { sessionRecordId, request: { ...request } }
      const pending = createService()[name](input)
      input.sessionRecordId = 'other_session'
      for (const key of Object.keys(input.request))
        Reflect.set(input.request, key, 'replaced')
      await expect(pending).resolves.toMatchObject({ ok: true })
      expect(storage[name]).toHaveBeenCalledTimes(1)
      expect(storageCalls()).toBe(1)
      const forwarded = storage[name].mock.calls[0]?.[0] as {
        request: object
      }
      expect(forwarded).toStrictEqual({ sessionRecordId, request })
      expect(Object.isFrozen(forwarded)).toBe(true)
      expect(Object.isFrozen(forwarded.request)).toBe(true)
    })
  })

  it('does not accept one operation’s request for the other', async () => {
    const service = createService()
    await expect(
      service.issueChallenge({
        sessionRecordId: 'session',
        request: capabilityRequest,
      }),
    ).resolves.toEqual(invalid)
    await expect(
      service.issueCapability({
        sessionRecordId: 'session',
        request: challengeRequest,
      }),
    ).resolves.toEqual(invalid)
    expect(storageCalls()).toBe(0)
  })

  it('returns authority that the receiver cannot widen', async () => {
    storage.issueChallenge.mockResolvedValue(operations[0]!.success())
    storage.issueCapability.mockResolvedValue(operations[1]!.success())
    const service = createService()
    const first = await service.issueChallenge({
      sessionRecordId: 'session',
      request: challengeRequest,
    })
    const second = await service.issueCapability({
      sessionRecordId: 'session',
      request: capabilityRequest,
    })
    if (!first.ok || !second.ok) throw new Error('expected synthetic success')
    expect(first).toStrictEqual({ ok: true, challenge })
    expect(second).toStrictEqual({ ok: true, capability })
    for (const value of [
      first.challenge,
      second.capability,
      second.capability.actions,
      second.capability.browser_public_key,
    ])
      expect(Object.isFrozen(value)).toBe(true)
  })
})

describe('pause authority uncertain responses', () => {
  describe.each(operations)('$name', ({ name, request, success }) => {
    const input = { sessionRecordId: 'session', request }

    it('reports a lost storage response once and never repeats it', async () => {
      vi.useFakeTimers()
      storage[name].mockRejectedValueOnce(new Error('private synthetic detail'))
      storage[name].mockResolvedValue(success())
      await expect(createService()[name](input)).resolves.toStrictEqual(
        unavailable,
      )
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(storageCalls()).toBe(1)
    })

    it.each([
      'invalid-input',
      'denied',
      'capacity',
      'rate-limited',
      'storage-unavailable',
    ])('passes on only the %s reason, without repeating', async (reason) => {
      storage[name].mockResolvedValue({
        ok: false,
        reason,
        detail: 'private synthetic detail',
      })
      await expect(createService()[name](input)).resolves.toStrictEqual({
        ok: false,
        reason,
      })
      expect(storageCalls()).toBe(1)
    })

    it.each([undefined, {}, { ok: false, reason: 'retry' }, { ok: true }])(
      'treats the unrecognized response %j as unavailable',
      async (result) => {
        storage[name].mockResolvedValue(result)
        await expect(createService()[name](input)).resolves.toStrictEqual(
          unavailable,
        )
        expect(storageCalls()).toBe(1)
      },
    )
  })

  it.each([
    { expires_at: 9001 },
    { expires_at: 1000 },
    { farm_id: undefined },
    { transport_id: 'not-a-uuid' },
    { printer_key: 'printer-b' },
  ])('withholds a malformed challenge with %o', async (change) => {
    storage.issueChallenge.mockResolvedValue({
      ok: true,
      challenge: { ...challenge, ...change },
    })
    await expect(
      createService().issueChallenge({
        sessionRecordId: 'session',
        request: challengeRequest,
      }),
    ).resolves.toStrictEqual(unavailable)
    expect(storageCalls()).toBe(1)
  })

  it.each([
    { expires_at: 31001 },
    { expires_at: 1000 },
    { farm_id: undefined },
    { assignment_id: undefined },
    { printer_key: '' },
    { printer_key: 'printer\0b' },
    { actions: [] },
    { actions: ['pause', 'pause'] },
    { actions: ['gcode'] },
    { role: 'viewer' },
    { signature: undefined },
    { session_id: 'private_login' },
  ])('withholds a malformed capability with %o', async (change) => {
    storage.issueCapability.mockResolvedValue({
      ok: true,
      capability: { ...capability, ...change },
    })
    await expect(
      createService().issueCapability({
        sessionRecordId: 'session',
        request: capabilityRequest,
      }),
    ).resolves.toStrictEqual(unavailable)
    expect(storageCalls()).toBe(1)
  })
})

describe('pause authority admission', () => {
  const challengeInput = {
    sessionRecordId: 'session',
    request: challengeRequest,
  }
  const capabilityInput = {
    sessionRecordId: 'session',
    request: capabilityRequest,
  }
  function holdStorage() {
    const releases: Array<() => void> = []
    const held = () =>
      new Promise<unknown>((resolve) => releases.push(() => resolve(denied)))
    storage.issueChallenge.mockImplementation(held)
    storage.issueCapability.mockImplementation(held)
    return releases
  }

  it('shares eight slots across operations and instances without queueing', async () => {
    const releases = holdStorage()
    const first = createService(),
      second = createService()
    const pending = Array.from({ length: 4 }, () => [
      first.issueChallenge(challengeInput),
      second.issueCapability(capabilityInput),
    ]).flat()
    try {
      expect(storageCalls()).toBe(8)
      for (const result of [
        second.issueChallenge(challengeInput),
        first.issueCapability(capabilityInput),
      ])
        await expect(result).resolves.toStrictEqual({
          ok: false,
          reason: 'capacity',
        })
    } finally {
      for (const release of releases) release()
    }
    await expect(Promise.all(pending)).resolves.toEqual(Array(8).fill(denied))
    // Refused work is dropped, not delivered once a slot opens.
    expect(storageCalls()).toBe(8)
  })

  it('frees the slot after every kind of failed operation', async () => {
    const service = createService()
    storage.issueCapability.mockRejectedValue(new Error('synthetic'))
    for (let index = 0; index < 9; index++) {
      await expect(service.issueCapability(capabilityInput)).resolves.toEqual(
        unavailable,
      )
      await expect(service.issueChallenge({})).resolves.toEqual(invalid)
    }
    const releases = holdStorage()
    storage.issueCapability.mockClear()
    const pending = Array.from({ length: 8 }, () =>
      service.issueCapability(capabilityInput),
    )
    try {
      expect(storage.issueCapability).toHaveBeenCalledTimes(8)
    } finally {
      for (const release of releases) release()
    }
    await expect(Promise.all(pending)).resolves.toEqual(Array(8).fill(denied))
  })

  it('stops only new work on close and still reports a committed capability', async () => {
    let commit: () => void = () => {}
    storage.issueCapability.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          commit = () => resolve({ ok: true, capability })
        }),
    )
    const closing = createService(),
      open = createService()
    const pending = closing.issueCapability(capabilityInput)
    closing.close()
    await expect(closing.issueChallenge(challengeInput)).resolves.toStrictEqual(
      denied,
    )
    await expect(
      closing.issueCapability(capabilityInput),
    ).resolves.toStrictEqual(denied)
    expect(storageCalls()).toBe(1)
    commit()
    await expect(pending).resolves.toMatchObject({ ok: true, capability })
    storage.issueChallenge.mockResolvedValue(denied)
    await expect(open.issueChallenge(challengeInput)).resolves.toStrictEqual(
      denied,
    )
    expect(storageCalls()).toBe(2)
  })
})
