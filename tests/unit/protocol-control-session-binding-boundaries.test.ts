// SPDX-License-Identifier: AGPL-3.0-or-later
// Refusal boundaries of the control session binding (#576, #668). Synthetic
// in-process keys and SDP only: no peer, socket or printer is involved.
import { createHash, randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, test } from 'vitest'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import {
  controlBindingFromDescriptions,
  controlBindingHash,
  controlDtlsFingerprint,
  controlSdpHash,
  decodeControlProof,
  encodeControlProof,
  signControlSessionProof,
  validateControlSessionBinding,
  verifyControlSessionProof,
  type ControlPeerRole,
  type ControlSessionBinding,
} from '../../packages/farm-protocol/src/control-session-binding.ts'

const roles = ['browser', 'connector'] as const
const digest = (seed: string) =>
  createHash('sha256').update(seed).digest('base64url')
const pin = (byte: string) => Array(32).fill(byte).join(':')
const sdp = (byte: string) =>
  `v=0\r\na=fingerprint:sha-256 ${pin(byte)}\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n`
const offer = sdp('AA')
const answer = sdp('BB')

async function browserIdentity() {
  const keys = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    keys.publicKey,
  )
  const validated = await validateBrowserDevicePublicKey({ kty, crv, x, y })
  return { keys, ...validated }
}

async function connectorIdentity() {
  const keys = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const spki = Buffer.from(
    await crypto.subtle.exportKey('spki', keys.publicKey),
  )
  return {
    keys,
    spki: spki.toString('base64url'),
    fingerprint:
      'SHA256:' + createHash('sha256').update(spki).digest('base64url'),
  }
}

let browser: Awaited<ReturnType<typeof browserIdentity>>
let connector: Awaited<ReturnType<typeof connectorIdentity>>
let binding: ControlSessionBinding
let signatures: Record<ControlPeerRole, string>

const privateKey = (role: ControlPeerRole) =>
  role === 'browser' ? browser.keys.privateKey : connector.keys.privateKey

beforeAll(async () => {
  browser = await browserIdentity()
  connector = await connectorIdentity()
  binding = {
    v: 1,
    purpose: 'pause-rtc',
    transport_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    account_id: 'account_1',
    key_id: randomUUID(),
    assignment_id: randomUUID(),
    browser_public_key: browser.publicKey,
    browser_thumbprint: browser.thumbprint,
    connector_public_key_spki: connector.spki,
    connector_fingerprint: connector.fingerprint,
    credential_jti: randomUUID(),
    origin: 'https://farm.example.test',
    audience: 'open3dfarmmanager:pause',
    browser_nonce: digest('browser-nonce'),
    connector_nonce: digest('connector-nonce'),
    issued_at: 1000,
    expires_at: 21000,
    offer_sha256: await controlSdpHash(offer),
    answer_sha256: await controlSdpHash(answer),
    browser_dtls: pin('BB'),
    connector_dtls: pin('AA'),
  }
  signatures = {
    browser: await signControlSessionProof(
      binding,
      'browser',
      privateKey('browser'),
    ),
    connector: await signControlSessionProof(
      binding,
      'connector',
      privateKey('connector'),
    ),
  }
})

describe('a proof is bound to one authenticated session', () => {
  test('no signature carries over to a binding with any other scope value', async () => {
    const otherBrowser = await browserIdentity()
    const otherConnector = await connectorIdentity()
    // Every replacement is itself a valid binding, so only the signature can
    // refuse it. A field added to the schema must be listed here too.
    const replacements: Record<
      Exclude<keyof ControlSessionBinding, 'v' | 'purpose'>,
      Partial<ControlSessionBinding>
    > = {
      transport_id: { transport_id: randomUUID() },
      farm_id: { farm_id: randomUUID() },
      agent_id: { agent_id: randomUUID() },
      account_id: { account_id: 'account_2' },
      key_id: { key_id: randomUUID() },
      assignment_id: { assignment_id: randomUUID() },
      browser_public_key: {
        browser_public_key: otherBrowser.publicKey,
        browser_thumbprint: otherBrowser.thumbprint,
      },
      browser_thumbprint: {
        browser_public_key: otherBrowser.publicKey,
        browser_thumbprint: otherBrowser.thumbprint,
      },
      connector_public_key_spki: {
        connector_public_key_spki: otherConnector.spki,
        connector_fingerprint: otherConnector.fingerprint,
      },
      connector_fingerprint: {
        connector_public_key_spki: otherConnector.spki,
        connector_fingerprint: otherConnector.fingerprint,
      },
      credential_jti: { credential_jti: randomUUID() },
      origin: { origin: 'https://other.example.test' },
      audience: { audience: 'open3dfarmmanager:other' },
      browser_nonce: { browser_nonce: digest('other-browser-nonce') },
      connector_nonce: { connector_nonce: digest('other-connector-nonce') },
      issued_at: { issued_at: 1001 },
      expires_at: { expires_at: 21001 },
      offer_sha256: { offer_sha256: digest('other-offer') },
      answer_sha256: { answer_sha256: digest('other-answer') },
      browser_dtls: { browser_dtls: pin('CC') },
      connector_dtls: { connector_dtls: pin('CC') },
    }
    expect(Object.keys(replacements).sort()).toEqual(
      Object.keys(binding)
        .filter((field) => field !== 'v' && field !== 'purpose')
        .sort(),
    )
    const originalHash = await controlBindingHash(binding)
    for (const role of roles) {
      expect(
        await verifyControlSessionProof(binding, role, signatures[role]),
      ).toBe(true)
    }
    for (const [field, patch] of Object.entries(replacements)) {
      const changed = await validateControlSessionBinding({
        ...binding,
        ...patch,
      })
      expect(await controlBindingHash(changed), field).not.toBe(originalHash)
      for (const role of roles) {
        expect(
          await verifyControlSessionProof(changed, role, signatures[role]),
          `${field} as ${role}`,
        ).toBe(false)
      }
    }
  })

  test('unknown revisions, malformed bindings and bad signatures resolve to false', async () => {
    const { credential_jti: _omitted, ...missing } = binding
    for (const input of [
      { ...binding, v: 2 },
      { ...binding, purpose: 'configuration-rtc' },
      { ...binding, command_scope: 'all' },
      { ...binding, expires_at: binding.issued_at },
      missing,
      null,
    ]) {
      await expect(
        verifyControlSessionProof(input, 'browser', signatures.browser),
      ).resolves.toBe(false)
    }
    for (const signature of [
      '',
      signatures.browser.slice(0, -1),
      signatures.browser + '=',
    ]) {
      await expect(
        verifyControlSessionProof(binding, 'browser', signature),
      ).resolves.toBe(false)
    }
    await expect(
      verifyControlSessionProof(
        binding,
        'issuer' as ControlPeerRole,
        signatures.connector,
      ),
    ).resolves.toBe(false)
  })

  test('only the non-extractable private key of the role may sign', async () => {
    const extractable = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    )
    const otherCurve = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-384' },
      false,
      ['sign', 'verify'],
    )
    const extractableConnector = await crypto.subtle.generateKey(
      'Ed25519',
      true,
      ['sign', 'verify'],
    )
    const refused: [ControlPeerRole, CryptoKey][] = [
      ['browser', extractable.privateKey],
      ['browser', otherCurve.privateKey],
      ['browser', browser.keys.publicKey],
      ['browser', connector.keys.privateKey],
      ['connector', extractableConnector.privateKey],
      ['connector', connector.keys.publicKey],
      ['connector', browser.keys.privateKey],
    ]
    for (const [role, key] of refused) {
      await expect(signControlSessionProof(binding, role, key)).rejects.toThrow(
        'Invalid control signing key',
      )
    }
  })
})

describe('proof wire frames', () => {
  const proof = () => ({
    v: 1 as const,
    role: 'browser' as const,
    binding,
    signature: signatures.browser,
  })

  test('only the canonical encoding of a known revision decodes', () => {
    const wire = encodeControlProof(proof())
    expect(decodeControlProof(wire)).toEqual(proof())
    const parsed = JSON.parse(wire) as Record<string, unknown>
    for (const frame of [
      ' ' + wire,
      JSON.stringify(parsed, null, 1),
      JSON.stringify({ v: 1, ...parsed }),
      wire.replace('{', '{"role":"connector",'),
      wire.replace(/"v":1}$/, '"v":2}'),
      wire.replace('"v":1},', '"v":2},'),
      wire.replace('"role":"browser"', '"role":"issuer"'),
      wire.replace('{', '{"actions":["pause"],'),
    ]) {
      expect(frame).not.toBe(wire)
      expect(() => decodeControlProof(frame), frame).toThrow()
    }
  })

  test('non-text and oversized frames are refused before parsing', () => {
    const wire = encodeControlProof(proof())
    for (const frame of [
      undefined,
      proof(),
      new TextEncoder().encode(wire),
      wire.padEnd(8193, ' '),
    ]) {
      expect(() => decodeControlProof(frame)).toThrow(
        'Invalid control proof frame',
      )
    }
  })
})

describe('descriptions must match the signed session', () => {
  test('each peer accepts only its own side of the exact offer and answer', async () => {
    await expect(
      controlBindingFromDescriptions(binding, 'connector', offer, answer),
    ).resolves.toEqual(binding)
    await expect(
      controlBindingFromDescriptions(binding, 'browser', answer, offer),
    ).resolves.toEqual(binding)
    const mismatch = 'Control descriptions do not match binding'
    // Swapped sides, then a change that keeps the pin but not the SDP bytes.
    for (const [role, local, remote] of [
      ['connector', answer, offer],
      ['browser', offer, answer],
      ['connector', offer + 'a=extra\r\n', answer],
      ['connector', offer, answer + 'a=extra\r\n'],
    ] as const) {
      await expect(
        controlBindingFromDescriptions(binding, role, local, remote),
      ).rejects.toThrow(mismatch)
    }
    // SDP hashes agree, but a signed DTLS pin names another certificate.
    for (const patch of [
      { browser_dtls: pin('CC') },
      { connector_dtls: pin('CC') },
    ]) {
      await expect(
        controlBindingFromDescriptions(
          { ...binding, ...patch },
          'connector',
          offer,
          answer,
        ),
      ).rejects.toThrow(mismatch)
    }
    await expect(
      controlBindingFromDescriptions(
        binding,
        'issuer' as ControlPeerRole,
        offer,
        answer,
      ),
    ).rejects.toThrow('Invalid control peer role')
  })

  test('one repeated sha-256 pin is accepted and ambiguous pins are refused', () => {
    const line = `a=fingerprint:sha-256 ${pin('AA')}\r\n`
    expect(controlDtlsFingerprint(offer + line.toLowerCase())).toBe(pin('AA'))
    for (const extra of [
      `a=fingerprint:sha-256 ${pin('CC')}\r\n`,
      `a=fingerprint:sha-1 ${pin('AA')}\r\n`,
      ` a=fingerprint:sha-256 ${pin('CC')}\r\n`,
      `A=FINGERPRINT:sha-256 ${pin('CC')}\r\n`,
      `a=fingerprint:sha-256 ${pin('AA')} extra\r\n`,
    ]) {
      expect(() => controlDtlsFingerprint(offer + extra), extra).toThrow()
    }
    expect(() => controlDtlsFingerprint('v=0\r\n')).toThrow(
      'Unique control DTLS fingerprint required',
    )
  })

  test('relay, malformed or oversized SDP is refused and never hashed', async () => {
    const relay = 'a=candidate:1 1 udp 1 192.0.2.1 9 typ relay'
    for (const input of [
      offer + relay + '\r\n',
      offer + relay.toUpperCase() + ' raddr 192.0.2.2 rport 9\r\n',
      'v=1' + offer.slice(3),
      ' ' + offer,
      offer + 'a=x:' + 'a'.repeat(7000),
      // Under the character limit, over the UTF-8 byte limit.
      offer + 'a=x:' + 'é'.repeat(3500),
      offer + 'a=x:\ud800',
    ]) {
      expect(() => controlDtlsFingerprint(input)).toThrow()
      await expect(controlSdpHash(input)).rejects.toThrow()
    }
  })
})
