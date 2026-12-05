// SPDX-License-Identifier: AGPL-3.0-or-later
import { createApp, toWebHandler } from 'h3'
import { afterEach, expect, it, vi } from 'vitest'
import { createSpoolReadKeyMetadataHandler } from '../../apps/farm/server/utils/spool-read-key-metadata-handler.ts'
import { EXPANDED_INVENTORY_PURPOSE } from '../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import {
  EXPANDED_INVENTORY_KEY_METADATA_SCHEMA,
  decodeExpandedInventoryKeyMetadata,
} from '../../packages/farm-protocol/src/expanded-inventory-key-metadata.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'

// RFC 8032 test vector, used only in memory.
const spki = Buffer.from(
  '302a300506032b6570032100d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
  'hex',
)
const pkcs8 = Buffer.from(
  '302e020100300506032b6570042204209d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
  'hex',
)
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
const config = { enabled: true, keyConfig: { test: true }, metadata }
async function loader() {
  const signingKey = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8,
    'Ed25519',
    false,
    ['sign'],
  )
  const publicKey = await crypto.subtle.importKey(
    'spki',
    spki,
    'Ed25519',
    false,
    ['verify'],
  )
  return {
    status: 'loaded' as const,
    signingKey,
    pin: {
      purpose: EXPANDED_INVENTORY_PURPOSE,
      issuer: 'test-issuer',
      key_id: 'test-key',
      publicKey,
    },
    publicFingerprint: 'test',
  }
}
afterEach(() => vi.restoreAllMocks())
async function request(raw: unknown, loadKey = vi.fn(loader)) {
  const app = createApp()
  app.use(
    '/api/rtc/inventory-key-metadata',
    createSpoolReadKeyMetadataHandler(() => raw, { loadKey, now: () => 150 }),
  )
  const response = await toWebHandler(app)(
    new Request(
      'http://localhost/api/rtc/inventory-key-metadata?issuer=attacker&path=secret&role=owner',
    ),
  )
  const text = await response.text()
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('content-type')).toContain('application/json')
  expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(2048)
  expect(text).not.toMatch(/secret|private|attacker|owner|pkcs8/i)
  return { response, text, loadKey }
}
it('does no loader or crypto work when disabled or missing', async () => {
  const importKey = vi.spyOn(crypto.subtle, 'importKey')
  const loadKey = vi.fn(loader)
  for (const raw of [undefined, { enabled: false }, { enabled: 'true' }]) {
    const { response, text } = await request(raw, loadKey)
    expect(response.status).toBe(503)
    expect(JSON.parse(text)).toEqual({ error: 'unavailable' })
  }
  expect(loadKey).not.toHaveBeenCalled()
  expect(importKey).not.toHaveBeenCalled()
})
it('returns the strict current public metadata from the actual factory', async () => {
  const { response, text, loadKey } = await request(config)
  expect(response.status).toBe(200)
  expect(decodeExpandedInventoryKeyMetadata(text)).toEqual(metadata)
  expect(loadKey).toHaveBeenCalled()
})
it.each([
  { ...metadata, purpose: 'commands' },
  { ...metadata, not_after: 150 },
  { ...metadata, extra: 'x' },
  { ...metadata, issuer: 'x'.repeat(3000) },
])(
  'rejects malformed, wrong-purpose, expired or oversized metadata',
  async (bad) => {
    const { response, text } = await request({ ...config, metadata: bad })
    expect(response.status).toBe(503)
    expect(JSON.parse(text)).toEqual({ error: 'unavailable' })
  },
)
it('hides loader failures', async () => {
  const loadKey = vi.fn(async () => {
    throw new Error('secret private path')
  })
  const { response, text } = await request(config, loadKey)
  expect(response.status).toBe(503)
  expect(JSON.parse(text)).toEqual({ error: 'unavailable' })
})

function mounted(
  config: () => unknown,
  loadKey = vi.fn(loader),
  now = () => 150,
) {
  const app = createApp()
  app.use(
    '/api/rtc/inventory-key-metadata',
    createSpoolReadKeyMetadataHandler(config, { loadKey, now }),
  )
  return () =>
    toWebHandler(app)(
      new Request('http://localhost/api/rtc/inventory-key-metadata'),
    )
}

it('keeps a same-configuration failure latched after the loader recovers', async () => {
  const loadKey = vi.fn(loader).mockRejectedValueOnce(new Error('unavailable'))
  const read = mounted(() => structuredClone(config), loadKey)
  expect((await read()).status).toBe(503)
  expect((await read()).status).toBe(503)
  expect(loadKey).toHaveBeenCalledTimes(1)
})

it('rejects backward wall clock movement across endpoint reads permanently', async () => {
  let time = 150
  const read = mounted(
    () => config,
    vi.fn(loader),
    () => time,
  )
  expect((await read()).status).toBe(200)
  time = 149
  expect((await read()).status).toBe(503)
  time = 151
  expect((await read()).status).toBe(503)
})

it('shares concurrent creation and imports each key only once per generation', async () => {
  const importKey = vi.spyOn(crypto.subtle, 'importKey')
  const loadKey = vi.fn(loader)
  const read = mounted(() => structuredClone(config), loadKey)
  const responses = await Promise.all([read(), read(), read()])
  expect(responses.map((response) => response.status)).toEqual([200, 200, 200])
  expect(loadKey).toHaveBeenCalledTimes(1)
  // One metadata public key, plus the loader's signing and pinned public keys.
  expect(importKey).toHaveBeenCalledTimes(3)
  expect((await read()).status).toBe(200)
  expect(importKey).toHaveBeenCalledTimes(3)
})

it('replaces a trusted generation without serving prior metadata on failed rotation', async () => {
  let trusted = structuredClone(config)
  const loadKey = vi.fn(loader)
  const read = mounted(() => trusted, loadKey)
  expect(
    decodeExpandedInventoryKeyMetadata(await (await read()).text()),
  ).toEqual(metadata)
  trusted = { ...config, metadata: { ...metadata, key_id: 'rotated-key' } }
  expect((await read()).status).toBe(503)
  expect((await read()).status).toBe(503)
  expect(loadKey).toHaveBeenCalledTimes(2)
})

it('refuses an in-flight old generation after trusted rotation', async () => {
  let release = () => {}
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  let started = () => {}
  const entered = new Promise<void>((resolve) => {
    started = resolve
  })
  const loadKey = vi.fn(loader).mockImplementationOnce(async () => {
    started()
    await blocked
    return loader()
  })
  let trusted = structuredClone(config)
  const read = mounted(() => trusted, loadKey)
  const old = read()
  await entered
  trusted = { ...config, metadata: { ...metadata, not_after: 190 } }
  const rotated = await read()
  expect(rotated.status).toBe(200)
  expect(decodeExpandedInventoryKeyMetadata(await rotated.text())).toEqual(
    trusted.metadata,
  )
  release()
  expect((await old).status).toBe(503)
  expect(loadKey).toHaveBeenCalledTimes(2)
})
