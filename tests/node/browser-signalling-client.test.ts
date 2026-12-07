import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID, generateKeyPairSync } from 'node:crypto'
import { ConnectorIdentity } from '../../packages/connector/src/identity/store.ts'
import {
  AuthenticatedBrowserSignallingClient,
  browserSocket,
} from '../../apps/farm/app/utils/webrtc/authenticated-signalling-client.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import { verifyBrowserTransportProof } from '../../packages/farm-protocol/src/browser-transport-proof.ts'
import {
  SpoolInventoryReadRequest,
  type SpoolInventoryReadReply,
} from '../../packages/farm-protocol/src/spool-inventory-read.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import {
  expandedInventoryBindingDigest,
  signExpandedInventoryAttestation,
} from '../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import { EXPANDED_INVENTORY_SIGNALLING_PROTOCOL } from '../../packages/farm-protocol/src/expanded-inventory-negotiation.ts'
import { immutableAdmission } from '../../packages/connector/src/webrtc/readonly-session.ts'
import type { SocketPort } from '../../packages/connector/src/webrtc/signalling-client-channel.ts'

async function fixture(mutate = false, inventory = false) {
  const key = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const jwk = await crypto.subtle.exportKey('jwk', key.publicKey)
  const publicKey = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }
  const thumbprint = (await validateBrowserDevicePublicKey(publicKey))
    .thumbprint
  const scope = {
    farmId: randomUUID(),
    agentId: randomUUID(),
    keyId: randomUUID(),
    accountId: 'account_test',
    origin: 'https://farm.example',
    audience: 'farm-test',
    publicKey,
    privateKey: key.privateKey,
  }
  const now = Date.now()
  const challenge = {
    v: 1 as const,
    purpose: 'signalling-admission' as const,
    transport_id: randomUUID(),
    farm_id: scope.farmId,
    agent_id: scope.agentId,
    key_id: scope.keyId,
    account_id: scope.accountId,
    thumbprint,
    origin: scope.origin,
    audience: scope.audience,
    nonce: randomBytes(32).toString('base64url'),
    issued_at: now - 10,
    expires_at: now + 5000,
  }
  const assignment = {
    assignmentId: randomUUID(),
    agentId: scope.agentId,
    printerKey: 'printer-one',
  }
  const serviceId = randomUUID()
  let handlers: Parameters<SocketPort['bind']>[0] | undefined
  const sent: string[] = []
  let closed = 0
  const socket: SocketPort = {
    selectedProtocol: () =>
      inventory
        ? EXPANDED_INVENTORY_SIGNALLING_PROTOCOL
        : 'open3dfarm.signalling.v1',
    isOpen: () => true,
    bufferedBytes: () => 0,
    send: (wire, done) => {
      sent.push(wire)
      done()
    },
    bind: (h) => {
      handlers = h
      return () => {
        handlers = undefined
      }
    },
    close: () => {
      closed++
    },
  }
  let binding: Promise<unknown> | undefined
  let peerClosed = 0
  let verified: (() => void) | undefined
  let admit: ((binding: unknown) => void) | undefined
  const reads: unknown[] = []
  const inventoryClosed: string[] = []
  let inventoryReply: ((reply: SpoolInventoryReadReply) => void) | undefined
  let inventoryEligible: (() => boolean) | undefined
  const answer = `v=0\r\na=fingerprint:sha-256 ${Array(32).fill('BB').join(':')}\r\n`
  const client = new AuthenticatedBrowserSignallingClient(scope, {
    ...(inventory
      ? {
          inventory: { onControl: () => {} },
          genuineStatus: { assignmentRefs: [assignment] },
        }
      : {}),
    peerFactory: (options) => {
      binding = options.admittedBinding
      inventoryEligible = options.inventory?.eligible
      inventoryReply = options.inventory?.onReply
      verified = options.onVerified
      admit = (value) =>
        options.onVerifiedAdmission?.(
          immutableAdmission(value, performance.now() + 4000),
        )
      return {
        requestInventoryRead: (request) => {
          reads.push(request)
          return true
        },
        closeInventory: (reason) => {
          inventoryClosed.push(reason)
        },
        answer: async () => answer,
        close: () => {
          peerClosed++
        },
      }
    },
  })
  if (mutate) {
    scope.farmId = randomUUID()
    scope.agentId = randomUUID()
    scope.accountId = 'other_account'
    scope.keyId = randomUUID()
  }
  const pending = client.start(() => socket)
  assert.equal(
    client.start(() => {
      throw Error('second socket')
    }),
    pending,
  )
  await new Promise((resolve) => setTimeout(resolve, 0))
  handlers?.open()
  await new Promise((resolve) => setTimeout(resolve, 0))
  return {
    scope,
    assignment,
    serviceId,
    reads,
    inventoryClosed,
    inventoryEligible: () => inventoryEligible?.(),
    reply: (value: SpoolInventoryReadReply) => inventoryReply?.(value),
    admit: (value: unknown) => admit?.(value),
    challenge,
    sent,
    client,
    push: (value: unknown) => handlers?.message(JSON.stringify(value)),
    closed: () => closed,
    peerClosed: () => peerClosed,
    binding: () => binding,
    answer,
    pending,
    verify: () => verified?.(),
  }
}
async function waitFor(check: () => boolean) {
  // Hang guard only (~5 s of turns): real crypto and socket steps can take
  // longer than 200 ms when the host is oversubscribed.
  for (let i = 0; i < 2500; i++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  throw Error('test deadline')
}

test('browser signs only the matching challenge with its nonextractable key', async () => {
  const f = await fixture()
  try {
    assert.equal(JSON.parse(f.sent[0]!).t, 'browser.begin')
    f.push({ v: 1, t: 'browser.challenge', challenge: f.challenge })
    await waitFor(() => f.sent.length === 2)
    const proof = JSON.parse(f.sent[1]!)
    assert.equal(proof.t, 'browser.proof')
    assert.equal(
      await verifyBrowserTransportProof(
        f.challenge,
        f.scope.publicKey,
        proof.signature,
      ),
      true,
    )
  } finally {
    f.client.close()
  }
  assert.equal(f.closed(), 1)
})
test('wrong scope and out-of-order server messages close without signing', async () => {
  for (const frame of ['scope', 'order'] as const) {
    const f = await fixture()
    try {
      f.push(
        frame === 'scope'
          ? {
              v: 1,
              t: 'browser.challenge',
              challenge: { ...f.challenge, agent_id: randomUUID() },
            }
          : {
              v: 1,
              t: 'rtc.ready',
              transport_id: f.challenge.transport_id,
              issued_at: Date.now() - 1,
              expires_at: Date.now() + 1000,
              commands_enabled: false,
            },
      )
      await waitFor(() => f.client.snapshot().state === 'readonly')
      assert.equal(f.sent.length, 1)
    } finally {
      f.client.close()
    }
    assert.equal(f.closed(), 1)
  }
})

test('ordered ready and offer deliver only the scoped admitted binding', async () => {
  const f = await fixture()
  try {
    f.push({ v: 1, t: 'browser.challenge', challenge: f.challenge })
    await waitFor(() => f.sent.length === 2)
    const now = Date.now()
    f.push({
      v: 1,
      t: 'rtc.ready',
      transport_id: f.challenge.transport_id,
      issued_at: now - 1,
      expires_at: now + 4000,
      commands_enabled: false,
    })
    const offer = `v=0\r\na=fingerprint:sha-256 ${Array(32).fill('AA').join(':')}\r\n`
    f.push({
      v: 1,
      t: 'rtc.offer',
      transport_id: f.challenge.transport_id,
      seq: 0,
      p: { sdp: offer },
    })
    await waitFor(() => f.sent.length === 3)
    assert.equal(JSON.parse(f.sent[2]!).t, 'rtc.answer')
    const connector = new ConnectorIdentity(
      generateKeyPairSync('ed25519').privateKey,
    )
    const nonce = () => randomBytes(32).toString('base64url')
    const binding = {
      v: 1,
      purpose: 'read-only-rtc',
      transport_id: f.challenge.transport_id,
      farm_id: f.scope.farmId,
      agent_id: f.scope.agentId,
      account_id: f.scope.accountId,
      key_id: f.scope.keyId,
      browser_public_key: f.scope.publicKey,
      browser_thumbprint: f.challenge.thumbprint,
      connector_public_key_spki: connector.publicKeySpki,
      connector_fingerprint: connector.fingerprint,
      credential_jti: randomUUID(),
      origin: f.scope.origin,
      audience: f.scope.audience,
      browser_nonce: f.challenge.nonce,
      connector_nonce: nonce(),
      issued_at: now - 1,
      expires_at: now + 4000,
      commands_enabled: false,
      offer_sha256: nonce(),
      answer_sha256: nonce(),
      browser_dtls: Array(32).fill('BB').join(':'),
      connector_dtls: Array(32).fill('AA').join(':'),
    }
    f.push({ v: 1, t: 'rtc.binding', binding })
    await waitFor(() => f.binding() !== undefined)
    assert.deepEqual(await f.binding(), binding)
    let settled = false
    void f.pending.then(() => {
      settled = true
    })
    await Promise.resolve()
    assert.equal(settled, false)
    f.verify()
    await f.pending
    assert.equal(settled, true)
  } finally {
    f.client.close()
  }
  assert.equal(f.peerClosed(), 1)
})

test('caller mutation cannot alter begin or trusted challenge context', async () => {
  const f = await fixture(true)
  try {
    const begin = JSON.parse(f.sent[0]!)
    assert.equal(begin.farm_id, f.challenge.farm_id)
    assert.equal(begin.agent_id, f.challenge.agent_id)
    assert.equal(begin.key_id, f.challenge.key_id)
    f.push({ v: 1, t: 'browser.challenge', challenge: f.challenge })
    await waitFor(() => f.sent.length === 2)
    assert.equal(f.client.snapshot().state, 'pending')
  } finally {
    f.client.close()
  }
  await assert.rejects(f.pending)
})

test('closed client ignores late frames and does not affect another account', async () => {
  const a = await fixture(),
    b = await fixture()
  try {
    a.client.close()
    a.push({ v: 1, t: 'browser.challenge', challenge: a.challenge })
    b.push({
      v: 1,
      t: 'browser.challenge',
      challenge: {
        ...b.challenge,
        account_id: a.challenge.account_id,
        farm_id: a.challenge.farm_id,
      },
    })
    await waitFor(() => b.client.snapshot().state === 'readonly')
    assert.equal(a.sent.length, 1)
    assert.equal(b.sent.length, 1)
    await assert.rejects(a.pending)
    await assert.rejects(b.pending)
  } finally {
    a.client.close()
    b.client.close()
  }
})

test('relative browser signalling URLs use the page WebSocket scheme and stay same-origin', () => {
  const oldLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
  const oldSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket')
  const destinations: string[] = []
  class TestSocket extends EventTarget {
    static OPEN = 1
    readyState = 0
    bufferedAmount = 0
    protocol = 'open3dfarm.signalling.v1'
    constructor(url: URL, protocol: string) {
      super()
      assert.equal(protocol, this.protocol)
      destinations.push(url.href)
    }
    send() {}
    close() {}
  }
  try {
    Object.defineProperty(globalThis, 'WebSocket', {
      configurable: true,
      value: TestSocket,
    })
    for (const scheme of ['https:', 'http:']) {
      Object.defineProperty(globalThis, 'location', {
        configurable: true,
        value: new URL(scheme + '//farm.example:4443/farm'),
      })
      browserSocket('/api/signalling/browser').close()
      const ws = scheme === 'https:' ? 'wss:' : 'ws:'
      assert.equal(
        destinations.at(-1),
        ws + '//farm.example:4443/api/signalling/browser',
      )
      for (const target of [
        ws + '//foreign.example:4443/api/signalling/browser',
        '/api/signalling/connector',
        '/api/signalling/browser?token=forbidden',
        '/api/signalling/browser#fragment',
        (ws === 'wss:' ? 'ws:' : 'wss:') +
          '//farm.example:4443/api/signalling/browser',
      ])
        assert.throws(() => browserSocket(target))
    }
    assert.equal(destinations.length, 2)
  } finally {
    if (oldLocation) Object.defineProperty(globalThis, 'location', oldLocation)
    else Reflect.deleteProperty(globalThis, 'location')
    if (oldSocket) Object.defineProperty(globalThis, 'WebSocket', oldSocket)
    else Reflect.deleteProperty(globalThis, 'WebSocket')
  }
})

async function admittedInventoryFixture() {
  const f = await fixture(false, true)
  f.push({ v: 1, t: 'browser.challenge', challenge: f.challenge })
  await waitFor(() => f.sent.length === 2)
  const now = Date.now()
  f.push({
    v: 1,
    t: 'rtc.ready',
    transport_id: f.challenge.transport_id,
    issued_at: now - 1,
    expires_at: now + 4000,
    commands_enabled: false,
  })
  f.push({
    v: 1,
    t: 'rtc.offer',
    transport_id: f.challenge.transport_id,
    seq: 0,
    p: {
      sdp: `v=0\r\na=fingerprint:sha-256 ${Array(32).fill('AA').join(':')}\r\n`,
    },
  })
  await waitFor(() => f.sent.length === 3)
  const connector = new ConnectorIdentity(
    generateKeyPairSync('ed25519').privateKey,
  )
  const nonce = () => randomBytes(32).toString('base64url')
  const set = await assignmentSetDigest(
    { farmId: f.scope.farmId, agentId: f.scope.agentId },
    [f.assignment],
  )
  const binding = {
    v: 2,
    purpose: 'read-only-rtc',
    transport_id: f.challenge.transport_id,
    farm_id: f.scope.farmId,
    agent_id: f.scope.agentId,
    account_id: f.scope.accountId,
    key_id: f.scope.keyId,
    browser_public_key: f.scope.publicKey,
    browser_thumbprint: f.challenge.thumbprint,
    connector_public_key_spki: connector.publicKeySpki,
    connector_fingerprint: connector.fingerprint,
    credential_jti: randomUUID(),
    origin: f.scope.origin,
    audience: f.scope.audience,
    browser_nonce: f.challenge.nonce,
    connector_nonce: nonce(),
    issued_at: now - 1,
    expires_at: now + 4000,
    commands_enabled: false,
    offer_sha256: nonce(),
    answer_sha256: nonce(),
    browser_dtls: Array(32).fill('BB').join(':'),
    connector_dtls: Array(32).fill('AA').join(':'),
    assignment_count: set.count,
    assignment_digest: set.digest,
  }
  f.push({ v: 1, t: 'rtc.binding', binding })
  await waitFor(() => f.binding() !== undefined)
  await f.binding()
  f.push({
    v: 1,
    t: 'rtc.inventory-support',
    transport_id: binding.transport_id,
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  const selection = {
    assignmentId: f.assignment.assignmentId,
    printerKey: f.assignment.printerKey,
    serviceId: f.serviceId,
  }
  const digest = await expandedInventoryBindingDigest(binding)
  const claims = {
    v: 1,
    purpose: 'expanded-inventory-current-role',
    issuer: 'test-issuer',
    key_id: 'test-key',
    attestation_id: randomUUID(),
    issued_at: now,
    expires_at: now + 3000,
    commands_enabled: false,
    farm_role: 'operator',
    account_id: binding.account_id,
    browser_key_id: binding.key_id,
    browser_thumbprint: binding.browser_thumbprint,
    farm_id: binding.farm_id,
    agent_id: binding.agent_id,
    credential_jti: binding.credential_jti,
    connector_fingerprint: binding.connector_fingerprint,
    transport_id: binding.transport_id,
    binding_digest: digest,
    assignment_id: selection.assignmentId,
    printer_key: selection.printerKey,
    service_id: selection.serviceId,
    observation_generation: randomUUID(),
  }
  const issuer = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const wire = await signExpandedInventoryAttestation(claims, issuer.privateKey)
  const statement = {
    v: 1,
    purpose: 'expanded-inventory-current-service',
    transport_id: binding.transport_id,
    binding_digest: digest,
    farm_id: binding.farm_id,
    agent_id: binding.agent_id,
    credential_jti: binding.credential_jti,
    connector_fingerprint: binding.connector_fingerprint,
    assignment_id: selection.assignmentId,
    printer_key: selection.printerKey,
    challenge_id: randomUUID(),
    nonce: nonce(),
    issued_at: now,
    expires_at: now + 3000,
    current_service_id: selection.serviceId,
    service_epoch: randomUUID(),
    configuration_revision: 1,
  }
  const control = {
    v: 1,
    t: 'browser.inventory-role-observation',
    transport_id: binding.transport_id,
    wire,
    context: { provenance: 'connector-assertion', statement },
  }
  return { ...f, bindingValue: binding, selection, control }
}

test('inventory grant requires peer admission and forwards a read on the admitted peer', async () => {
  const f = await admittedInventoryFixture()
  try {
    assert.equal(f.client.requestInventory(f.selection), false)
    assert.equal(f.client.requestInventoryRead({ id: 'before' }), false)
    f.admit(f.bindingValue)
    f.verify()
    await f.pending
    assert.equal(
      f.client.requestInventory({ ...f.selection, assignmentId: randomUUID() }),
      false,
    )
    assert.equal(f.client.requestInventory(f.selection), true)
    assert.equal(f.inventoryEligible(), false)
    assert.deepEqual(JSON.parse(f.sent.at(-1)!), {
      v: 1,
      t: 'browser.inventory-request',
      transport_id: f.bindingValue.transport_id,
      assignment_id: f.selection.assignmentId,
      printer_key: f.selection.printerKey,
      service_id: f.selection.serviceId,
    })
    f.push(f.control)
    await waitFor(() => f.client.inventoryGrant() !== null)
    assert.equal(f.inventoryEligible(), true)
    const read = {
      v: 1,
      t: 'spool.read',
      farmId: f.scope.farmId,
      agentId: f.scope.agentId,
      assignmentId: f.selection.assignmentId,
      printerKey: f.selection.printerKey,
      serviceId: f.selection.serviceId,
      requestId: randomUUID(),
      kind: 'page',
      search: '',
      cursor: null,
      limit: 2,
    }
    assert.equal(SpoolInventoryReadRequest.safeParse(read).success, true)
    assert.equal(f.client.requestInventoryRead(read), true)
    assert.deepEqual(f.reads, [read])
    f.push({
      v: 1,
      t: 'rtc.inventory-unavailable',
      transport_id: f.bindingValue.transport_id,
      reason: 'unavailable',
    })
    await waitFor(() => f.client.inventoryGrant() === null)
    assert.equal(f.inventoryEligible(), false)
    assert.equal(f.client.requestInventoryRead(read), false)
    assert.deepEqual(f.reads, [read])
  } finally {
    f.client.close()
  }
})

test('foreign service and stale binding nonce cannot grant reads', async () => {
  for (const mismatch of ['service', 'nonce'] as const) {
    const f = await admittedInventoryFixture()
    try {
      f.admit(f.bindingValue)
      f.verify()
      await f.pending
      assert.equal(f.client.requestInventory(f.selection), true)
      const statement =
        mismatch === 'service'
          ? { ...f.control.context.statement, current_service_id: randomUUID() }
          : {
              ...f.control.context.statement,
              binding_digest: await expandedInventoryBindingDigest({
                ...f.bindingValue,
                browser_nonce: randomBytes(32).toString('base64url'),
              }),
            }
      f.push({ ...f.control, context: { ...f.control.context, statement } })
      await waitFor(() => f.inventoryClosed.length > 0)
      assert.equal(f.client.inventoryGrant(), null)
      assert.equal(f.client.requestInventoryRead({ id: 'blocked' }), false)
      assert.deepEqual(f.reads, [])
    } finally {
      f.client.close()
    }
  }
})

test('withdrawal during grant verification cannot restore inventory authority', async () => {
  const f = await admittedInventoryFixture()
  try {
    f.admit(f.bindingValue)
    f.verify()
    await f.pending
    assert.equal(f.client.requestInventory(f.selection), true)
    f.push(f.control)
    f.push({
      v: 1,
      t: 'rtc.inventory-unavailable',
      transport_id: f.bindingValue.transport_id,
      reason: 'unavailable',
    })
    await waitFor(() => f.inventoryClosed.length > 0)
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(f.client.inventoryGrant(), null)
    assert.equal(f.client.requestInventoryRead({ id: 'blocked' }), false)
    assert.deepEqual(f.reads, [])
  } finally {
    f.client.close()
  }
})

test('read forwarding correlates the exact pending request and drops a foreign assignment reply', async () => {
  const f = await admittedInventoryFixture()
  try {
    f.admit(f.bindingValue)
    f.verify()
    await f.pending
    assert.equal(f.client.requestInventory(f.selection), true)
    f.push(f.control)
    await waitFor(() => f.client.inventoryGrant() !== null)
    const read = {
      v: 1 as const,
      t: 'spool.read' as const,
      farmId: f.scope.farmId,
      agentId: f.scope.agentId,
      assignmentId: f.selection.assignmentId,
      printerKey: f.selection.printerKey,
      serviceId: f.selection.serviceId,
      requestId: randomUUID(),
      kind: 'page' as const,
      search: '',
      cursor: null,
      limit: 2,
    }
    const replies: SpoolInventoryReadReply[] = []
    f.client.onInventoryReply((reply) => {
      replies.push(reply)
    })
    assert.equal(f.client.requestInventoryRead(read), true)
    assert.equal(
      f.client.requestInventoryRead({ ...read, requestId: randomUUID() }),
      false,
    )
    const reply = {
      v: 1 as const,
      t: 'spool.read.result' as const,
      farmId: read.farmId,
      agentId: read.agentId,
      assignmentId: read.assignmentId,
      printerKey: read.printerKey,
      serviceId: read.serviceId,
      requestId: read.requestId,
      result: {
        kind: 'page' as const,
        observedFrom: Date.now(),
        observedTo: Date.now(),
        rows: [],
        nextCursor: null,
      },
    }
    f.reply(reply)
    assert.deepEqual(replies, [reply])
    const next = { ...read, requestId: randomUUID() }
    assert.equal(f.client.requestInventoryRead(next), true)
    f.reply({ ...reply, requestId: next.requestId, assignmentId: randomUUID() })
    assert.deepEqual(replies, [reply])
    assert.equal(f.client.inventoryGrant(), null)
    assert.equal(f.client.requestInventoryRead(read), false)
  } finally {
    f.client.close()
  }
})
