// Command v2 refusal boundaries (#576, #668). A genuine signature never makes
// an invalid command acceptable, and no signed field can change afterwards.
import { beforeAll, describe, expect, test } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  SignedCommandV2,
  decodeCommandV2,
  encodeCommandV2,
  signCommandV2,
  verifyCommandV2,
} from '../../packages/farm-protocol/src/command-v2.ts'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'

const DOMAIN = 'Open3DFarmManager/printer-command/v2\0'
const algorithm = { name: 'ECDSA', namedCurve: 'P-256' } as const

let privateKey: CryptoKey
let publicKey: { kty?: string; crv?: string; x?: string; y?: string }

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey(algorithm, false, [
    'sign',
    'verify',
  ])
  privateKey = pair.privateKey
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    pair.publicKey,
  )
  publicKey = { kty, crv, x, y }
})

function command(overrides: Record<string, unknown> = {}) {
  return {
    v: 2,
    purpose: 'printer-control',
    cmd_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    account_id: 'operator',
    key_id: randomUUID(),
    transport_id: randomUUID(),
    capability_id: randomUUID(),
    assignment_id: randomUUID(),
    action: 'set_temperature',
    args: { heater: 'bed', target_c: 60 },
    issued_at: 10_000,
    expires_at: 15_000,
    nonce: randomBytes(16).toString('base64url'),
    ...overrides,
  }
}

/** Signs any object, bypassing the module's own validation before signing. */
async function signUnchecked(input: object, domain = DOMAIN) {
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(domain + canonicalize(input)),
  )
  return { ...input, sig: Buffer.from(sig).toString('base64url') }
}

test.each([1, 5000])(
  'a %i ms lifetime signed outside the module is accepted (control case)',
  async (lifetime) => {
    const signed = await signUnchecked(
      command({ expires_at: 10_000 + lifetime }),
    )
    expect(await verifyCommandV2(signed, publicKey)).toBe(true)
    expect(decodeCommandV2(canonicalize(signed))).toEqual(signed)
  },
)

describe('a correctly signed but invalid command is refused', () => {
  test.each<[string, Record<string, unknown>]>([
    ['lifetime one ms over the limit', { expires_at: 15_001 }],
    ['expiry equal to issue time', { expires_at: 10_000 }],
    ['expiry before issue time', { expires_at: 9_999 }],
    ['negative issue time', { issued_at: -1, expires_at: 1 }],
    ['previous protocol version', { v: 1 }],
    ['unsupported action', { action: 'self_destruct', args: {} }],
    ['control action under pause purpose', { purpose: 'printer-pause' }],
    ['pause under control purpose', { action: 'pause', args: {} }],
    ['arguments of another action', { action: 'set_light' }],
    [
      'arguments on an action that takes none',
      { action: 'emergency_stop', args: { delay_ms: 1 } },
    ],
    [
      'undeclared argument',
      { args: { heater: 'bed', target_c: 60, force: true } },
    ],
    [
      'uppercase target identity',
      { assignment_id: '0F8FAD5B-D9CB-469F-A165-70867728950E' },
    ],
    ['undeclared top-level field', { printer_id: randomUUID() }],
  ])('%s', async (_name, overrides) => {
    const input = command(overrides)
    const signed = await signUnchecked(input)
    await expect(signCommandV2(input, privateKey)).rejects.toThrow()
    expect(() => encodeCommandV2(signed)).toThrow()
    expect(() => decodeCommandV2(canonicalize(signed))).toThrow()
    expect(await verifyCommandV2(signed, publicKey)).toBe(false)
  })
})

describe('a signed command changed into another valid command is refused', () => {
  test.each<[string, Record<string, unknown>]>([
    ['raised target temperature', { args: { heater: 'bed', target_c: 61 } }],
    ['retargeted heater', { args: { heater: 'extruder', target_c: 60 } }],
    ['extended expiry', { issued_at: 10_001, expires_at: 15_001 }],
    ['shortened expiry', { expires_at: 14_999 }],
    ['moved issue time', { issued_at: 10_001 }],
    ['replaced nonce', { nonce: 'A'.repeat(22) }],
  ])('%s', async (_name, patch) => {
    const signed = await signCommandV2(command(), privateKey)
    const tampered = { ...signed, ...patch }
    // Still well formed, so only the signature can refuse it.
    expect(SignedCommandV2.safeParse(tampered).success).toBe(true)
    expect(await verifyCommandV2(signed, publicKey)).toBe(true)
    expect(await verifyCommandV2(tampered, publicKey)).toBe(false)
  })

  test('resume cannot be turned into an emergency stop', async () => {
    const signed = await signCommandV2(
      command({ action: 'resume', args: {} }),
      privateKey,
    )
    const tampered = { ...signed, action: 'emergency_stop' }
    expect(SignedCommandV2.safeParse(tampered).success).toBe(true)
    expect(await verifyCommandV2(tampered, publicKey)).toBe(false)
  })
})

test.each([
  ['no domain prefix', ''],
  ['another protocol domain', 'Open3DFarmManager/printer-command/v1\0'],
])('a signature made with %s is refused', async (_name, domain) => {
  const signed = await signUnchecked(command(), domain)
  expect(SignedCommandV2.safeParse(signed).success).toBe(true)
  expect(await verifyCommandV2(signed, publicKey)).toBe(false)
})

test('an unsigned command is neither decodable nor verifiable', async () => {
  const input = command()
  expect(() => decodeCommandV2(canonicalize(input))).toThrow()
  expect(() => encodeCommandV2(input)).toThrow()
  expect(await verifyCommandV2(input, publicKey)).toBe(false)
})

test('signing requires a nonextractable P-256 private key', async () => {
  const usages: KeyUsage[] = ['sign', 'verify']
  const extractable = await crypto.subtle.generateKey(algorithm, true, usages)
  const otherCurve = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-384' },
    false,
    usages,
  )
  const valid = await crypto.subtle.generateKey(algorithm, false, usages)
  for (const key of [
    extractable.privateKey,
    otherCurve.privateKey,
    valid.publicKey,
  ])
    await expect(signCommandV2(command(), key)).rejects.toThrow(
      'Nonextractable P-256 private key required',
    )
})
