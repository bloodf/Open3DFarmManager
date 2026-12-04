import { describe, expect, test } from 'vitest'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import { encodePauseChannelFrame } from '../../packages/farm-protocol/src/pause-channel.ts'
import {
  decodePauseSignallingClientFrame,
  decodePauseSignallingServerFrame,
  encodePauseSignallingClientFrame,
  encodePauseSignallingServerFrame,
  pauseTransportProofPayload,
  signPauseTransportProof,
  verifyPauseTransportProof,
} from '../../packages/farm-protocol/src/pause-signalling.ts'

const uuid = () => crypto.randomUUID()
const digest = () => base64url(crypto.getRandomValues(new Uint8Array(32)))
const signature = 'A'.repeat(86)

const p256 = () =>
  crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
    'verify',
  ])

async function device() {
  const keys = await p256()
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    keys.publicKey,
  )
  const browser = await validateBrowserDevicePublicKey({ kty, crv, x, y })
  return { keys, ...browser }
}

function admission(thumbprint: string) {
  return {
    v: 1,
    purpose: 'pause-signalling-admission',
    transport_id: uuid(),
    farm_id: uuid(),
    agent_id: uuid(),
    assignment_id: uuid(),
    key_id: uuid(),
    account_id: 'account-1',
    thumbprint,
    origin: 'https://farm.example.test',
    audience: 'pause-test',
    nonce: digest(),
    issued_at: 1000,
    expires_at: 9000,
  }
}

async function frames() {
  const browser = await device()
  const connector = (await crypto.subtle.generateKey(
    { name: 'Ed25519' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const spki = base64url(
    new Uint8Array(await crypto.subtle.exportKey('spki', connector.publicKey)),
  )
  const challenge = admission(browser.thumbprint)
  const { transport_id, farm_id, agent_id, assignment_id, key_id } = challenge
  const scope = { transport_id, farm_id, agent_id, assignment_id }
  const lease = { issued_at: 1000, expires_at: 31000, commands_enabled: false }
  const credential = {
    v: 1,
    purpose: 'signalling',
    agent_id,
    farm_id,
    jti: uuid(),
    connection_id: transport_id,
    public_key_spki: spki,
    fingerprint: 'SHA256:' + digest(),
    thumbprint: digest(),
    token_hash: digest(),
    origin: challenge.origin,
    audience: 'credential-test',
    generation: 1,
    nonce: digest(),
    issued_at: 1000,
    expires_at: 9000,
  }
  const binding = {
    v: 1,
    purpose: 'pause-rtc',
    ...scope,
    account_id: challenge.account_id,
    key_id,
    browser_public_key: browser.publicKey,
    browser_thumbprint: browser.thumbprint,
    connector_public_key_spki: spki,
    connector_fingerprint: 'SHA256:' + digest(),
    credential_jti: credential.jti,
    origin: challenge.origin,
    audience: challenge.audience,
    browser_nonce: digest(),
    connector_nonce: digest(),
    issued_at: 1000,
    expires_at: 31000,
    offer_sha256: digest(),
    answer_sha256: digest(),
    browser_dtls: Array(32).fill('AB').join(':'),
    connector_dtls: Array(32).fill('CD').join(':'),
  }
  const client = [
    { v: 1, t: 'pause.begin', farm_id, agent_id, key_id, assignment_id },
    { v: 1, t: 'pause.browser-proof', signature },
    {
      v: 1,
      t: 'pause.connector-begin',
      farm_id,
      agent_id,
      jti: credential.jti,
      token: 'synthetic-lookup',
    },
    { v: 1, t: 'pause.connector-inbox-proof', signature },
    {
      v: 1,
      t: 'pause.connector-attach',
      ...scope,
      token: 'synthetic-lookup',
    },
    { v: 1, t: 'pause.connector-context-proof', signature },
    { v: 1, t: 'pause.connector-retry' },
  ]
  const leased = [
    { v: 1, t: 'pause.connector-inbox-ready', inbox_id: uuid(), ...lease },
    { v: 1, t: 'pause.context-request', ...scope, ...lease },
    { v: 1, t: 'pause.ready', ...scope, ...lease },
  ]
  const server = [
    { v: 1, t: 'pause.challenge', challenge },
    { v: 1, t: 'pause.connector-inbox-challenge', challenge: credential },
    ...leased,
    {
      v: 1,
      t: 'pause.context-challenge',
      ...scope,
      challenge: credential,
    },
    { v: 1, t: 'pause.binding', binding },
    { v: 1, t: 'pause.retry', phase: 'inbox', retry_after_ms: 1000 },
  ]
  return { client, server, leased, challenge, binding }
}

const clientCodec = {
  encode: encodePauseSignallingClientFrame,
  decode: decodePauseSignallingClientFrame,
}
const serverCodec = {
  encode: encodePauseSignallingServerFrame,
  decode: decodePauseSignallingServerFrame,
}

function accepts(
  codec: typeof clientCodec | typeof serverCodec,
  frame: object,
) {
  expect(codec.decode(codec.encode(frame))).toEqual(frame)
}
/** Both the sender and a receiver of hand-built canonical bytes must refuse. */
function refuses(
  codec: typeof clientCodec | typeof serverCodec,
  frame: object,
) {
  const label = canonicalize(frame)
  expect(() => codec.encode(frame), label).toThrow()
  expect(() => codec.decode(label), label).toThrow()
}

describe('pause signalling direction and authority boundaries', () => {
  test('neither direction accepts the control frames of the other', async () => {
    const { client, server } = await frames()
    for (const frame of client) {
      accepts(clientCodec, frame)
      refuses(serverCodec, frame)
    }
    for (const frame of server) {
      accepts(serverCodec, frame)
      refuses(clientCodec, frame)
    }
  })

  test('no control frame has room for a printer, authority epoch or command', async () => {
    const { client, server, challenge, binding } = await frames()
    const extras = [
      { printer_key: 'other-printer' },
      { authority_epoch: 2 },
      { cmd_id: uuid() },
    ]
    for (const extra of extras) {
      for (const frame of client) refuses(clientCodec, { ...frame, ...extra })
      for (const frame of server) refuses(serverCodec, { ...frame, ...extra })
      refuses(serverCodec, {
        v: 1,
        t: 'pause.challenge',
        challenge: { ...challenge, ...extra },
      })
      refuses(serverCodec, {
        v: 1,
        t: 'pause.binding',
        binding: { ...binding, ...extra },
      })
    }
  })

  test('commands and uncertain results cannot fall back to signalling', async () => {
    const transport_id = uuid()
    const result = {
      v: 1,
      t: 'control.result',
      transport_id,
      seq: 0,
      command_id: uuid(),
      outcome: 'outcome-unknown',
    }
    // Valid on the data channel, so refusal below is about the path.
    expect(() => encodePauseChannelFrame(result)).not.toThrow()
    for (const frame of [
      result,
      { v: 1, t: 'control.command', transport_id, seq: 0, wire: '{}' },
    ]) {
      refuses(clientCodec, frame)
      refuses(serverCodec, frame)
    }
  })

  test('retry stays a bounded admission hint that cannot replay anything', async () => {
    for (const phase of ['inbox', 'context'])
      for (const retry_after_ms of [1, 60000])
        accepts(serverCodec, {
          v: 1,
          t: 'pause.retry',
          phase,
          retry_after_ms,
        })
    const hint = {
      v: 1,
      t: 'pause.retry',
      phase: 'inbox',
      retry_after_ms: 1000,
    }
    for (const patch of [
      { phase: 'command' },
      { phase: 'ready' },
      { retry_after_ms: 0 },
      { retry_after_ms: 1.5 },
      { retry_after_ms: 60001 },
    ])
      refuses(serverCodec, { ...hint, ...patch })
    const retry = { v: 1, t: 'pause.connector-retry' }
    for (const extra of [
      { transport_id: uuid() },
      { signature },
      { token: 'synthetic-lookup' },
      { phase: 'context' },
      { command_id: uuid() },
    ])
      refuses(clientCodec, { ...retry, ...extra })
  })

  test('every leased server frame is short lived and never enables commands', async () => {
    const { leased } = await frames()
    for (const frame of leased) {
      accepts(serverCodec, frame)
      for (const patch of [
        { expires_at: 1000 },
        { expires_at: 999 },
        { expires_at: 31001 },
        { commands_enabled: true },
      ])
        refuses(serverCodec, { ...frame, ...patch })
      const { commands_enabled: _, ...unstated } = frame as Record<
        string,
        unknown
      >
      refuses(serverCodec, unstated)
    }
  })

  test('a binding frame carries only a short lived pause binding', async () => {
    const { binding } = await frames()
    for (const patch of [
      { purpose: 'read-only-rtc' },
      { expires_at: 31001 },
      { expires_at: 1000 },
    ])
      refuses(serverCodec, {
        v: 1,
        t: 'pause.binding',
        binding: { ...binding, ...patch },
      })
  })

  test('server decoding refuses ambiguous or non-string input', async () => {
    const { server } = await frames()
    const ready = server.find((frame) => frame.t === 'pause.ready')!
    const wire = encodePauseSignallingServerFrame(ready)
    for (const input of [
      ready,
      new TextEncoder().encode(wire),
      wire + '\n',
      wire.replace('{', '{"__proto__":{"commands_enabled":true},'),
      wire.replace('{', '{"commands_enabled":true,'),
    ])
      expect(() => decodePauseSignallingServerFrame(input)).toThrow()
  })
})

describe('pause transport proof key boundaries', () => {
  test('verification refuses a different device and malformed material', async () => {
    const owner = await device()
    const other = await device()
    const challenge = admission(owner.thumbprint)
    const signed = await signPauseTransportProof(
      challenge,
      owner.keys.privateKey,
    )
    const foreign = await signPauseTransportProof(
      challenge,
      other.keys.privateKey,
    )
    await expect(
      verifyPauseTransportProof(challenge, owner.publicKey, signed),
    ).resolves.toBe(true)
    const tampered = (signed[0] === 'A' ? 'B' : 'A') + signed.slice(1)
    for (const [publicKey, candidate] of [
      [other.publicKey, signed],
      [other.publicKey, foreign],
      [owner.publicKey, foreign],
      [owner.publicKey, tampered],
      [owner.publicKey, signed.slice(0, -1)],
      [owner.publicKey, signed + '='],
      [owner.publicKey, undefined],
      [{ ...owner.publicKey, d: owner.publicKey.x }, signed],
      [null, signed],
    ])
      await expect(
        verifyPauseTransportProof(challenge, publicKey, candidate),
      ).resolves.toBe(false)
  })

  test('a genuine signature cannot stretch the admission window', async () => {
    const owner = await device()
    const challenge = admission(owner.thumbprint)
    const rawSign = async (value: object) =>
      base64url(
        new Uint8Array(
          await crypto.subtle.sign(
            { name: 'ECDSA', hash: 'SHA-256' },
            owner.keys.privateKey,
            new TextEncoder().encode(
              'Open3DFarmManager/pause-transport-proof/v1\0' +
                canonicalize(value),
            ),
          ),
        ),
      )
    // Control case: the hand-built payload is the one the verifier checks.
    await expect(
      verifyPauseTransportProof(
        challenge,
        owner.publicKey,
        await rawSign(challenge),
      ),
    ).resolves.toBe(true)
    const stretched = { ...challenge, expires_at: 9001 }
    await expect(
      verifyPauseTransportProof(
        stretched,
        owner.publicKey,
        await rawSign(stretched),
      ),
    ).resolves.toBe(false)
    expect(() => pauseTransportProofPayload(stretched)).toThrow()
    await expect(
      signPauseTransportProof(stretched, owner.keys.privateKey),
    ).rejects.toThrow()
  })

  test('signing requires a private ECDSA P-256 key', async () => {
    const owner = await device()
    const challenge = admission(owner.thumbprint)
    const p384 = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-384' },
      false,
      ['sign', 'verify'],
    )
    const ecdh = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits'],
    )
    const ed25519 = (await crypto.subtle.generateKey(
      { name: 'Ed25519' },
      false,
      ['sign', 'verify'],
    )) as CryptoKeyPair
    for (const key of [
      owner.keys.publicKey,
      p384.privateKey,
      ecdh.privateKey,
      ed25519.privateKey,
    ])
      await expect(signPauseTransportProof(challenge, key)).rejects.toThrow(
        'Nonextractable P-256 private key required',
      )
  })
})
