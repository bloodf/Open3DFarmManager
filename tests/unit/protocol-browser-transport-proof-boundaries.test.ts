import { afterEach, expect, test, vi } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  BrowserTransportProofChallenge,
  browserTransportProofPayload,
  signBrowserTransportProof,
  verifyBrowserTransportProof,
} from '../../packages/farm-protocol/src/browser-transport-proof.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import {
  base64url,
  decodeBase64url,
} from '../../packages/farm-protocol/src/encoding.ts'
import {
  PauseTransportProofChallenge,
  signPauseTransportProof,
} from '../../packages/farm-protocol/src/pause-signalling.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

const nonce = () => base64url(randomBytes(32))

async function device() {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    pair.publicKey,
  )
  return {
    pair,
    ...(await validateBrowserDevicePublicKey({ kty, crv, x, y })),
  }
}

async function fixture() {
  const browser = await device()
  const challenge = BrowserTransportProofChallenge.parse({
    v: 1,
    purpose: 'signalling-admission',
    transport_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    key_id: randomUUID(),
    account_id: 'account_target',
    thumbprint: browser.thumbprint,
    origin: 'https://farm.example',
    audience: 'farm-test',
    nonce: nonce(),
    issued_at: 1000,
    expires_at: 9000,
  })
  const signature = await signBrowserTransportProof(
    challenge,
    browser.pair.privateKey,
  )
  return { browser, challenge, signature }
}

test('a valid signature from a device other than the one named by the thumbprint is refused', async () => {
  const { browser, challenge } = await fixture()
  const other = await device()
  // The other device signs the exact challenge and presents its own key, so
  // only the thumbprint binding can refuse it.
  const foreign = await signBrowserTransportProof(
    challenge,
    other.pair.privateKey,
  )
  const verify = vi.spyOn(crypto.subtle, 'verify')

  expect(
    await verifyBrowserTransportProof(challenge, other.publicKey, foreign),
  ).toBe(false)
  expect(verify).not.toHaveBeenCalled()
  expect(
    await verifyBrowserTransportProof(challenge, browser.publicKey, foreign),
  ).toBe(false)
})

test('the signature covers every target, session and lifetime field', async () => {
  const { browser, challenge, signature } = await fixture()
  expect(
    await verifyBrowserTransportProof(challenge, browser.publicKey, signature),
  ).toBe(true)

  // Each replacement is itself a well-formed challenge, so a refusal comes
  // from the signature binding rather than from shape validation.
  for (const patch of [
    { farm_id: randomUUID() },
    { agent_id: randomUUID() },
    { key_id: randomUUID() },
    { audience: 'other-audience' },
    { issued_at: 1001 },
    { expires_at: 8999 },
    { issued_at: 9000, expires_at: 17000 },
  ]) {
    const replaced = BrowserTransportProofChallenge.parse({
      ...challenge,
      ...patch,
    })
    expect(
      await verifyBrowserTransportProof(replaced, browser.publicKey, signature),
      Object.keys(patch).join(),
    ).toBe(false)
  }
})

test('an empty, inverted or over-long window is refused even when the device signed it', async () => {
  const { browser, challenge } = await fixture()
  for (const window of [
    { expires_at: challenge.issued_at },
    { expires_at: challenge.issued_at - 1 },
    { expires_at: challenge.issued_at + 8001 },
  ]) {
    const invalid = { ...challenge, ...window }
    await expect(
      signBrowserTransportProof(invalid, browser.pair.privateKey),
    ).rejects.toThrow()
    // Signed outside this module, as a client that skips its checks would.
    const signature = base64url(
      new Uint8Array(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          browser.pair.privateKey,
          new TextEncoder().encode(
            'Open3DFarmManager/browser-transport-proof/v1\0' +
              canonicalize(invalid),
          ),
        ),
      ),
    )
    expect(
      await verifyBrowserTransportProof(invalid, browser.publicKey, signature),
    ).toBe(false)
  }
})

test('no other signing domain or transport authority is accepted as admission', async () => {
  const { browser, challenge } = await fixture()
  const sign = async (text: string) =>
    base64url(
      new Uint8Array(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          browser.pair.privateKey,
          new TextEncoder().encode(text),
        ),
      ),
    )
  for (const domain of [
    '',
    'Open3DFarmManager/browser-device-proof/v1\0',
    'Open3DFarmManager/pause-transport-proof/v1\0',
  ])
    expect(
      await verifyBrowserTransportProof(
        challenge,
        browser.publicKey,
        await sign(domain + canonicalize(challenge)),
      ),
    ).toBe(false)

  const pause = PauseTransportProofChallenge.parse({
    ...challenge,
    purpose: 'pause-signalling-admission',
    assignment_id: randomUUID(),
  })
  const pauseSignature = await signPauseTransportProof(
    pause,
    browser.pair.privateKey,
  )
  expect(
    await verifyBrowserTransportProof(pause, browser.publicKey, pauseSignature),
  ).toBe(false)
  expect(
    await verifyBrowserTransportProof(
      challenge,
      browser.publicKey,
      pauseSignature,
    ),
  ).toBe(false)

  // Added scope is rejected, not silently stripped and then verified.
  const signature = await signBrowserTransportProof(
    challenge,
    browser.pair.privateKey,
  )
  for (const extra of [
    { assignment_id: pause.assignment_id },
    { commands_enabled: true },
  ])
    expect(
      await verifyBrowserTransportProof(
        { ...challenge, ...extra },
        browser.publicKey,
        signature,
      ),
    ).toBe(false)
})

test('a second text encoding of the same signature bytes is refused', async () => {
  const { browser, challenge, signature } = await fixture()
  // The last character carries four unused bits; setting one decodes to the
  // same 64 bytes under a lenient decoder.
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  const alias =
    signature.slice(0, -1) + alphabet[alphabet.indexOf(signature.at(-1)!) + 1]
  expect(Buffer.from(alias, 'base64url')).toEqual(
    Buffer.from(decodeBase64url(signature, 64)),
  )
  for (const variant of [alias, signature + '=', signature + '\n'])
    expect(
      await verifyBrowserTransportProof(challenge, browser.publicKey, variant),
    ).toBe(false)
})

test('the decision stays bound to the challenge as it was when verification began', async () => {
  const { browser, challenge, signature } = await fixture()
  const live = { ...challenge }
  const accepted = verifyBrowserTransportProof(
    live,
    browser.publicKey,
    signature,
  )
  live.farm_id = randomUUID()
  expect(await accepted).toBe(true)

  const refused = verifyBrowserTransportProof(
    live,
    browser.publicKey,
    signature,
  )
  live.farm_id = challenge.farm_id
  expect(await refused).toBe(false)
})

test('signing refuses a public, extractable or wrong-curve key before using it', async () => {
  const { browser, challenge } = await fixture()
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
  const sign = vi.spyOn(crypto.subtle, 'sign')
  for (const key of [
    browser.pair.publicKey,
    extractable.privateKey,
    otherCurve.privateKey,
  ])
    await expect(signBrowserTransportProof(challenge, key)).rejects.toThrow(
      'Nonextractable P-256 browser key required',
    )
  expect(sign).not.toHaveBeenCalled()
  expect(browserTransportProofPayload(challenge).byteLength).toBeGreaterThan(0)
})

test('a platform verification failure refuses the proof instead of rejecting', async () => {
  const { browser, challenge, signature } = await fixture()
  vi.spyOn(crypto.subtle, 'verify').mockRejectedValue(
    new Error('synthetic platform failure'),
  )
  await expect(
    verifyBrowserTransportProof(challenge, browser.publicKey, signature),
  ).resolves.toBe(false)
})
