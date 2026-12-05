import { StatusMessage } from '../../packages/farm-protocol/src/channel.ts'
import { randomBytes, randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReadonlyBrowserPeer } from '../../apps/farm/app/utils/webrtc/readonly-peer.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import {
  encodeRtcProof,
  rtcDtlsFingerprint,
  rtcSdpHash,
  signRtcSessionProof,
} from '../../packages/farm-protocol/src/rtc-session-binding.ts'
import {
  RFID_OFFERS_PROTOCOL,
  RFID_OFFERS_ACCEPT_WIRE,
} from '../../packages/farm-protocol/src/rfid-read-negotiation.ts'

const pin = (hex: string) => Array(32).fill(hex).join(':')
const offer = `v=0\r\na=fingerprint:sha-256 ${pin('AB')}\r\n`
const answer = `v=0\r\na=fingerprint:sha-256 ${pin('CD')}\r\n`
const nonce = () => base64url(randomBytes(32))
class Channel {
  readyState = 'open'
  sent: string[] = []
  onmessage: ((event: { data: string }) => void) | null = null
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  fail = false
  constructor(
    readonly label: string,
    readonly protocol = '',
  ) {}
  send(value: string) {
    if (this.fail) throw Error('send failed')
    this.sent.push(value)
  }
  close() {
    this.readyState = 'closed'
    this.onclose?.()
  }
  receive(data: string) {
    this.onmessage?.({ data })
  }
}
class Peer {
  static latest: Peer
  localDescription: { type: string; sdp: string } | null = null
  remoteDescription: { type: string; sdp: string } | null = null
  iceGatheringState = 'complete'
  signalingState = 'stable'
  connectionState = 'connected'
  ondatachannel: ((event: { channel: Channel }) => void) | null = null
  ontrack = null
  onsignalingstatechange: (() => void) | null = null
  onnegotiationneeded = null
  onconnectionstatechange = null
  onicegatheringstatechange = null
  constructor() {
    Peer.latest = this
  }
  async setRemoteDescription(value: { type: string; sdp: string }) {
    this.remoteDescription = value
  }
  async createAnswer() {
    return { type: 'answer', sdp: answer }
  }
  async setLocalDescription(value: { type: string; sdp: string }) {
    this.localDescription = value
  }
  async getStats() {
    return new Map([
      [
        'transport',
        {
          type: 'transport',
          dtlsState: 'connected',
          remoteCertificateId: 'certificate',
        },
      ],
      [
        'certificate',
        {
          id: 'certificate',
          type: 'certificate',
          fingerprintAlgorithm: 'sha-256',
          fingerprint: pin('AB'),
        },
      ],
    ])
  }
  close() {
    this.connectionState = 'closed'
  }
  attach(channel: Channel) {
    this.ondatachannel?.({ channel })
  }
}
const peers: ReadonlyBrowserPeer[] = []
afterEach(() => {
  for (const peer of peers.splice(0)) peer.close()
  vi.unstubAllGlobals()
})
async function fixture(
  protocol: string,
  options: { fail?: boolean; appOpen?: boolean } = {},
) {
  vi.stubGlobal('RTCPeerConnection', Peer)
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
  const farmId = randomUUID(),
    agentId = randomUUID(),
    assignmentId = randomUUID()
  const refs = [{ agentId, assignmentId, printerKey: 'printer' }]
  const set = await assignmentSetDigest({ farmId, agentId }, refs)
  const binding = {
    v: 2 as const,
    purpose: 'read-only-rtc' as const,
    transport_id: randomUUID(),
    farm_id: farmId,
    agent_id: agentId,
    account_id: 'test',
    key_id: randomUUID(),
    browser_public_key: device.publicKey,
    browser_thumbprint: device.thumbprint,
    connector_public_key_spki: base64url(spki),
    connector_fingerprint:
      'SHA256:' +
      base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', spki))),
    credential_jti: randomUUID(),
    origin: 'https://farm.example',
    audience: 'farm-test',
    browser_nonce: nonce(),
    connector_nonce: nonce(),
    issued_at: Date.now() - 100,
    expires_at: Date.now() + 20000,
    commands_enabled: false as const,
    offer_sha256: await rtcSdpHash(offer),
    answer_sha256: await rtcSdpHash(answer),
    browser_dtls: rtcDtlsFingerprint(answer),
    connector_dtls: rtcDtlsFingerprint(offer),
    assignment_count: set.count,
    assignment_digest: set.digest,
  }
  const statuses: unknown[] = []
  const peer = new ReadonlyBrowserPeer({
    privateKey: browser.privateKey,
    expectedAgentId: agentId,
    admittedBinding: Promise.resolve(binding),
    genuineStatus: {
      assignmentRefs: refs,
      onStatus: (status) => statuses.push(status),
    },
  })
  peers.push(peer)
  const proof = new Channel('readonly-proof-v1'),
    app = new Channel('readonly-fixture-status-v1', protocol)
  app.fail = options.fail ?? false
  if (options.appOpen === false) app.readyState = 'connecting'
  Peer.latest.attach(proof)
  Peer.latest.attach(app)
  await peer.answer(offer)
  const signed = encodeRtcProof({
    v: 2,
    role: 'connector',
    binding,
    signature: await signRtcSessionProof(
      binding,
      'connector',
      connector.privateKey,
    ),
  })
  const verify = async () => {
    proof.receive(signed)
    await vi.waitFor(() => expect(peer.snapshot().state).toBe('verified'))
  }
  return { peer, proof, app, verify, statuses, refs, binding, signed }
}
function frame(ref: { assignmentId: string; printerKey: string }, seq = 1) {
  return {
    t: 'snapshot',
    seq,
    printers: [
      { printerKey: 'printer', state: 'idle', progress: 0, observedAt: 1 },
    ],
    inventory: {
      observedAt: 1,
      stale: false,
      total: 1,
      serviceId: randomUUID(),
      spools: [],
      rfidOffers: [
        {
          offerId: randomUUID(),
          assignmentId: ref.assignmentId,
          printerKey: ref.printerKey,
          slot: 'slot',
          observedAt: 1,
          row: {
            spoolId: 1,
            name: 'PLA',
            material: 'PLA',
            colorHex: null,
            remainingGrams: null,
            location: null,
            archived: false,
          },
        },
      ],
    },
  }
}
describe('RFID read negotiation on browser peer', () => {
  it.each(['', 'unknown', 'open3dfarm.rfid-offers.v2'])(
    'stays silent for %s and strips unsolicited offers',
    async (protocol) => {
      const f = await fixture(protocol)
      expect(f.app.sent).toEqual([])
      await f.verify()
      f.app.receive(JSON.stringify(frame(f.refs[0]!)))
      expect(f.app.sent).toEqual([])
      expect(f.statuses).toHaveLength(1)
      expect(f.statuses[0]).not.toHaveProperty('inventory.rfidOffers')
    },
  )
  it('sends the exact literal once after both proofs and retains only scoped offers', async () => {
    const f = await fixture(RFID_OFFERS_PROTOCOL)
    expect(f.app.sent).toEqual([])
    await f.verify()
    expect(f.app.sent).toEqual([RFID_OFFERS_ACCEPT_WIRE])
    expect(new TextEncoder().encode(f.app.sent[0]).length).toBe(32)
    f.app.onopen?.()
    expect(f.app.sent).toHaveLength(1)
    const source = frame(f.refs[0]!)
    StatusMessage.parse(source)
    const original = JSON.stringify(source)
    f.app.receive(original)
    expect(f.statuses[0]).toMatchObject(source)
    expect(JSON.stringify(source)).toBe(original)
    f.app.receive(
      JSON.stringify(
        frame({ assignmentId: randomUUID(), printerKey: 'printer' }, 2),
      ),
    )
    expect(f.statuses[1]).not.toHaveProperty('inventory.rfidOffers')
  })
  it('waits for channel open after verification and does not retry failed sends', async () => {
    const f = await fixture(RFID_OFFERS_PROTOCOL, {
      appOpen: false,
      fail: true,
    })
    await f.verify()
    expect(f.app.sent).toEqual([])
    f.app.readyState = 'open'
    f.app.onopen?.()
    f.app.fail = false
    f.app.onopen?.()
    expect(f.app.sent).toEqual([])
    f.app.receive(JSON.stringify(frame(f.refs[0]!)))
    expect(f.statuses[0]).not.toHaveProperty('inventory.rfidOffers')
  })
  it('rejects a proof from a foreign session without accepting', async () => {
    const first = await fixture(RFID_OFFERS_PROTOCOL)
    const second = await fixture(RFID_OFFERS_PROTOCOL)
    second.proof.receive(first.signed)
    await vi.waitFor(() =>
      expect(second.peer.snapshot().state).toBe('readonly'),
    )
    expect(second.app.sent).toEqual([])
  })
  it('closes a replaced transport before any acceptance', async () => {
    const f = await fixture(RFID_OFFERS_PROTOCOL)
    const transport = Peer.latest
    transport.localDescription = {
      type: 'answer',
      sdp: answer + 'a=changed\r\n',
    }
    f.proof.receive(f.signed)
    await vi.waitFor(() => expect(f.peer.snapshot().state).toBe('readonly'))
    expect(f.app.sent).toEqual([])
  })
  it('continues delivering ordinary snapshots without offers', async () => {
    const f = await fixture('')
    await f.verify()
    const snapshot = frame(f.refs[0]!)
    const { rfidOffers: _offers, ...inventory } = snapshot.inventory
    const legacy = { ...snapshot, inventory }
    f.app.receive(JSON.stringify(legacy))
    f.app.receive(JSON.stringify({ ...legacy, seq: 2 }))
    expect(f.statuses).toEqual([legacy, { ...legacy, seq: 2 }])
  })
  it('does not carry acceptance across closed or replaced transports', async () => {
    const f = await fixture(RFID_OFFERS_PROTOCOL)
    await f.verify()
    f.peer.close()
    f.app.onopen?.()
    expect(f.app.sent).toHaveLength(1)
    const next = await fixture('')
    await next.verify()
    next.app.receive(JSON.stringify(frame(next.refs[0]!)))
    expect(next.app.sent).toEqual([])
    expect(next.statuses[0]).not.toHaveProperty('inventory.rfidOffers')
  })
})
