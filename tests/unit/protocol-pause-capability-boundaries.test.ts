import { randomBytes, randomUUID } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import {
  PAUSE_POLICY_HARD_MAXIMUMS,
  decodePauseAdmissionProof,
  decodePauseCapability,
  signPauseAdmissionProof,
  signPauseCapability,
  verifyPauseAdmissionProof,
  verifyPauseCapability,
  type PauseAdmissionChallenge,
  type PauseCapabilityV1,
} from '../../packages/farm-protocol/src/pause-capability.ts'

/**
 * Boundary regression for the pause capability contract.
 *
 * The Connector admits a capability only after the decoder, the local scope
 * comparison and the cryptographic verification all agree, so this file pins
 * the protocol boundary itself: an explicit pause capability, a role that may
 * not carry an action outside its tier, and an authority that is never granted
 * by absent or unbound evidence.
 *
 * Every key here is generated in-process. No credential, external key, server,
 * database, simulator or browser is involved.
 */
const digest = () => randomBytes(32).toString('base64url')
const ISSUED_AT = 1_700_000_000_000

async function keys() {
  const [browser, other, issuer, untrusted] = await Promise.all([
    crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
      'verify',
    ]),
    crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
      'verify',
    ]),
    crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']),
    crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']),
  ])
  const toPublic = async (key: CryptoKey) => {
    const jwk = await crypto.subtle.exportKey('jwk', key)
    return validateBrowserDevicePublicKey({
      kty: jwk.kty,
      crv: jwk.crv,
      x: jwk.x,
      y: jwk.y,
    })
  }
  const bound = await toPublic(browser.publicKey)
  const unbound = await toPublic(other.publicKey)
  return { browser, other, issuer, untrusted, bound, unbound }
}

type Fixture = Awaited<ReturnType<typeof keys>>

function claims(fixture: Fixture, overrides: Partial<PauseCapabilityV1> = {}) {
  const base: PauseCapabilityV1 = {
    v: 1,
    purpose: 'pause-authority',
    capability_id: randomUUID(),
    kid: 'issuer-1',
    issuer: 'farm:issuer',
    audience: 'open3dfarmmanager:pause',
    origin: 'https://farm.example',
    issued_at: ISSUED_AT,
    expires_at: ISSUED_AT + PAUSE_POLICY_HARD_MAXIMUMS.capabilityMs,
    account_id: 'account_1',
    role: 'operator',
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    key_id: randomUUID(),
    assignment_id: randomUUID(),
    transport_id: randomUUID(),
    browser_public_key: fixture.bound.publicKey,
    browser_thumbprint: fixture.bound.thumbprint,
    connector_fingerprint: 'SHA256:' + digest(),
    credential_jti: randomUUID(),
    printer_key: 'printer-1',
    control_binding_sha256: digest(),
    admission_nonce: digest(),
    actions: ['pause'],
  }
  return { ...base, ...overrides }
}

function challenge(
  fixture: Fixture,
  overrides: Partial<PauseAdmissionChallenge> = {},
) {
  const base: PauseAdmissionChallenge = {
    v: 1,
    purpose: 'pause-admission',
    challenge_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    key_id: randomUUID(),
    assignment_id: randomUUID(),
    transport_id: randomUUID(),
    account_id: 'account_1',
    browser_thumbprint: fixture.bound.thumbprint,
    origin: 'https://farm.example',
    audience: 'open3dfarmmanager:pause',
    control_binding_sha256: digest(),
    admission_nonce: digest(),
    issued_at: ISSUED_AT,
    expires_at: ISSUED_AT + PAUSE_POLICY_HARD_MAXIMUMS.admissionMs,
  }
  return { ...base, ...overrides }
}

/**
 * Models an issuer that signs claims the current schema would refuse, which is
 * how a compromised or newer issuer reaches the Connector. The domain prefix
 * is the one the protocol verifies against.
 */
async function signRaw(payloadClaims: unknown, key: CryptoKey) {
  const payload = new TextEncoder().encode(
    'Open3DFarmManager/pause-capability/v1\0' + canonicalize(payloadClaims),
  )
  const signature = Buffer.from(
    await crypto.subtle.sign({ name: 'Ed25519' }, key, payload),
  ).toString('base64url')
  return { ...(payloadClaims as Record<string, unknown>), signature }
}

const OWNER_ONLY = ['service'] as const
const OWNER_OR_ADMIN = [
  'power',
  'config_write',
  'gcode',
  'run_macro',
  'bed_mesh',
  'clear_hold',
] as const
const ANY_ROLE = [
  'pause',
  'resume',
  'cancel',
  'emergency_stop',
  'set_fan',
] as const

describe('pause capability role authority', () => {
  test('an operator capability never carries an owner-only action', async () => {
    const fixture = await keys()
    for (const action of OWNER_ONLY) {
      await expect(
        signPauseCapability(
          claims(fixture, { role: 'operator', actions: [action] }),
          fixture.issuer.privateKey,
        ),
      ).rejects.toThrow()
    }
  })

  test('an admin capability never carries an owner-only action', async () => {
    const fixture = await keys()
    for (const action of OWNER_ONLY) {
      await expect(
        signPauseCapability(
          claims(fixture, { role: 'admin', actions: [action] }),
          fixture.issuer.privateKey,
        ),
      ).rejects.toThrow()
    }
  })

  test('an operator capability never carries an owner or admin action', async () => {
    const fixture = await keys()
    for (const action of OWNER_OR_ADMIN) {
      await expect(
        signPauseCapability(
          claims(fixture, { role: 'operator', actions: [action] }),
          fixture.issuer.privateKey,
        ),
      ).rejects.toThrow()
    }
  })

  test('a signed capability outside the role tier is refused by the decoder', async () => {
    const fixture = await keys()
    for (const [role, actions] of [
      ['operator', OWNER_ONLY],
      ['operator', OWNER_OR_ADMIN],
      ['admin', OWNER_ONLY],
    ] as const) {
      const wire = canonicalize(
        await signRaw(
          claims(fixture, { role, actions: [...actions] }),
          fixture.issuer.privateKey,
        ),
      )
      expect(() => decodePauseCapability(wire)).toThrow()
      await expect(
        verifyPauseCapability(JSON.parse(wire), fixture.issuer.publicKey),
      ).resolves.toBe(false)
    }
  })

  test('a role that may carry the action is still admitted', async () => {
    const fixture = await keys()
    const owner = await signPauseCapability(
      claims(fixture, { role: 'owner', actions: ['service', 'pause'] }),
      fixture.issuer.privateKey,
    )
    await expect(
      verifyPauseCapability(owner, fixture.issuer.publicKey),
    ).resolves.toBe(true)
    const admin = await signPauseCapability(
      claims(fixture, { role: 'admin', actions: ['config_write', 'pause'] }),
      fixture.issuer.privateKey,
    )
    await expect(
      verifyPauseCapability(admin, fixture.issuer.publicKey),
    ).resolves.toBe(true)
    for (const action of ANY_ROLE) {
      const operator = await signPauseCapability(
        claims(fixture, { role: 'operator', actions: [action] }),
        fixture.issuer.privateKey,
      )
      await expect(
        verifyPauseCapability(operator, fixture.issuer.publicKey),
      ).resolves.toBe(true)
    }
  })

  test('a downgraded role never verifies even when the shape stays valid', async () => {
    const fixture = await keys()
    const signed = await signPauseCapability(
      claims(fixture, { role: 'owner', actions: ['pause'] }),
      fixture.issuer.privateKey,
    )
    const downgraded = { ...signed, role: 'operator' as const }
    // The decoder still accepts the shape: only the signature carries the role.
    expect(() => decodePauseCapability(canonicalize(downgraded))).not.toThrow()
    await expect(
      verifyPauseCapability(downgraded, fixture.issuer.publicKey),
    ).resolves.toBe(false)
  })

  test('a downgraded role that keeps an owner action is refused outright', async () => {
    const fixture = await keys()
    const signed = await signPauseCapability(
      claims(fixture, { role: 'owner', actions: ['service'] }),
      fixture.issuer.privateKey,
    )
    const downgraded = { ...signed, role: 'operator' as const }
    expect(() => decodePauseCapability(canonicalize(downgraded))).toThrow()
    await expect(
      verifyPauseCapability(downgraded, fixture.issuer.publicKey),
    ).resolves.toBe(false)
  })
})

describe('pause capability browser key binding', () => {
  test('signing refuses a capability whose thumbprint is not its own key', async () => {
    const fixture = await keys()
    await expect(
      signPauseCapability(
        claims(fixture, { browser_thumbprint: fixture.unbound.thumbprint }),
        fixture.issuer.privateKey,
      ),
    ).rejects.toThrow(/Pause capability key mismatch/)
  })

  test('verification refuses a correctly signed capability whose thumbprint is not its own key', async () => {
    const fixture = await keys()
    // The issuer signs these claims properly, so the signature alone would
    // accept them: only the thumbprint-to-key binding can refuse them.
    const signed = await signRaw(
      claims(fixture, { browser_thumbprint: fixture.unbound.thumbprint }),
      fixture.issuer.privateKey,
    )
    await expect(
      verifyPauseCapability(signed, fixture.issuer.publicKey),
    ).resolves.toBe(false)
  })

  test('a tampered thumbprint breaks the issuer signature', async () => {
    const fixture = await keys()
    const signed = await signPauseCapability(
      claims(fixture),
      fixture.issuer.privateKey,
    )
    const unbound = {
      ...signed,
      browser_thumbprint: fixture.unbound.thumbprint,
    }
    await expect(
      verifyPauseCapability(unbound, fixture.issuer.publicKey),
    ).resolves.toBe(false)
  })

  test('the decoder validates shape and role policy, never authority', async () => {
    const fixture = await keys()
    const signed = await signPauseCapability(
      claims(fixture),
      fixture.issuer.privateKey,
    )
    const unbound = {
      ...signed,
      browser_thumbprint: fixture.unbound.thumbprint,
    }
    expect(() => decodePauseCapability(canonicalize(unbound))).not.toThrow()
    await expect(
      verifyPauseCapability(unbound, fixture.issuer.publicKey),
    ).resolves.toBe(false)
  })
})

describe('absent evidence never grants authority', () => {
  test('a capability without a signature never verifies', async () => {
    const fixture = await keys()
    const signed = await signPauseCapability(
      claims(fixture),
      fixture.issuer.privateKey,
    )
    const { signature: _signature, ...unsigned } = signed
    await expect(
      verifyPauseCapability(unsigned, fixture.issuer.publicKey),
    ).resolves.toBe(false)
    expect(() => decodePauseCapability(canonicalize(unsigned))).toThrow()
  })

  test('a capability signed by an untrusted issuer key never verifies', async () => {
    const fixture = await keys()
    const signed = await signPauseCapability(
      claims(fixture),
      fixture.issuer.privateKey,
    )
    await expect(
      verifyPauseCapability(signed, fixture.untrusted.publicKey),
    ).resolves.toBe(false)
  })

  test('verification refuses a private key, an empty input and a null input', async () => {
    const fixture = await keys()
    const signed = await signPauseCapability(
      claims(fixture),
      fixture.issuer.privateKey,
    )
    await expect(
      verifyPauseCapability(signed, fixture.issuer.privateKey),
    ).resolves.toBe(false)
    await expect(
      verifyPauseCapability(undefined, fixture.issuer.publicKey),
    ).resolves.toBe(false)
    await expect(
      verifyPauseCapability(null, fixture.issuer.publicKey),
    ).resolves.toBe(false)
    await expect(
      verifyPauseCapability({}, fixture.issuer.publicKey),
    ).resolves.toBe(false)
  })

  test('every signed scope field is covered by the issuer signature', async () => {
    const fixture = await keys()
    const signed = await signPauseCapability(
      claims(fixture),
      fixture.issuer.privateKey,
    )
    const tampering: [string, (base: PauseCapabilityV1) => unknown][] = [
      ['farm_id', (base) => ({ ...base, farm_id: randomUUID() })],
      ['agent_id', (base) => ({ ...base, agent_id: randomUUID() })],
      ['key_id', (base) => ({ ...base, key_id: randomUUID() })],
      ['assignment_id', (base) => ({ ...base, assignment_id: randomUUID() })],
      ['transport_id', (base) => ({ ...base, transport_id: randomUUID() })],
      ['account_id', (base) => ({ ...base, account_id: 'account_2' })],
      ['kid', (base) => ({ ...base, kid: 'issuer-2' })],
      ['issuer', (base) => ({ ...base, issuer: 'farm:other' })],
      ['printer_key', (base) => ({ ...base, printer_key: 'printer-2' })],
      ['credential_jti', (base) => ({ ...base, credential_jti: randomUUID() })],
      [
        'control_binding_sha256',
        (base) => ({ ...base, control_binding_sha256: digest() }),
      ],
      ['admission_nonce', (base) => ({ ...base, admission_nonce: digest() })],
      [
        'connector_fingerprint',
        (base) => ({ ...base, connector_fingerprint: 'SHA256:' + digest() }),
      ],
      ['origin', (base) => ({ ...base, origin: 'https://other.example' })],
      [
        'audience',
        (base) => ({ ...base, audience: 'open3dfarmmanager:other' }),
      ],
      ['role', (base) => ({ ...base, role: 'admin' as const })],
      ['actions', (base) => ({ ...base, actions: ['resume'] as const })],
      ['issued_at', (base) => ({ ...base, issued_at: base.issued_at + 1 })],
    ]
    for (const [field, mutate] of tampering) {
      const tampered = mutate(signed)
      await expect(
        verifyPauseCapability(tampered, fixture.issuer.publicKey),
      ).resolves.toBe(false)
    }
  })
})

describe('an explicit pause capability is required', () => {
  test('an admission challenge is not a pause capability', async () => {
    const fixture = await keys()
    const wire = canonicalize(challenge(fixture))
    expect(() => decodePauseCapability(wire)).toThrow()
    await expect(
      signPauseCapability(challenge(fixture), fixture.issuer.privateKey),
    ).rejects.toThrow()
  })

  test('a pause capability is not an admission proof', async () => {
    const fixture = await keys()
    const signed = await signPauseCapability(
      claims(fixture),
      fixture.issuer.privateKey,
    )
    const wire = canonicalize(signed)
    expect(() => decodePauseAdmissionProof(wire)).toThrow()
    await expect(
      signPauseAdmissionProof(signed, fixture.browser.privateKey),
    ).rejects.toThrow()
  })

  test('a capability signature is never an admission proof', async () => {
    const fixture = await keys()
    const signed = await signPauseCapability(
      claims(fixture),
      fixture.issuer.privateKey,
    )
    await expect(
      verifyPauseAdmissionProof(
        { challenge: challenge(fixture), signature: signed.signature },
        fixture.bound.publicKey,
      ),
    ).resolves.toBe(false)
  })

  test('an admission signature is never a capability signature', async () => {
    const fixture = await keys()
    const proof = await signPauseAdmissionProof(
      challenge(fixture),
      fixture.browser.privateKey,
    )
    const signed = await signPauseCapability(
      claims(fixture),
      fixture.issuer.privateKey,
    )
    await expect(
      verifyPauseCapability(
        { ...signed, signature: proof.signature },
        fixture.issuer.publicKey,
      ),
    ).resolves.toBe(false)
  })
})

describe('pause admission proof authority', () => {
  test('a proof signed by another browser key never verifies', async () => {
    const fixture = await keys()
    const proof = await signPauseAdmissionProof(
      challenge(fixture),
      fixture.other.privateKey,
    )
    await expect(
      verifyPauseAdmissionProof(proof, fixture.bound.publicKey),
    ).resolves.toBe(false)
  })

  test('a proof for one challenge never verifies against another', async () => {
    const fixture = await keys()
    const proof = await signPauseAdmissionProof(
      challenge(fixture),
      fixture.browser.privateKey,
    )
    await expect(
      verifyPauseAdmissionProof(
        { challenge: challenge(fixture), signature: proof.signature },
        fixture.bound.publicKey,
      ),
    ).resolves.toBe(false)
  })

  test('an admission proof without a signature never verifies', async () => {
    const fixture = await keys()
    await expect(
      verifyPauseAdmissionProof(
        { challenge: challenge(fixture) },
        fixture.bound.publicKey,
      ),
    ).resolves.toBe(false)
    await expect(
      verifyPauseAdmissionProof(undefined, fixture.bound.publicKey),
    ).resolves.toBe(false)
  })

  test('every challenged field is covered by the browser signature', async () => {
    const fixture = await keys()
    const proof = await signPauseAdmissionProof(
      challenge(fixture),
      fixture.browser.privateKey,
    )
    const tampering: [string, (base: PauseAdmissionChallenge) => unknown][] = [
      ['admission_nonce', (base) => ({ ...base, admission_nonce: digest() })],
      [
        'control_binding_sha256',
        (base) => ({ ...base, control_binding_sha256: digest() }),
      ],
      ['farm_id', (base) => ({ ...base, farm_id: randomUUID() })],
      ['agent_id', (base) => ({ ...base, agent_id: randomUUID() })],
      ['key_id', (base) => ({ ...base, key_id: randomUUID() })],
      ['assignment_id', (base) => ({ ...base, assignment_id: randomUUID() })],
      ['transport_id', (base) => ({ ...base, transport_id: randomUUID() })],
      ['account_id', (base) => ({ ...base, account_id: 'account_2' })],
      ['origin', (base) => ({ ...base, origin: 'https://other.example' })],
      [
        'audience',
        (base) => ({ ...base, audience: 'open3dfarmmanager:other' }),
      ],
    ]
    for (const [field, mutate] of tampering) {
      const tampered = mutate(proof.challenge)
      await expect(
        verifyPauseAdmissionProof(
          { challenge: tampered, signature: proof.signature },
          fixture.bound.publicKey,
        ),
      ).resolves.toBe(false)
    }
  })

  test('signing refuses an extractable key on both artifacts', async () => {
    const fixture = await keys()
    const extractableBrowser = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    )
    const extractableIssuer = await crypto.subtle.generateKey('Ed25519', true, [
      'sign',
      'verify',
    ])
    await expect(
      signPauseAdmissionProof(
        challenge(fixture),
        extractableBrowser.privateKey,
      ),
    ).rejects.toThrow(/Nonextractable P-256 private key required/)
    await expect(
      signPauseCapability(claims(fixture), extractableIssuer.privateKey),
    ).rejects.toThrow(/Trusted nonextractable Ed25519 issuer key required/)
  })
})

describe('pause capability lifetime', () => {
  test('a capability lives exactly the hard maximum and no longer', async () => {
    const fixture = await keys()
    const maximum = PAUSE_POLICY_HARD_MAXIMUMS.capabilityMs
    const atLimit = await signPauseCapability(
      claims(fixture, {
        issued_at: ISSUED_AT,
        expires_at: ISSUED_AT + maximum,
      }),
      fixture.issuer.privateKey,
    )
    await expect(
      verifyPauseCapability(atLimit, fixture.issuer.publicKey),
    ).resolves.toBe(true)
    await expect(
      signPauseCapability(
        claims(fixture, {
          issued_at: ISSUED_AT,
          expires_at: ISSUED_AT + maximum + 1,
        }),
        fixture.issuer.privateKey,
      ),
    ).rejects.toThrow()
  })

  test('an admission challenge lives exactly the hard maximum and no longer', async () => {
    const fixture = await keys()
    const maximum = PAUSE_POLICY_HARD_MAXIMUMS.admissionMs
    const atLimit = await signPauseAdmissionProof(
      challenge(fixture, {
        issued_at: ISSUED_AT,
        expires_at: ISSUED_AT + maximum,
      }),
      fixture.browser.privateKey,
    )
    await expect(
      verifyPauseAdmissionProof(atLimit, fixture.bound.publicKey),
    ).resolves.toBe(true)
    await expect(
      signPauseAdmissionProof(
        challenge(fixture, {
          issued_at: ISSUED_AT,
          expires_at: ISSUED_AT + maximum + 1,
        }),
        fixture.browser.privateKey,
      ),
    ).rejects.toThrow()
  })

  test('a lifetime that never elapses is refused', async () => {
    const fixture = await keys()
    await expect(
      signPauseCapability(
        claims(fixture, { issued_at: ISSUED_AT, expires_at: ISSUED_AT }),
        fixture.issuer.privateKey,
      ),
    ).rejects.toThrow()
    await expect(
      signPauseAdmissionProof(
        challenge(fixture, { issued_at: ISSUED_AT, expires_at: ISSUED_AT }),
        fixture.browser.privateKey,
      ),
    ).rejects.toThrow()
  })
})
