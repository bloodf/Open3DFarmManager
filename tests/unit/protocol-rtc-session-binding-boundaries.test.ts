import { randomBytes, randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import {
  base64url,
  decodeBase64url,
} from '../../packages/farm-protocol/src/encoding.ts'
import {
  RtcSessionBinding,
  encodeRtcProof,
  rtcBindingFromDescriptions,
  rtcDtlsFingerprint,
  rtcSdpHash,
  rtcSessionProofPayload,
  signRtcSessionProof,
  verifyExpectedRtcProof,
  verifyRtcSessionProof,
  type RtcPeerRole,
} from '../../packages/farm-protocol/src/rtc-session-binding.ts'

// Synthetic in-process keys and descriptions only: no peer connection is made.
const roles = ['browser', 'connector'] as const
const nonce = () => base64url(randomBytes(32))
const pin = (hex: string) => Array(32).fill(hex).join(':')
const sdp = (hex: string) => `v=0\r\na=fingerprint:sha-256 ${pin(hex)}\r\n`
const offer = sdp('AB')
const answer = sdp('CD')

async function peerKeys() {
  const browser = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const connector = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const jwk = await crypto.subtle.exportKey('jwk', browser.publicKey)
  const device = await validateBrowserDevicePublicKey({
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
  })
  const spki = new Uint8Array(
    await crypto.subtle.exportKey('spki', connector.publicKey),
  )
  return {
    privateKey: {
      browser: browser.privateKey,
      connector: connector.privateKey,
    },
    publicKey: { browser: browser.publicKey, connector: connector.publicKey },
    identity: {
      browser_public_key: device.publicKey,
      browser_thumbprint: device.thumbprint,
      connector_public_key_spki: base64url(spki),
      connector_fingerprint:
        'SHA256:' +
        base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', spki))),
    },
  }
}

type Keys = Awaited<ReturnType<typeof peerKeys>>

async function v1Binding(keys: Keys) {
  return RtcSessionBinding.parse({
    v: 1,
    purpose: 'read-only-rtc',
    transport_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    account_id: 'synthetic_account',
    key_id: randomUUID(),
    ...keys.identity,
    credential_jti: randomUUID(),
    origin: 'https://farm.example',
    audience: 'farm-test',
    browser_nonce: nonce(),
    connector_nonce: nonce(),
    issued_at: 1000,
    expires_at: 31000,
    commands_enabled: false,
    offer_sha256: await rtcSdpHash(offer),
    answer_sha256: await rtcSdpHash(answer),
    browser_dtls: rtcDtlsFingerprint(answer),
    connector_dtls: rtcDtlsFingerprint(offer),
  })
}

async function signedProof(
  binding: RtcSessionBinding,
  role: RtcPeerRole,
  keys: Keys,
) {
  const signature = await signRtcSessionProof(
    binding,
    role,
    keys.privateKey[role],
  )
  const wire = encodeRtcProof({ v: binding.v, role, binding, signature })
  return { signature, wire }
}

/** The same signature inside an envelope that claims a different binding. */
const transplant = (
  binding: RtcSessionBinding,
  role: RtcPeerRole,
  signature: string,
) => encodeRtcProof({ v: binding.v, role, binding, signature })

describe('RTC session binding refusal boundaries', () => {
  it('never carries a proof across camera printer scopes or binding versions', async () => {
    const keys = await peerKeys()
    const unscopedV1 = await v1Binding(keys)
    const unscoped = RtcSessionBinding.parse({
      ...unscopedV1,
      v: 2,
      assignment_count: 2,
      assignment_digest: nonce(),
    })
    const printerA = RtcSessionBinding.parse({
      ...unscoped,
      camera_printer_id: randomUUID(),
    })
    const printerB = RtcSessionBinding.parse({
      ...unscoped,
      camera_printer_id: randomUUID(),
    })
    const scopes = { unscopedV1, unscoped, printerA, printerB }

    for (const role of roles) {
      for (const [signedName, signed] of Object.entries(scopes)) {
        const proof = await signedProof(signed, role, keys)
        for (const [expectedName, expected] of Object.entries(scopes)) {
          const same = signedName === expectedName
          const label = `${role}: ${signedName} used for ${expectedName}`
          // A genuine signature for the expected scope must not be accepted
          // inside an envelope that claims another one.
          const genuine = await signedProof(expected, role, keys)
          expect(
            await verifyExpectedRtcProof(
              expected,
              role,
              transplant(signed, role, genuine.signature),
            ),
            `${label} with relabelled envelope`,
          ).toBe(same)
          expect(
            await verifyExpectedRtcProof(expected, role, proof.wire),
            label,
          ).toBe(same)
          // Rewriting the envelope to the expected scope passes the equality
          // check, so the signature itself has to refuse it.
          expect(
            await verifyExpectedRtcProof(
              expected,
              role,
              transplant(expected, role, proof.signature),
            ),
            `${label} with rewritten envelope`,
          ).toBe(same)
        }
      }
    }

    expect(
      RtcSessionBinding.safeParse({
        ...unscopedV1,
        camera_printer_id: printerA.agent_id,
      }).success,
    ).toBe(false)
  })

  it('refuses a superseded session signature rewritten onto the renewed binding', async () => {
    const keys = await peerKeys()
    const previous = await v1Binding(keys)
    const renewals = {
      'new session': {
        transport_id: randomUUID(),
        credential_jti: randomUUID(),
        browser_nonce: nonce(),
        connector_nonce: nonce(),
        issued_at: 31000,
        expires_at: 61000,
      },
      'new lifetime only': { issued_at: 31000, expires_at: 61000 },
      'new credential only': { credential_jti: randomUUID() },
      'other farm': { farm_id: randomUUID() },
      'other agent': { agent_id: randomUUID() },
    }
    for (const role of roles) {
      const stale = await signedProof(previous, role, keys)
      expect(await verifyExpectedRtcProof(previous, role, stale.wire)).toBe(
        true,
      )
      for (const [name, patch] of Object.entries(renewals)) {
        const current = RtcSessionBinding.parse({ ...previous, ...patch })
        expect(
          await verifyExpectedRtcProof(
            current,
            role,
            transplant(current, role, stale.signature),
          ),
          `${role}: ${name}`,
        ).toBe(false)
      }
    }
  })

  it('requires both identity pins to match their keys even when the signature is genuine', async () => {
    const trusted = await peerKeys()
    const other = await peerKeys()
    const binding = await v1Binding(trusted)
    const {
      browser_public_key,
      browser_thumbprint,
      connector_public_key_spki,
      connector_fingerprint,
    } = other.identity
    const cases = [
      {
        name: 'substituted browser key under the trusted thumbprint',
        role: 'browser',
        signer: other,
        patch: { browser_public_key },
      },
      {
        name: 'substituted connector key under the trusted fingerprint',
        role: 'connector',
        signer: other,
        patch: { connector_public_key_spki },
      },
      {
        name: 'browser proof with a foreign browser thumbprint',
        role: 'browser',
        signer: trusted,
        patch: { browser_thumbprint },
      },
      {
        name: 'browser proof with a foreign connector fingerprint',
        role: 'browser',
        signer: trusted,
        patch: { connector_fingerprint },
      },
      {
        name: 'connector proof with a foreign browser thumbprint',
        role: 'connector',
        signer: trusted,
        patch: { browser_thumbprint },
      },
      {
        name: 'connector proof with a foreign connector fingerprint',
        role: 'connector',
        signer: trusted,
        patch: { connector_fingerprint },
      },
    ] as const

    for (const { name, role, signer, patch } of cases) {
      const inconsistent = RtcSessionBinding.parse({ ...binding, ...patch })
      const proof = await signedProof(inconsistent, role, signer)
      // Control: the signature is valid for these bytes, so only the pin
      // consistency check can refuse the proof.
      expect(
        await crypto.subtle.verify(
          role === 'browser' ? { name: 'ECDSA', hash: 'SHA-256' } : 'Ed25519',
          signer.publicKey[role],
          new Uint8Array(decodeBase64url(proof.signature, 64)),
          rtcSessionProofPayload(inconsistent, role),
        ),
        `${name}: control`,
      ).toBe(true)
      expect(
        await verifyRtcSessionProof(inconsistent, role, proof.signature),
        name,
      ).toBe(false)
      expect(
        await verifyExpectedRtcProof(inconsistent, role, proof.wire),
        name,
      ).toBe(false)
    }

    // A fully self-consistent substitute identity verifies on its own terms,
    // but not against the binding the caller actually trusts.
    for (const role of roles) {
      const substitute = RtcSessionBinding.parse({
        ...binding,
        ...other.identity,
      })
      const proof = await signedProof(substitute, role, other)
      expect(
        await verifyRtcSessionProof(substitute, role, proof.signature),
      ).toBe(true)
      expect(await verifyExpectedRtcProof(binding, role, proof.wire)).toBe(
        false,
      )
    }
  })

  it('checks DTLS pins and peer direction independently of the SDP hashes', async () => {
    const binding = await v1Binding(await peerKeys())
    const descriptions = {
      browser: { local: answer, remote: offer },
      connector: { local: offer, remote: answer },
    }
    const wrongPins = {
      'foreign browser pin': { browser_dtls: pin('EF') },
      'foreign connector pin': { connector_dtls: pin('EF') },
      'swapped pins': {
        browser_dtls: binding.connector_dtls,
        connector_dtls: binding.browser_dtls,
      },
    }
    const refusal = /Local descriptions do not match/

    for (const role of roles) {
      const { local, remote } = descriptions[role]
      await expect(
        rtcBindingFromDescriptions(binding, role, local, remote),
      ).resolves.toEqual(binding)
      // Both SDP hashes still match here; only the pin comparison differs.
      for (const [name, patch] of Object.entries(wrongPins))
        await expect(
          rtcBindingFromDescriptions(
            { ...binding, ...patch },
            role,
            local,
            remote,
          ),
          `${role}: ${name}`,
        ).rejects.toThrow(refusal)
      await expect(
        rtcBindingFromDescriptions(binding, role, remote, local),
        `${role}: reversed descriptions`,
      ).rejects.toThrow(refusal)
    }
  })
})
