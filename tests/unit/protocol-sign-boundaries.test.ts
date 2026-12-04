// Browser signer boundaries for the v1 printer command (#576, #668).
// Synthetic in-process keys only: no device, server, storage or network.
import { afterEach, expect, test, vi } from 'vitest'
import {
  createBrowserKey,
  signCommand,
  type CommandInput,
} from '../../packages/farm-protocol/src/sign.ts'
import type { SignedCommand } from '../../packages/farm-protocol/src/command.ts'
import { decodeBase64url } from '../../packages/farm-protocol/src/encoding.ts'

const NOW = 1_700_000_000_000
const algorithm = { name: 'ECDSA', hash: 'SHA-256' }
// Deliberately not in canonical key order.
const input: CommandInput = {
  session_id: '66666666-6666-4666-8666-666666666666',
  farm_id: '11111111-1111-4111-8111-111111111111',
  agent_id: '22222222-2222-4222-8222-222222222222',
  printer_id: '33333333-3333-4333-8333-333333333333',
  user_id: '44444444-4444-4444-8444-444444444444',
  key_id: '55555555-5555-4555-8555-555555555555',
  action: 'pause',
}

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * The bytes a verifier must reconstruct, spelled out by hand so the expectation
 * does not come from the serializer that the signer itself uses.
 */
const canonicalBytes = (c: SignedCommand) =>
  `{"action":"${c.action}","agent_id":"${c.agent_id}","args":{},` +
  `"cmd_id":"${c.cmd_id}","expires_at":${c.expires_at},` +
  `"farm_id":"${c.farm_id}","issued_at":${c.issued_at},` +
  `"key_id":"${c.key_id}","nonce":"${c.nonce}",` +
  `"printer_id":"${c.printer_id}","session_id":"${c.session_id}",` +
  `"user_id":"${c.user_id}","v":${c.v}}`

const verify = (key: CryptoKey, sig: string, bytes: string) =>
  crypto.subtle.verify(
    algorithm,
    key,
    new Uint8Array(decodeBase64url(sig, 64)),
    new TextEncoder().encode(bytes),
  )

test('browser key keeps the private half nonextractable and sign-only', async () => {
  const { privateKey, publicKey } = await createBrowserKey()
  const shape = { name: 'ECDSA', namedCurve: 'P-256' }
  expect(privateKey).toMatchObject({
    type: 'private',
    extractable: false,
    algorithm: shape,
    usages: ['sign'],
  })
  expect(publicKey).toMatchObject({
    type: 'public',
    algorithm: shape,
    usages: ['verify'],
  })
  await expect(crypto.subtle.exportKey('jwk', privateKey)).rejects.toThrow()
  expect(await crypto.subtle.exportKey('jwk', publicKey)).not.toHaveProperty(
    'd',
  )
})

test('signature verifies only over the exact canonical bytes and the paired key', async () => {
  const pair = await createBrowserKey()
  const command = await signCommand(input, pair.privateKey, NOW)
  const bytes = canonicalBytes(command)

  expect(await verify(pair.publicKey, command.sig, bytes)).toBe(true)
  const foreign = await createBrowserKey()
  expect(await verify(foreign.publicKey, command.sig, bytes)).toBe(false)

  const { sig, ...unsigned } = command
  for (const [label, other] of [
    ['trailing newline', bytes + '\n'],
    ['insertion order', JSON.stringify(unsigned)],
    ['frame including sig', JSON.stringify({ ...unsigned, sig })],
  ] as const)
    expect(await verify(pair.publicKey, sig, other), label).toBe(false)
})

test('changing any signed field breaks the signature', async () => {
  const pair = await createBrowserKey()
  const command = await signCommand(input, pair.privateKey, NOW)
  const other = '77777777-7777-4777-8777-777777777777'
  const changes = {
    v: 2,
    cmd_id: other,
    farm_id: other,
    agent_id: other,
    printer_id: other,
    user_id: other,
    key_id: other,
    session_id: other,
    action: 'emergency_stop',
    issued_at: NOW + 1,
    expires_at: NOW + 59_999,
    nonce:
      command.nonce === 'AAAAAAAAAAAAAAAAAAAAAA'
        ? 'AAAAAAAAAAAAAAAAAAAAAQ'
        : 'AAAAAAAAAAAAAAAAAAAAAA',
  }
  for (const [field, value] of Object.entries(changes)) {
    const bytes = canonicalBytes({
      ...command,
      [field]: value,
    } as SignedCommand)
    expect(bytes, field).not.toBe(canonicalBytes(command))
    expect(await verify(pair.publicKey, command.sig, bytes), field).toBe(false)
  }
  // `args` is the one signed member without a scalar substitute above.
  const injected = canonicalBytes(command).replace(
    '"args":{}',
    '"args":{"force":true}',
  )
  expect(injected).not.toBe(canonicalBytes(command))
  expect(await verify(pair.publicKey, command.sig, injected)).toBe(false)
})

const ecKey = async (
  name: 'ECDSA' | 'ECDH',
  namedCurve: 'P-256' | 'P-384',
  extractable: boolean,
) =>
  (await crypto.subtle.generateKey(
    { name, namedCurve },
    extractable,
    name === 'ECDSA' ? ['sign', 'verify'] : ['deriveBits'],
  )) as CryptoKeyPair

test.each([
  ['a public key', async () => (await createBrowserKey()).publicKey],
  [
    'a nonextractable public key',
    async () =>
      crypto.subtle.importKey(
        'jwk',
        await crypto.subtle.exportKey(
          'jwk',
          (await createBrowserKey()).publicKey,
        ),
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify'],
      ),
  ],
  [
    'an extractable private key',
    async () => (await ecKey('ECDSA', 'P-256', true)).privateKey,
  ],
  [
    'a P-384 key',
    async () => (await ecKey('ECDSA', 'P-384', false)).privateKey,
  ],
  ['an ECDH key', async () => (await ecKey('ECDH', 'P-256', false)).privateKey],
])('refuses %s before signing anything', async (_label, makeKey) => {
  const key = await makeKey()
  const sign = vi.spyOn(crypto.subtle, 'sign')
  await expect(signCommand(input, key, NOW)).rejects.toThrow(
    'Expected a nonextractable P-256 private key',
  )
  expect(sign).not.toHaveBeenCalled()
})

test.each<[string, Record<string, unknown>, number]>([
  ['a caller-supplied signature', { sig: 'A'.repeat(86) }, NOW],
  ['an undeclared member', { scope: 'admin' }, NOW],
  ['an unknown action', { action: 'home' }, NOW],
  [
    'an uppercase identifier',
    { printer_id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' },
    NOW,
  ],
  ['a missing identifier', { session_id: undefined }, NOW],
  ['a negative clock', {}, -1],
  ['a fractional clock', {}, NOW + 0.5],
  ['a NaN clock', {}, Number.NaN],
  ['an unrepresentable expiry', {}, Number.MAX_SAFE_INTEGER],
])('signs nothing for %s', async (_label, patch, now) => {
  const { privateKey } = await createBrowserKey()
  const sign = vi.spyOn(crypto.subtle, 'sign')
  await expect(
    signCommand({ ...input, ...patch } as CommandInput, privateKey, now),
  ).rejects.toThrow()
  expect(sign).not.toHaveBeenCalled()
})

test('the signer owns version, identity, arguments and lifetime', async () => {
  const pair = await createBrowserKey()
  const supplied = {
    ...input,
    v: 2,
    cmd_id: '88888888-8888-4888-8888-888888888888',
    args: { temperature: 250 },
    issued_at: 1,
    expires_at: NOW + 3_600_000,
    nonce: 'AAAAAAAAAAAAAAAAAAAAAQ',
  }
  const first = await signCommand(supplied, pair.privateKey, NOW)
  const second = await signCommand(supplied, pair.privateKey, NOW)

  expect(first).toMatchObject({
    ...input,
    v: 1,
    args: {},
    issued_at: NOW,
    expires_at: NOW + 60_000,
  })
  expect(
    new Set([supplied.cmd_id, first.cmd_id, second.cmd_id]),
  ).toHaveProperty('size', 3)
  expect(new Set([supplied.nonce, first.nonce, second.nonce])).toHaveProperty(
    'size',
    3,
  )
  expect(await verify(pair.publicKey, first.sig, canonicalBytes(first))).toBe(
    true,
  )
  // A signature never carries over to a sibling command for the same intent.
  expect(await verify(pair.publicKey, first.sig, canonicalBytes(second))).toBe(
    false,
  )
})
