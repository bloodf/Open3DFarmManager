import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createAuthenticatedFarmStatusFeed } from '../../apps/farm/app/utils/webrtc/farm-status-feed.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import type { BrowserInventoryChannel } from '../../apps/farm/app/utils/webrtc/browser-inventory-read.ts'
import type { ReadonlyInventoryAdapter } from '../../packages/connector/src/webrtc/signalling-client-channel.ts'

type Options = Parameters<typeof createAuthenticatedFarmStatusFeed>[0]

async function fixture(
  options: {
    withChannel?: boolean
    inventoryFor?: (agentId: string) => ReadonlyInventoryAdapter | undefined
  } = {},
) {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const jwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey)
  const key = await validateBrowserDevicePublicKey({
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
  })
  const scope = {
      accountId: 'account_test',
      farmId: randomUUID(),
      viewEpoch: 1,
    },
    agentId = randomUUID(),
    keyId = randomUUID(),
    assignmentId = randomUUID()
  const refs = [{ assignmentId, agentId, printerKey: 'printer-a' }]
  const nonce = () => randomBytes(32).toString('base64url')
  const now = Date.now()
  const assignments = await assignmentSetDigest(
    { farmId: scope.farmId, agentId },
    refs,
  )
  const binding = {
    v: 2 as const,
    purpose: 'read-only-rtc' as const,
    assignment_count: assignments.count,
    assignment_digest: assignments.digest,
    transport_id: randomUUID(),
    farm_id: scope.farmId,
    agent_id: agentId,
    account_id: scope.accountId,
    key_id: keyId,
    browser_public_key: key.publicKey,
    browser_thumbprint: key.thumbprint,
    connector_public_key_spki: nonce(),
    connector_fingerprint: 'SHA256:' + nonce().slice(0, 43),
    credential_jti: randomUUID(),
    origin: 'https://farm.example',
    audience: 'farm-test',
    browser_nonce: nonce(),
    connector_nonce: nonce(),
    issued_at: now - 10,
    expires_at: now + 10000,
    commands_enabled: false as const,
    offer_sha256: nonce(),
    answer_sha256: nonce(),
    browser_dtls: Array(32).fill('AA').join(':'),
    connector_dtls: Array(32).fill('BB').join(':'),
  }

  const channel: BrowserInventoryChannel = {
    requestInventory: () => true,
    inventoryGrant: () => null,
    onInventoryChange: () => () => {},
    onInventoryReply: () => () => {},
    requestInventoryRead: () => false,
  }
  let callbacks: Parameters<NonNullable<Options['createClient']>>[0] | undefined
  let closes = 0
  const feed = createAuthenticatedFarmStatusFeed({
    ...(options.inventoryFor ? { inventoryFor: options.inventoryFor } : {}),
    resolveKey: async (request) => ({
      scope: { ...request.scope },
      keyId,
      origin: binding.origin,
      audience: binding.audience,
      localKey: {
        thumbprint: key.thumbprint,
        publicKey: key.publicKey,
        keyPair,
      },
    }),
    createClient: (input) => {
      callbacks = input
      return {
        start: async () => {},
        close: () => {
          closes++
        },
        ...(options.withChannel === false
          ? {}
          : { inventoryChannel: () => channel }),
      }
    },
  })
  const controller = new AbortController()
  const handle = feed.open({
    scope,
    agentId,
    assignmentRefs: refs,
    browserKeyId: keyId,
    signal: controller.signal,
    onHealth: () => {},
    onSnapshot: () => {},
  })
  for (let i = 0; i < 200 && !callbacks; i++)
    await new Promise((resolve) => setTimeout(resolve, 2))
  assert.ok(callbacks, 'the feed must create its client')
  return {
    agentId,
    handle,
    channel,
    callbacks,
    closes: () => closes,
    controller,
  }
}

test('the feed hands the observed adapter to the client and exposes its channel', async () => {
  const seen: string[] = []
  const adapter: ReadonlyInventoryAdapter = {
    onControl() {
      seen.push('control')
    },
  }
  const f = await fixture({ inventoryFor: () => adapter })
  try {
    assert.equal(f.callbacks.inventory, adapter)
    assert.equal(f.handle.inventory(), f.channel)
    f.callbacks.inventory?.onControl({
      v: 1,
      t: 'rtc.inventory-support',
      transport_id: randomUUID(),
    } as never)
    assert.deepEqual(seen, ['control'])
  } finally {
    f.handle.close()
    f.controller.abort()
  }
})

test('the feed passes no adapter and exposes no channel when none is configured', async () => {
  const f = await fixture()
  try {
    assert.equal(f.callbacks.inventory, undefined)
    assert.equal(f.handle.inventory(), f.channel)
  } finally {
    f.handle.close()
    f.controller.abort()
  }
})

test('the feed reports no channel when the client never negotiated inventory', async () => {
  const f = await fixture({ withChannel: false })
  try {
    assert.equal(f.handle.inventory(), null)
  } finally {
    f.handle.close()
    f.controller.abort()
  }
})

test('closing the handle still closes the client exactly once', async () => {
  const f = await fixture()
  try {
    assert.equal(f.closes(), 0)
    f.handle.close()
    assert.equal(f.closes(), 1)
    f.handle.close()
    assert.equal(f.closes(), 1)
  } finally {
    f.controller.abort()
  }
})
