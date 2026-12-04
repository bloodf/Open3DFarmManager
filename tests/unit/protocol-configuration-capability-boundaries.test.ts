import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import { configurationBindingHash } from '../../packages/farm-protocol/src/configuration-binding.ts'
import {
  configurationCapabilityPayload,
  decodeConfigurationAdmissionProof,
  decodeConfigurationCapability,
  encodeConfigurationCapability,
  signConfigurationAdmissionProof,
  signConfigurationCapability,
  verifyConfigurationAdmissionProof,
  verifyConfigurationAuthorityEvidence,
  verifyConfigurationCapability,
} from '../../packages/farm-protocol/src/configuration-capability.ts'
import { configurationFrameTargetHash } from '../../packages/farm-protocol/src/configuration-frames.ts'

/**
 * Boundary coverage for the config-v1 capability module.
 *
 * The module is pure: a signed capability, a signed admission challenge and one
 * request frame are checked against one authenticated RTC session binding.
 * These tests drive the real verifier with synthetic in-process keys only. No
 * database, HTTP listener, simulator, browser or native RTC is involved, and
 * no physical printer is ever commanded.
 *
 * The existing configuration-contract suite already covers the happy path,
 * role and lifetime bounds, issuer separation, pause-proof substitution and
 * the frame action/operation/revision/target bindings. What it does not
 * cover is the capability's own self-consistency, the admission challenge's
 * remaining context fields, the invalid-binding refusal and the closed
 * claim set. Those gaps are what this file closes.
 */

const NOW = 1_800_000_000_000
const ORIGIN = 'https://farm.example.com'
const AUDIENCE = 'open3dfarm/connector'
const ids = {
  transport: '11111111-1111-4111-8111-111111111111',
  farm: '22222222-2222-4222-8222-222222222222',
  agent: '33333333-3333-4333-8333-333333333333',
  key: '44444444-4444-4444-8444-444444444444',
  jti: '55555555-5555-4555-8555-555555555555',
  capability: '66666666-6666-4666-8666-666666666666',
  challenge: '77777777-7777-4777-8777-777777777777',
  operation: '88888888-8888-4888-8888-888888888888',
  request: '99999999-9999-4999-8999-999999999999',
  foreign: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
}

const sha = async (value: string) =>
  base64url(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)),
    ),
  )

/** One canonical DTLS fingerprint: 32 colon separated uppercase hex octets. */
const dtls = (octet: string) =>
  Array.from({ length: 32 }, () => octet).join(':')

async function browserKeyPair() {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const publicKey = {
    kty: 'EC',
    crv: 'P-256',
    x: jwk.x!,
    y: jwk.y!,
  } as const
  return {
    pair,
    publicKey,
    thumbprint: await sha(canonicalize(publicKey)),
  }
}

async function fixture() {
  const browser = await browserKeyPair()
  const otherBrowser = await browserKeyPair()
  const issuer = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const connector = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const spkiBytes = new Uint8Array(
    await crypto.subtle.exportKey('spki', connector.publicKey),
  )
  const binding = {
    v: 1,
    purpose: 'configuration-rtc',
    protocol: 'config-v1',
    transport_id: ids.transport,
    farm_id: ids.farm,
    agent_id: ids.agent,
    account_id: 'account_owner',
    key_id: ids.key,
    browser_public_key: browser.publicKey,
    browser_thumbprint: browser.thumbprint,
    connector_public_key_spki: base64url(spkiBytes),
    connector_fingerprint:
      'SHA256:' +
      base64url(
        new Uint8Array(await crypto.subtle.digest('SHA-256', spkiBytes)),
      ),
    credential_jti: ids.jti,
    origin: ORIGIN,
    audience: AUDIENCE,
    browser_nonce: await sha('browser-nonce'),
    connector_nonce: await sha('connector-nonce'),
    issued_at: NOW,
    expires_at: NOW + 20_000,
    offer_sha256: await sha('offer'),
    answer_sha256: await sha('answer'),
    browser_dtls: dtls('AB'),
    connector_dtls: dtls('CD'),
  }
  return {
    browser,
    otherBrowser,
    issuer,
    binding,
    admissionNonce: await sha('admission-nonce'),
  }
}
type Fixture = Awaited<ReturnType<typeof fixture>>

type Claims = Record<string, unknown>

const target = {
  v: 1,
  protocol: 'config-v1',
  backend: 'kobralink-anycubic',
  model: { family: 'anycubic-kobra-x', provisional: true },
  endpoint: { ipv4: '192.168.1.50', port: 7125 },
  device_id: 'kobra-x-0001',
  bridge: { kind: 'connector-managed' },
} as const

const prepareFrame = {
  v: 1,
  protocol: 'config-v1',
  type: 'prepare',
  request_id: ids.request,
  operation_id: ids.operation,
  expected_revision: 4,
  target,
}

async function capabilityClaims(
  f: Fixture,
  overrides: Claims = {},
  frame: unknown = prepareFrame,
): Promise<Claims> {
  return {
    v: 1,
    purpose: 'configuration-authority',
    protocol: 'config-v1',
    capability_id: ids.capability,
    kid: 'issuer-1',
    issuer: 'open3dfarm/server',
    audience: AUDIENCE,
    origin: ORIGIN,
    issued_at: NOW,
    expires_at: NOW + 20_000,
    account_id: 'account_owner',
    role: 'owner',
    farm_id: ids.farm,
    agent_id: ids.agent,
    key_id: ids.key,
    transport_id: ids.transport,
    browser_public_key: f.browser.publicKey,
    browser_thumbprint: f.browser.thumbprint,
    connector_fingerprint: f.binding.connector_fingerprint,
    credential_jti: ids.jti,
    configuration_binding_sha256: await configurationBindingHash(f.binding),
    admission_nonce: f.admissionNonce,
    action: 'prepare',
    operation_id: ids.operation,
    expected_revision: 4,
    target_sha256: await configurationFrameTargetHash(frame),
    ...overrides,
  }
}

function challengeFor(claims: Claims, overrides: Claims = {}): Claims {
  return {
    v: 1,
    purpose: 'configuration-admission',
    protocol: 'config-v1',
    challenge_id: ids.challenge,
    capability_id: claims.capability_id,
    farm_id: claims.farm_id,
    agent_id: claims.agent_id,
    key_id: claims.key_id,
    transport_id: claims.transport_id,
    account_id: claims.account_id,
    browser_thumbprint: claims.browser_thumbprint,
    origin: claims.origin,
    audience: claims.audience,
    configuration_binding_sha256: claims.configuration_binding_sha256,
    admission_nonce: claims.admission_nonce,
    action: claims.action,
    operation_id: claims.operation_id,
    expected_revision: claims.expected_revision,
    target_sha256: claims.target_sha256,
    issued_at: NOW,
    expires_at: NOW + 6_000,
    ...overrides,
  }
}

async function evidence(
  f: Fixture,
  opts: {
    frame?: unknown
    claimOverrides?: Claims
    challengeOverrides?: Claims
    binding?: unknown
    now?: number
  } = {},
) {
  const frame = opts.frame ?? prepareFrame
  const claims = await capabilityClaims(f, opts.claimOverrides, frame)
  const capability = await signConfigurationCapability(
    claims,
    f.issuer.privateKey,
  )
  const admission = await signConfigurationAdmissionProof(
    challengeFor(claims, opts.challengeOverrides),
    f.browser.pair.privateKey,
  )
  return verifyConfigurationAuthorityEvidence({
    frame,
    capability,
    admission,
    binding: opts.binding ?? f.binding,
    issuerKey: f.issuer.publicKey,
    now: opts.now ?? NOW + 1_000,
  })
}

describe('configuration capability self-consistency', () => {
  it('refuses to issue a capability whose thumbprint is another key thumbprint', async () => {
    const f = await fixture()
    await expect(
      signConfigurationCapability(
        await capabilityClaims(f, {
          browser_thumbprint: f.otherBrowser.thumbprint,
        }),
        f.issuer.privateKey,
      ),
    ).rejects.toThrow()
  })

  it('refuses a validly signed capability whose thumbprint is another key thumbprint', async () => {
    const f = await fixture()
    const claims = await capabilityClaims(f, {
      browser_thumbprint: f.otherBrowser.thumbprint,
    })
    // A correct issuer signature over the mismatched claims must not rescue
    // them: the capability has to be self-consistent with its own key.
    const signature = base64url(
      new Uint8Array(
        await crypto.subtle.sign(
          { name: 'Ed25519' },
          f.issuer.privateKey,
          configurationCapabilityPayload(claims),
        ),
      ),
    )
    const forged = { ...claims, signature }
    expect(
      await verifyConfigurationCapability(forged, f.issuer.publicKey),
    ).toBe(false)
    const admission = await signConfigurationAdmissionProof(
      challengeFor(claims),
      f.browser.pair.privateKey,
    )
    expect(
      await verifyConfigurationAuthorityEvidence({
        frame: prepareFrame,
        capability: forged,
        admission,
        binding: f.binding,
        issuerKey: f.issuer.publicKey,
        now: NOW + 1_000,
      }),
    ).toMatchObject({ ok: false, reason: 'capability-signature' })
  })
})

describe('configuration capability action contract', () => {
  it('authorises only the action the request frame carries', async () => {
    const f = await fixture()
    const targetSha256 = await configurationFrameTargetHash(prepareFrame)
    const cancelFrame = {
      v: 1,
      protocol: 'config-v1',
      type: 'cancel',
      request_id: ids.request,
      operation_id: ids.operation,
      expected_revision: 4,
      target_sha256: targetSha256,
    }
    const cancelClaims = await capabilityClaims(
      f,
      { action: 'cancel', target_sha256: targetSha256 },
      cancelFrame,
    )
    const capability = await signConfigurationCapability(
      cancelClaims,
      f.issuer.privateKey,
    )
    const admission = await signConfigurationAdmissionProof(
      challengeFor(cancelClaims),
      f.browser.pair.privateKey,
    )
    expect(
      await verifyConfigurationAuthorityEvidence({
        frame: cancelFrame,
        capability,
        admission,
        binding: f.binding,
        issuerKey: f.issuer.publicKey,
        now: NOW + 1_000,
      }),
    ).toMatchObject({ ok: true })
    // The same cancel capability cannot drive a prepare frame.
    expect(
      await verifyConfigurationAuthorityEvidence({
        frame: prepareFrame,
        capability,
        admission,
        binding: f.binding,
        issuerKey: f.issuer.publicKey,
        now: NOW + 1_000,
      }),
    ).toMatchObject({ ok: false, reason: 'action-mismatch' })
  })

  it('refuses a capability that claims an action outside the closed set', async () => {
    const f = await fixture()
    for (const action of ['flash', 'delete', 'PREPARE', 'prepare ', '']) {
      await expect(
        signConfigurationCapability(
          await capabilityClaims(f, { action }),
          f.issuer.privateKey,
        ),
        String(action),
      ).rejects.toThrow()
    }
    // A tampered action on an otherwise signed capability is malformed.
    const capability = await signConfigurationCapability(
      await capabilityClaims(f),
      f.issuer.privateKey,
    )
    const admission = await signConfigurationAdmissionProof(
      challengeFor(await capabilityClaims(f)),
      f.browser.pair.privateKey,
    )
    expect(
      await verifyConfigurationAuthorityEvidence({
        frame: prepareFrame,
        capability: { ...capability, action: 'flash' },
        admission,
        binding: f.binding,
        issuerKey: f.issuer.publicKey,
        now: NOW + 1_000,
      }),
    ).toMatchObject({ ok: false, reason: 'malformed' })
  })

  it('refuses a capability that claims a role outside owner and admin', async () => {
    const f = await fixture()
    for (const role of ['Owner', 'OWNER', 'superuser', 'operator']) {
      await expect(
        signConfigurationCapability(
          await capabilityClaims(f, { role }),
          f.issuer.privateKey,
        ),
        String(role),
      ).rejects.toThrow()
    }
  })

  it('refuses a capability that carries a claim outside the closed schema', async () => {
    const f = await fixture()
    // Extra scope a capability must never be able to smuggle.
    for (const extra of [
      { printer_key: 'printer-1' },
      { assignment_id: ids.foreign },
      { actions: ['prepare', 'commit'] },
      { role_override: 'owner' },
      { permissions: ['configure'] },
    ]) {
      await expect(
        signConfigurationCapability(
          await capabilityClaims(f, extra),
          f.issuer.privateKey,
        ),
        JSON.stringify(extra),
      ).rejects.toThrow()
    }
    // A missing claim is refused as well.
    const { connector_fingerprint: _omitted, ...withoutFingerprint } =
      await capabilityClaims(f)
    await expect(
      signConfigurationCapability(withoutFingerprint, f.issuer.privateKey),
    ).rejects.toThrow()
  })

  it('refuses a capability whose identifiers or revision are malformed', async () => {
    const f = await fixture()
    for (const change of [
      { farm_id: 'ABCDEF00-1111-4111-8111-111111111111' },
      { farm_id: 'not-a-uuid' },
      { agent_id: ids.agent.replace('-', '') },
      { account_id: 'account owner' },
      { kid: 'issuer/1' },
      { issuer: 'open3dfarm server' },
      { expected_revision: -1 },
      { expected_revision: 0.5 },
      { expected_revision: 2_147_483_647 },
      { expected_revision: '4' },
      { issued_at: -1 },
      { expires_at: NOW },
    ]) {
      await expect(
        signConfigurationCapability(
          await capabilityClaims(f, change),
          f.issuer.privateKey,
        ),
        JSON.stringify(change),
      ).rejects.toThrow()
    }
  })
})

describe('configuration capability context cross-checks', () => {
  it('refuses evidence when the session binding is itself invalid', async () => {
    const f = await fixture()
    const cases: Array<[string, unknown]> = [
      [
        'a thumbprint that does not match the browser key',
        {
          ...f.binding,
          browser_thumbprint: f.otherBrowser.thumbprint,
        },
      ],
      [
        'a connector fingerprint that does not match the connector key',
        {
          ...f.binding,
          connector_fingerprint: 'SHA256:' + (await sha('other-connector')),
        },
      ],
      [
        'a missing claim',
        (() => {
          const { browser_thumbprint: _omitted, ...rest } = f.binding
          return rest
        })(),
      ],
      ['an unknown claim', { ...f.binding, extra_claim: 'x' }],
    ]
    for (const [label, binding] of cases)
      expect(await evidence(f, { binding }), label).toMatchObject({
        ok: false,
        reason: 'binding-invalid',
      })
  })

  it('refuses an admission challenge that names another transport, thumbprint, origin, audience or binding', async () => {
    const f = await fixture()
    const cases: Array<[string, Claims]> = [
      ['transport', { transport_id: ids.foreign }],
      ['thumbprint', { browser_thumbprint: f.otherBrowser.thumbprint }],
      ['origin', { origin: 'https://evil.example.com' }],
      ['audience', { audience: 'open3dfarm/other' }],
      ['binding', { configuration_binding_sha256: await sha('other-binding') }],
    ]
    for (const [label, patch] of cases)
      expect(
        await evidence(f, { challengeOverrides: patch }),
        label,
      ).toMatchObject({ ok: false, reason: 'context-mismatch' })
  })

  it('refuses an admission challenge that outlives the capability', async () => {
    const f = await fixture()
    // The challenge is still fresh at the checked instant, but it ends after
    // the capability that must contain it.
    expect(
      await evidence(f, {
        claimOverrides: { expires_at: NOW + 2_000 },
        challengeOverrides: { issued_at: NOW - 1_000, expires_at: NOW + 6_000 },
      }),
    ).toMatchObject({ ok: false, reason: 'admission-expired' })
  })

  it('accepts an admission challenge that expires exactly with the capability', async () => {
    const f = await fixture()
    expect(
      await evidence(f, {
        claimOverrides: { expires_at: NOW + 6_000 },
        challengeOverrides: { expires_at: NOW + 6_000 },
      }),
    ).toMatchObject({ ok: true })
  })
})

describe('configuration capability malformed wire', () => {
  it('refuses a capability wire that is not canonical', async () => {
    const f = await fixture()
    const capability = await signConfigurationCapability(
      await capabilityClaims(f),
      f.issuer.privateKey,
    )
    const wire = encodeConfigurationCapability(capability)
    const parsed = JSON.parse(wire) as Record<string, unknown>
    const entries = Object.entries(parsed)
    expect(() =>
      decodeConfigurationCapability(
        JSON.stringify(Object.fromEntries([...entries].reverse())),
      ),
    ).toThrow()
    expect(() =>
      decodeConfigurationCapability(
        JSON.stringify({ ...parsed, unexpected_claim: 'x' }),
      ),
    ).toThrow()
    expect(() =>
      decodeConfigurationCapability(
        JSON.stringify({ ...parsed, signature: 'A'.repeat(85) + 'B' }),
      ),
    ).toThrow()
  })

  it('refuses a capability whose signature is malformed', async () => {
    const f = await fixture()
    const capability = await signConfigurationCapability(
      await capabilityClaims(f),
      f.issuer.privateKey,
    )
    const admission = await signConfigurationAdmissionProof(
      challengeFor(await capabilityClaims(f)),
      f.browser.pair.privateKey,
    )
    for (const signature of [
      'not base64!',
      'A'.repeat(85),
      'A'.repeat(85) + 'B',
      'A'.repeat(87),
    ]) {
      expect(
        await verifyConfigurationCapability(
          { ...capability, signature },
          f.issuer.publicKey,
        ),
        signature,
      ).toBe(false)
      expect(
        await verifyConfigurationAuthorityEvidence({
          frame: prepareFrame,
          capability: { ...capability, signature },
          admission,
          binding: f.binding,
          issuerKey: f.issuer.publicKey,
          now: NOW + 1_000,
        }),
        signature,
      ).toMatchObject({ ok: false, reason: 'malformed' })
    }
  })

  it('refuses an admission proof whose challenge carries an unknown claim', async () => {
    const f = await fixture()
    const claims = await capabilityClaims(f)
    const challenge = challengeFor(claims, { role: 'viewer' })
    await expect(
      signConfigurationAdmissionProof(challenge, f.browser.pair.privateKey),
    ).rejects.toThrow()
    const admission = await signConfigurationAdmissionProof(
      challengeFor(claims),
      f.browser.pair.privateKey,
    )
    const tampered = {
      ...admission,
      challenge: { ...admission.challenge, role: 'viewer' },
    }
    expect(
      await verifyConfigurationAdmissionProof(tampered, f.browser.publicKey),
    ).toBe(false)
    expect(() =>
      decodeConfigurationAdmissionProof(JSON.stringify(tampered)),
    ).toThrow()
  })
})
