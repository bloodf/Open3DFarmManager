import { readFileSync } from 'node:fs'
import type { RfidDeliveryOffer } from '../../packages/farm-protocol/src/inventory.ts'
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthenticatedConnectorSignallingClient } from '../../packages/connector/src/cloud/authenticated-signalling-client.ts'
import { createRuntimeFarmStatusClient } from '../../packages/connector/src/runtime/agent.ts'
import { ConnectorIdentity } from '../../packages/connector/src/identity/store.ts'
import type { SocketPort } from '../../packages/connector/src/webrtc/signalling-client-channel.ts'
import {
  FarmStatusSender,
  type FarmSnapshotProvider,
} from '../../packages/connector/src/webrtc/farm-status-sender.ts'
import {
  RfidOfferNegotiation,
  immutableAdmission,
} from '../../packages/connector/src/webrtc/readonly-session.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import {
  RFID_OFFERS_ACCEPT_WIRE,
  RFID_OFFERS_PROTOCOL,
} from '../../packages/farm-protocol/src/rfid-read-negotiation.ts'

type Options = NonNullable<
  ConstructorParameters<typeof AuthenticatedConnectorSignallingClient>[1]
>
type PeerOptions = Parameters<NonNullable<Options['peerFactory']>>[0]
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const nonce = () => randomBytes(32).toString('base64url')
const sdp = `v=0\r\na=fingerprint:sha-256 ${Array(32).fill('AA').join(':')}\r\n`
const owned: Array<() => void> = []
afterEach(() => {
  for (const close of owned.splice(0)) close()
  vi.restoreAllMocks()
})

/** Real authenticated adapter and runtime sender callbacks, with code-only ports. */
async function fixture(withGetter = true) {
  const identity = new ConnectorIdentity(
    generateKeyPairSync('ed25519').privateKey,
  )
  const scope = {
    url: 'wss://farm.example/api/signalling/connector',
    origin: 'https://farm.example',
    audience: 'farm-test',
    agentId: randomUUID(),
    farmId: randomUUID(),
    jti: randomUUID(),
    token: 'fixture-token',
    identity,
  }
  const refs = [
    {
      assignmentId: randomUUID(),
      agentId: scope.agentId,
      printerKey: 'printer-a',
    },
  ]
  let mono = performance.now(),
    wall = Date.now()
  const lease = {
    issued_at: wall - 1,
    expires_at: wall + 20000,
    commands_enabled: false,
  }
  let handlers: Parameters<SocketPort['bind']>[0] | undefined
  let peerOptions: PeerOptions | undefined
  let verified = false
  let provider: Parameters<FarmSnapshotProvider>[0] | undefined
  let providerClosed = 0,
    peerClosed = 0
  const sent: string[] = []
  const negotiation = new RfidOfferNegotiation(RFID_OFFERS_PROTOCOL)
  const socket: SocketPort = {
    isOpen: () => true,
    bufferedBytes: () => 0,
    send: (_wire, done) => done(),
    bind: (value) => {
      handlers = value
      return () => {}
    },
    close: () => {},
  }
  const client = new AuthenticatedConnectorSignallingClient(scope, {
    genuineStatus: { assignmentRefs: refs },
    clock: { now: () => mono, wallNow: () => wall },
    socketFactory: () => socket,
    peerFactory: (input) => {
      peerOptions = input
      return {
        offer: async () => sdp,
        answer: () => {},
        sendStatus: (message) => {
          sent.push(JSON.stringify(message))
          return true
        },
        bufferedStatusAmount: () => 0,
        ...(withGetter
          ? {
              rfidOfferSupport: () => ({
                advertised: negotiation.support().advertised,
                accepted: verified && negotiation.accepted(),
              }),
            }
          : {}),
        close: () => {
          peerClosed++
          verified = false
          negotiation.close()
        },
      }
    },
  })
  owned.push(() => client.close('test-end'))
  const runtimeClient = createRuntimeFarmStatusClient(client)
  const sender = new FarmStatusSender({
    client: runtimeClient,
    assignmentRefs: refs,
    signal: new AbortController().signal,
    openSnapshots: (input) => {
      provider = input
      return {
        close: () => {
          providerClosed++
        },
      }
    },
  })
  owned.push(() => sender.close('test-end'))
  const pending = sender.start()
  void pending.catch(() => {})
  await tick()
  expect(handlers).toBeDefined()
  handlers!.open()
  await tick()
  const jwk = createPublicKey({
    key: Buffer.from(identity.publicKeySpki, 'base64url'),
    format: 'der',
    type: 'spki',
  }).export({ format: 'jwk' })
  const challenge = {
    v: 1,
    agent_id: scope.agentId,
    farm_id: scope.farmId,
    jti: scope.jti,
    connection_id: randomUUID(),
    public_key_spki: identity.publicKeySpki,
    fingerprint: identity.fingerprint,
    thumbprint: createHash('sha256')
      .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x }))
      .digest('base64url'),
    token_hash: createHash('sha256').update(scope.token).digest('base64url'),
    origin: scope.origin,
    audience: scope.audience,
    purpose: 'signalling',
    generation: 1,
    nonce: nonce(),
    issued_at: wall - 1,
    expires_at: wall + 5000,
  }
  const context = {
    ...challenge,
    connection_id: randomUUID(),
    generation: 2,
    nonce: nonce(),
  }
  const push = async (frame: unknown) => {
    handlers!.message(JSON.stringify(frame))
    await tick()
  }
  const prepare = async () => {
    await push({ v: 1, t: 'connector.inbox-challenge', challenge })
    await push({
      v: 1,
      t: 'connector.inbox-ready',
      inbox_id: challenge.connection_id,
      ...lease,
    })
    await push({
      v: 1,
      t: 'connector.context-request',
      transport_id: context.connection_id,
      ...lease,
    })
    await push({ v: 1, t: 'connector.context-challenge', challenge: context })
    await push({
      v: 1,
      t: 'rtc.ready',
      transport_id: context.connection_id,
      ...lease,
    })
    expect(peerOptions).toBeDefined()
    expect(client.snapshot().phase).toBe('answer')
  }
  const bind = async () => {
    await push({
      v: 1,
      t: 'rtc.answer',
      transport_id: context.connection_id,
      seq: 0,
      p: { sdp },
    })
    const browser = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    )
    const key = await crypto.subtle.exportKey('jwk', browser.publicKey)
    const browserKey = await validateBrowserDevicePublicKey({
      kty: key.kty,
      crv: key.crv,
      x: key.x,
      y: key.y,
    })
    const assignments = await assignmentSetDigest(
      { farmId: scope.farmId, agentId: scope.agentId },
      refs,
    )
    const binding = {
      v: 2,
      purpose: 'read-only-rtc',
      transport_id: context.connection_id,
      farm_id: scope.farmId,
      agent_id: scope.agentId,
      account_id: 'fixture-account',
      key_id: randomUUID(),
      browser_public_key: browserKey.publicKey,
      browser_thumbprint: browserKey.thumbprint,
      connector_public_key_spki: identity.publicKeySpki,
      connector_fingerprint: identity.fingerprint,
      credential_jti: scope.jti,
      origin: scope.origin,
      audience: scope.audience,
      browser_nonce: nonce(),
      connector_nonce: context.nonce,
      ...lease,
      offer_sha256: nonce(),
      answer_sha256: nonce(),
      browser_dtls: Array(32).fill('BB').join(':'),
      connector_dtls: Array(32).fill('AA').join(':'),
      assignment_count: assignments.count,
      assignment_digest: assignments.digest,
    }
    await push({ v: 1, t: 'rtc.binding', binding })
    await vi.waitFor(() => expect(client.snapshot().phase).toBe('active'))
    return binding
  }
  const admit = async (deadline = mono + 19000, foreignTransport = false) => {
    const binding = await bind()
    verified = true
    peerOptions!.onVerifiedAdmission?.(
      immutableAdmission(
        foreignTransport ? { ...binding, transport_id: randomUUID() } : binding,
        deadline,
      ),
    )
    peerOptions!.onVerified?.()
    await pending
    await vi.waitFor(() => expect(provider).toBeDefined())
  }
  const offer: RfidDeliveryOffer = {
    offerId: randomUUID(),
    assignmentId: refs[0]!.assignmentId,
    printerKey: 'printer-a',
    slot: 'ams:0:1',
    observedAt: 1,
    row: {
      spoolId: 9,
      name: 'Azul',
      material: 'PLA',
      colorHex: '336699',
      remainingGrams: 250,
      location: null,
      archived: false,
    },
  }
  const inventory = {
    observedAt: 1,
    stale: false,
    total: 9,
    serviceId: '11111111-1111-4111-8111-111111111111',
    spools: [],
    rfidOffers: [offer],
  }
  const complete = () => {
    expect(provider).toBeDefined()
    provider!.onComplete({
      assignmentRefs: refs,
      complete: true,
      printers: [
        { printerKey: 'printer-a', state: 'idle', progress: 0, observedAt: 1 },
      ],
      inventory,
      capturedAtMonoMs: performance.now(),
      validUntilMonoMs: performance.now() + 1000,
    })
  }
  return {
    client,
    runtimeClient,
    sender,
    sent,
    inventory,
    prepare,
    bind,
    admit,
    complete,
    ack: (wire = RFID_OFFERS_ACCEPT_WIRE) =>
      negotiation.receive(wire, verified),
    advance: (ms: number) => {
      mono += ms
      wall += ms
    },
    unverify: () => {
      verified = false
    },
    terminate: () => peerOptions!.onTerminal?.('peer-closed'),
    replaceAdmission: async () => {
      const b = await peerOptions!.admittedBinding
      peerOptions!.onVerifiedAdmission?.(immutableAdmission(b, mono + 10000))
    },
    providerClosed: () => providerClosed,
    peerClosed: () => peerClosed,
  }
}

describe('runtime RFID parser support bridge', () => {
  it('forwards only verified canonical ACK support to the correct concurrent sender', async () => {
    const accepted = await fixture(),
      legacy = await fixture()
    for (const f of [accepted, legacy]) {
      expect(f.runtimeClient.rfidOffersAccepted?.()).toBe(false)
      expect(f.ack()).toBe(false)
      await f.prepare()
      expect(f.client.rfidOffersAccepted()).toBe(false)
      await f.admit()
      expect(f.client.rfidOffersAccepted()).toBe(false)
    }
    expect(accepted.ack(RFID_OFFERS_ACCEPT_WIRE + '\n')).toBe(false)
    expect(accepted.ack()).toBe(true)
    expect(accepted.runtimeClient.rfidOffersAccepted?.()).toBe(true)
    expect(legacy.runtimeClient.rfidOffersAccepted?.()).toBe(false)
    const before = JSON.stringify(accepted.inventory)
    accepted.complete()
    legacy.complete()
    expect(JSON.parse(accepted.sent[0]!).inventory.rfidOffers).toEqual(
      accepted.inventory.rfidOffers,
    )
    const literalLegacyInventory =
      '"inventory":{"observedAt":1,"stale":false,"total":9,"serviceId":"11111111-1111-4111-8111-111111111111","spools":[]}'
    expect(legacy.sent[0]!.slice(legacy.sent[0]!.indexOf('"inventory"'))).toBe(
      literalLegacyInventory + '}',
    )
    legacy.complete()
    expect(legacy.sent[1]).toBe(
      '{"t":"snapshot","seq":1,"printers":[{"printerKey":"printer-a","state":"idle","progress":0,"observedAt":1}],' +
        literalLegacyInventory +
        '}',
    )
    expect(JSON.stringify(accepted.inventory)).toBe(before)
    accepted.unverify()
    expect(accepted.runtimeClient.rfidOffersAccepted?.()).toBe(false)
    accepted.complete()
    expect(JSON.parse(accepted.sent[1]!).inventory.rfidOffers).toBeUndefined()
    expect(legacy.client.rfidOffersAccepted()).toBe(false)
  })

  it('defaults off for a peer without the getter and after terminal teardown', async () => {
    const f = await fixture(false)
    await f.prepare()
    await f.admit()
    expect(f.ack()).toBe(true)
    expect(f.runtimeClient.rfidOffersAccepted?.()).toBe(false)
    f.complete()
    expect(JSON.parse(f.sent[0]!).inventory.rfidOffers).toBeUndefined()
    f.terminate()
    expect(f.runtimeClient.rfidOffersAccepted?.()).toBe(false)
    expect(f.peerClosed()).toBe(1)
    expect(f.providerClosed()).toBe(1)
    f.complete()
    expect(f.sent).toHaveLength(1)
  })

  it('reads current lease and rejects replacement admission without stale support', async () => {
    const f = await fixture()
    await f.prepare()
    await f.admit()
    expect(f.ack()).toBe(true)
    const callback = f.runtimeClient.rfidOffersAccepted!
    expect(callback()).toBe(true)
    await f.replaceAdmission()
    expect(callback()).toBe(false)
    expect(f.client.snapshot().state).toBe('readonly')
    const replacement = await fixture()
    await replacement.prepare()
    await replacement.admit()
    expect(replacement.runtimeClient.rfidOffersAccepted?.()).toBe(false)
    expect(callback()).toBe(false)
    expect(replacement.ack()).toBe(true)
    replacement.advance(20001)
    expect(replacement.runtimeClient.rfidOffersAccepted?.()).toBe(false)
    expect(replacement.peerClosed()).toBe(1)
    replacement.complete()
    expect(replacement.sent).toHaveLength(0)
  })

  it('checks admission expiry even when the signalling lease remains current', async () => {
    const f = await fixture()
    await f.prepare()
    await f.admit(performance.now() + 1500)
    expect(f.ack()).toBe(true)
    expect(f.client.rfidOffersAccepted()).toBe(true)
    f.advance(2000)
    expect(f.client.rfidOffersAccepted()).toBe(false)
    expect(f.client.snapshot().state).not.toBe('readonly')
  })

  it('does not forward support from an admission for another transport binding', async () => {
    const f = await fixture()
    await f.prepare()
    await f.admit(undefined, true)
    expect(f.ack()).toBe(true)
    expect(f.runtimeClient.rfidOffersAccepted?.()).toBe(false)
  })

  it('keeps the bridge on the actual production construction and existing safety guards', () => {
    const agent = readFileSync(
      new URL('../../packages/connector/src/runtime/agent.ts', import.meta.url),
      'utf8',
    )
    const adapter = readFileSync(
      new URL(
        '../../packages/connector/src/cloud/authenticated-signalling-client.ts',
        import.meta.url,
      ),
      'utf8',
    )
    const peer = readFileSync(
      new URL(
        '../../packages/connector/src/webrtc/readonly-peer.ts',
        import.meta.url,
      ),
      'utf8',
    )
    const sender = readFileSync(
      new URL(
        '../../packages/connector/src/webrtc/farm-status-sender.ts',
        import.meta.url,
      ),
      'utf8',
    )
    expect(agent).toContain('client: createRuntimeFarmStatusClient(client)')
    expect(agent).toContain(
      'rfidOffersAccepted: () => client.rfidOffersAccepted()',
    )
    expect(adapter).toContain(
      'this.#peer?.rfidOfferSupport?.().accepted === true',
    )
    expect(adapter).toContain(
      'this.#channel.now() < this.#admission.deadlineMonoMs',
    )
    expect(adapter).toContain(
      'this.#channel.wallNow() < this.#admission.binding.expires_at',
    )
    expect(peer).toContain("this.#session?.snapshot().state === 'verified'")
    expect(peer).toContain('this.#rfid?.close()')
    expect(sender).toContain('this.#client.rfidOffersAccepted?.() === true')
    expect(sender).toContain('projectReadonlyStatusForSession(')
    expect(sender).toContain("this.close('admission-replacement')")
    expect(sender).toContain("this.close('lease-expired')")
  })
})
