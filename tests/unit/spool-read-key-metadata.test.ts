// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { createSpoolReadKeyMetadata } from '../../apps/farm/server/utils/spool-read-key-metadata.ts'
import { loadSpoolReadPurposeKey } from '../../apps/farm/server/utils/spool-read-purpose-key-loader.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import { EXPANDED_INVENTORY_PURPOSE } from '../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import {
  EXPANDED_INVENTORY_KEY_METADATA_SCHEMA,
  decodeExpandedInventoryKeyMetadata,
} from '../../packages/farm-protocol/src/expanded-inventory-key-metadata.ts'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true })),
  )
  vi.restoreAllMocks()
})
async function fixture() {
  const pair = await crypto.subtle.generateKey('Ed25519', true, [
    'sign',
    'verify',
  ])
  const spki = new Uint8Array(
    await crypto.subtle.exportKey('spki', pair.publicKey),
  )
  const directory = await mkdtemp(join(tmpdir(), 'metadata-key-'))
  directories.push(directory)
  const path = join(directory, 'test-key.json')
  await writeFile(
    path,
    JSON.stringify({
      version: 1,
      purpose: EXPANDED_INVENTORY_PURPOSE,
      issuer: 'test-issuer',
      kid: 'test-key',
      privateKeyPkcs8: base64url(
        new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey)),
      ),
    }),
    { mode: 0o600 },
  )
  const keyConfig = {
    enabled: true,
    purpose: EXPANDED_INVENTORY_PURPOSE,
    path,
    issuer: 'test-issuer',
    keyId: 'test-key',
    publicKeySpki: base64url(spki),
    publicFingerprint:
      'SHA256:' +
      base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', spki))),
  }
  const metadata = {
    schema: EXPANDED_INVENTORY_KEY_METADATA_SCHEMA,
    v: 1,
    purpose: EXPANDED_INVENTORY_PURPOSE,
    issuer: 'test-issuer',
    key_id: 'test-key',
    public_key_spki: base64url(spki),
    not_before: 100,
    not_after: 200,
  }
  return { config: { enabled: true as const, keyConfig, metadata }, path }
}

it('disabled performs no loader, clock or crypto I/O', async () => {
  const loadKey = vi.fn(loadSpoolReadPurposeKey)
  const now = vi.fn(() => 150)
  const importKey = vi.spyOn(crypto.subtle, 'importKey')
  const factory = await createSpoolReadKeyMetadata(
    { enabled: false },
    { loadKey, now },
  )
  expect(await factory.read()).toEqual({ status: 'unavailable' })
  expect(loadKey).not.toHaveBeenCalled()
  expect(now).not.toHaveBeenCalled()
  expect(importKey).not.toHaveBeenCalled()
})

it('uses the actual loader and strict DTO, retaining an immutable public snapshot', async () => {
  const { config, path } = await fixture()
  const expected = { ...config.metadata }
  const factory = await createSpoolReadKeyMetadata(config, { now: () => 150 })
  config.metadata.key_id = 'mutated'
  config.keyConfig.issuer = 'mutated'
  const result = await factory.read()
  expect(Object.isFrozen(factory)).toBe(true)
  expect(Object.isFrozen(result)).toBe(true)
  expect(result.status).toBe('available')
  if (result.status !== 'available') throw Error('Expected public metadata')
  expect(decodeExpandedInventoryKeyMetadata(result.wire)).toEqual(expected)
  expect(result.wire).not.toContain(path)
  expect(result.wire).not.toMatch(/private|Pkcs8|capability|secret/)
})

it.each(['purpose', 'pair', 'expired', 'extra'] as const)(
  'rejects invalid %s without leakage',
  async (kind) => {
    const { config } = await fixture()
    let metadata: unknown = config.metadata
    if (kind === 'purpose')
      metadata = { ...config.metadata, purpose: 'commands' }
    if (kind === 'pair')
      metadata = {
        ...config.metadata,
        public_key_spki: (await fixture()).config.metadata.public_key_spki,
      }
    if (kind === 'expired') metadata = { ...config.metadata, not_after: 150 }
    if (kind === 'extra')
      metadata = { ...config.metadata, privateKey: 'secret' }
    const factory = await createSpoolReadKeyMetadata(
      { ...config, metadata },
      { now: () => 150 },
    )
    expect(await factory.read()).toEqual({ status: 'unavailable' })
  },
)

it.each([
  'expiry',
  'backward',
  'identity',
  'failure',
  'purpose',
  'pin-pair',
] as const)('permanently closes on %s', async (kind) => {
  const { config, path } = await fixture()
  let time = 150
  const loaded = await loadSpoolReadPurposeKey(config.keyConfig)
  if (loaded.status !== 'loaded') throw Error('Expected test key')
  const loadKey = vi.fn(async () => loaded)
  const factory = await createSpoolReadKeyMetadata(config, {
    loadKey,
    now: () => time,
  })
  if (kind === 'expiry') time = 200
  if (kind === 'backward') time = 149
  if (kind === 'identity')
    loadKey.mockResolvedValue({
      ...loaded,
      pin: { ...loaded.pin, key_id: 'changed' },
    })
  if (kind === 'purpose')
    loadKey.mockResolvedValue({
      ...loaded,
      pin: {
        ...loaded.pin,
        purpose: 'commands' as typeof EXPANDED_INVENTORY_PURPOSE,
      },
    })
  if (kind === 'pin-pair') {
    const other = await crypto.subtle.generateKey('Ed25519', false, [
      'sign',
      'verify',
    ])
    loadKey.mockResolvedValue({
      ...loaded,
      pin: { ...loaded.pin, publicKey: other.publicKey },
    })
  }
  if (kind === 'failure') loadKey.mockRejectedValue(Error(`secret at ${path}`))
  expect(await factory.read()).toEqual({ status: 'unavailable' })
  time = 150
  loadKey.mockResolvedValue(loaded)
  expect(await factory.read()).toEqual({ status: 'unavailable' })
})

it('checks validity again after loader I/O without extending the deadline', async () => {
  const { config } = await fixture()
  let time = 150
  const loadKey = vi.fn(async (input: unknown) => {
    const key = await loadSpoolReadPurposeKey(input)
    time = 200
    return key
  })
  const factory = await createSpoolReadKeyMetadata(config, {
    loadKey,
    now: () => time,
  })
  expect(await factory.read()).toEqual({ status: 'unavailable' })
  expect(loadKey).toHaveBeenCalledTimes(1)
})

it.each([NaN, Infinity, 150.5, 99])(
  'rejects a non-current clock %s before loading',
  async (time) => {
    const { config } = await fixture()
    const loadKey = vi.fn(loadSpoolReadPurposeKey)
    const factory = await createSpoolReadKeyMetadata(config, {
      loadKey,
      now: () => time,
    })
    expect(await factory.read()).toEqual({ status: 'unavailable' })
    expect(loadKey).not.toHaveBeenCalled()
  },
)
