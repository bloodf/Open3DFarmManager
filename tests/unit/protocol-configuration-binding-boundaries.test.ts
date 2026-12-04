import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import {
  configurationBindingFromDescriptions,
  configurationBindingHash,
  configurationSessionProofPayload,
  connectorFingerprintFromSpki,
  signConfigurationSessionProof,
  validateConfigurationSessionBinding,
  verifyConfigurationSessionPair,
  verifyConfigurationSessionProof,
  type ConfigurationPeerRole,
} from '../../packages/farm-protocol/src/configuration-binding.ts'
import { controlSdpHash } from '../../packages/farm-protocol/src/control-session-binding.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'

// Synthetic in-process keys and SDP text only. No transport is created.
const NOW = 1_800_000_000_000
const uuid = (digit: string) =>
  `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`
const nonce = (seed: number) => base64url(new Uint8Array(32).fill(seed))
const dtls = (byte: string) => Array.from({ length: 32 }, () => byte).join(':')
const sdp = (byte: string, extra = '') =>
  `v=0\r\na=fingerprint:sha-256 ${dtls(byte)}\r\n${extra}`
const offer = sdp('AA')
const answer = sdp('BB')

async function connectorIdentity() {
  const keys = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const spki = base64url(
    new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey)),
  )
  return {
    privateKey: keys.privateKey,
    spki,
    fingerprint: await connectorFingerprintFromSpki(spki),
  }
}

async function fixture() {
  const browser = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const jwk = await crypto.subtle.exportKey('jwk', browser.publicKey)
  const browserPublic = {
    kty: 'EC' as const,
    crv: 'P-256' as const,
    x: jwk.x!,
    y: jwk.y!,
  }
  const connector = await connectorIdentity()
  const binding = {
    v: 1 as const,
    purpose: 'configuration-rtc' as const,
    protocol: 'config-v1' as const,
    transport_id: uuid('1'),
    farm_id: uuid('2'),
    agent_id: uuid('3'),
    account_id: 'synthetic-account',
    key_id: uuid('4'),
    browser_public_key: browserPublic,
    browser_thumbprint: base64url(
      new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(canonicalize(browserPublic)),
        ),
      ),
    ),
    connector_public_key_spki: connector.spki,
    connector_fingerprint: connector.fingerprint,
    credential_jti: uuid('5'),
    origin: 'https://farm.example.test',
    audience: 'synthetic:config',
    browser_nonce: nonce(1),
    connector_nonce: nonce(2),
    issued_at: NOW,
    expires_at: NOW + 20_000,
    offer_sha256: await controlSdpHash(offer),
    answer_sha256: await controlSdpHash(answer),
    browser_dtls: dtls('BB'),
    connector_dtls: dtls('AA'),
  }
  const proof = async (
    role: ConfigurationPeerRole,
    signed: typeof binding = binding,
  ) => ({
    v: 1 as const,
    role,
    binding: signed,
    signature: await signConfigurationSessionProof(
      signed,
      role,
      role === 'browser' ? browser.privateKey : connector.privateKey,
    ),
  })
  return { browser, connector, binding, proof }
}

/** Each peer sees its own description as local. */
const view = (role: ConfigurationPeerRole, o = offer, a = answer) =>
  role === 'connector'
    ? { role, localSdp: o, remoteSdp: a }
    : { role, localSdp: a, remoteSdp: o }
const roles = ['browser', 'connector'] as const

describe('configuration session pair target boundaries', () => {
  it('refuses two individually valid proofs that name different targets or sessions', async () => {
    const f = await fixture()
    const browser = await f.proof('browser')
    const connector = await f.proof('connector')
    expect(await verifyConfigurationSessionPair(browser, connector)).toEqual(
      f.binding,
    )

    const patches: Partial<typeof f.binding>[] = [
      { account_id: 'synthetic-account-2' },
      { farm_id: uuid('6') },
      { agent_id: uuid('7') },
      { key_id: uuid('8') },
      { transport_id: uuid('9') },
      { credential_jti: uuid('a') },
      { audience: 'synthetic:other' },
      { connector_nonce: nonce(9) },
    ]
    for (const patch of patches) {
      const other = { ...f.binding, ...patch }
      const otherBrowser = await f.proof('browser', other)
      const otherConnector = await f.proof('connector', other)
      const label = canonicalize(patch)
      // Both signatures are genuine, so only cross-proof equality can refuse.
      expect(
        await verifyConfigurationSessionProof(
          other,
          'connector',
          otherConnector.signature,
        ),
        label,
      ).toBe(true)
      expect(
        await verifyConfigurationSessionPair(browser, otherConnector),
        label,
      ).toBeNull()
      expect(
        await verifyConfigurationSessionPair(otherBrowser, connector),
        label,
      ).toBeNull()
      // Relabelling an old signature cannot retarget it.
      expect(
        await verifyConfigurationSessionPair(otherBrowser, {
          ...connector,
          binding: other,
        }),
        label,
      ).toBeNull()
    }
  })

  it('refuses a pair unless each slot holds a genuine signature for its role', async () => {
    const f = await fixture()
    const browser = await f.proof('browser')
    const connector = await f.proof('connector')
    const stranger = await connectorIdentity()
    const strangerSignature = base64url(
      new Uint8Array(
        await crypto.subtle.sign(
          'Ed25519',
          stranger.privateKey,
          configurationSessionProofPayload(f.binding, 'connector'),
        ),
      ),
    )
    const cases: [string, unknown, unknown][] = [
      ['swapped slots', connector, browser],
      ['browser twice', browser, browser],
      ['connector twice', connector, connector],
      ['missing browser', undefined, connector],
      ['missing connector', browser, undefined],
      [
        'foreign connector key',
        browser,
        { ...connector, signature: strangerSignature },
      ],
      [
        'connector signature in browser proof',
        { ...browser, signature: connector.signature },
        connector,
      ],
      [
        'browser signature in connector proof',
        browser,
        { ...connector, signature: browser.signature },
      ],
    ]
    for (const [label, b, c] of cases)
      expect(await verifyConfigurationSessionPair(b, c), label).toBeNull()
  })

  it('does not carry a signature over to a self-consistent replacement Connector', async () => {
    const f = await fixture()
    const signed = await f.proof('connector')
    const browser = await f.proof('browser')
    const replacement = await connectorIdentity()
    const replaced = {
      ...f.binding,
      connector_public_key_spki: replacement.spki,
      connector_fingerprint: replacement.fingerprint,
    }
    await expect(
      validateConfigurationSessionBinding(replaced),
    ).resolves.toEqual(replaced)
    expect(
      await verifyConfigurationSessionProof(
        replaced,
        'browser',
        browser.signature,
      ),
    ).toBe(false)
    expect(
      await verifyConfigurationSessionProof(
        replaced,
        'connector',
        signed.signature,
      ),
    ).toBe(false)
  })

  it('never supplies a missing farm, agent, account, key or transport', async () => {
    const f = await fixture()
    for (const field of [
      'farm_id',
      'agent_id',
      'account_id',
      'key_id',
      'transport_id',
    ] as const) {
      const { [field]: _omitted, ...partial } = f.binding
      await expect(
        validateConfigurationSessionBinding(partial),
        field,
      ).rejects.toThrow()
      await expect(configurationBindingHash(partial), field).rejects.toThrow()
      await expect(
        signConfigurationSessionProof(
          partial,
          'connector',
          f.connector.privateKey,
        ),
        field,
      ).rejects.toThrow()
    }
  })
})

describe('configuration description pins', () => {
  it('accepts the negotiated descriptions from either peer', async () => {
    const f = await fixture()
    for (const role of roles) {
      const { localSdp, remoteSdp } = view(role)
      await expect(
        configurationBindingFromDescriptions(
          f.binding,
          role,
          localSdp,
          remoteSdp,
        ),
      ).resolves.toEqual(f.binding)
    }
  })

  it('refuses each stale or foreign pin on its own, even with genuine proofs', async () => {
    const f = await fixture()
    const patches: Partial<typeof f.binding>[] = [
      { offer_sha256: await controlSdpHash(sdp('AA', 's=stale\r\n')) },
      { answer_sha256: await controlSdpHash(sdp('BB', 's=stale\r\n')) },
      { browser_dtls: dtls('CC') },
      { connector_dtls: dtls('CC') },
    ]
    for (const patch of patches) {
      const stale = { ...f.binding, ...patch }
      const browser = await f.proof('browser', stale)
      const connector = await f.proof('connector', stale)
      expect(await verifyConfigurationSessionPair(browser, connector)).toEqual(
        stale,
      )
      for (const role of roles) {
        const label = `${role} ${canonicalize(patch)}`
        const descriptions = view(role)
        await expect(
          configurationBindingFromDescriptions(
            stale,
            role,
            descriptions.localSdp,
            descriptions.remoteSdp,
          ),
          label,
        ).rejects.toThrow('Configuration descriptions do not match binding')
        expect(
          await verifyConfigurationSessionPair(
            browser,
            connector,
            descriptions,
          ),
          label,
        ).toBeNull()
      }
    }
  })

  it('refuses relay candidates even when the binding pins their exact bytes', async () => {
    const f = await fixture()
    const relay = 'a=candidate:1 1 udp 1 192.0.2.1 9 typ relay\r\n'
    const relayOffer = sdp('AA', relay)
    const pinned = {
      ...f.binding,
      offer_sha256: base64url(
        new Uint8Array(
          await crypto.subtle.digest(
            'SHA-256',
            new TextEncoder().encode(relayOffer),
          ),
        ),
      ),
    }
    const browser = await f.proof('browser', pinned)
    const connector = await f.proof('connector', pinned)
    for (const role of roles) {
      const descriptions = view(role, relayOffer)
      await expect(
        configurationBindingFromDescriptions(
          pinned,
          role,
          descriptions.localSdp,
          descriptions.remoteSdp,
        ),
        role,
      ).rejects.toThrow('Invalid direct control SDP')
      expect(
        await verifyConfigurationSessionPair(browser, connector, descriptions),
        role,
      ).toBeNull()
    }
  })

  it('refuses an unnamed peer role instead of assuming one', async () => {
    const f = await fixture()
    for (const role of [undefined, '', 'owner'])
      await expect(
        configurationBindingFromDescriptions(
          f.binding,
          role as never,
          offer,
          answer,
        ),
        String(role),
      ).rejects.toThrow('Invalid configuration proof role')
  })
})
