import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  RFID_OFFERS_ACCEPT_WIRE,
  RFID_OFFERS_PROTOCOL,
} from '../../packages/farm-protocol/src/index.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import { ConnectorIdentity } from '../../packages/connector/src/identity/store.ts'
import { ReadonlyConnectorPeer } from '../../packages/connector/src/webrtc/readonly-peer.ts'
import {
  RfidOfferNegotiation,
  immutableAdmission,
  projectReadonlyStatusForSession,
  validatedStatusMessage,
  type VerifiedRtcAdmission,
} from '../../packages/connector/src/webrtc/readonly-session.ts'
import { FarmStatusSender } from '../../packages/connector/src/webrtc/farm-status-sender.ts'
import { MAX_RTC_APPLICATION_BYTES } from '../../packages/connector/src/webrtc/rtc-proof-inbox.ts'

/** Code-only fakes: no native peer, service, simulator or hardware starts. */
const fake = vi.hoisted(() => {
  type Init = { unordered?: boolean; protocol?: string } | undefined
  const state = {
    peers: [] as FakePeer[],
    /** Simulates a native layer reporting another protocol than requested. */
    reportedProtocol: undefined as string | undefined,
    holdVerification: false,
    release: () => {},
    sessions: [] as FakeSession[],
    validate: (() => {
      throw Error('unset')
    }) as (input: unknown, refs: readonly unknown[]) => unknown,
  }
  class FakeChannel {
    sent: string[] = []
    open = true
    congested = false
    queued = 0
    closed = false
    #message: (raw: unknown) => void = () => {}
    #open: () => void = () => {}
    #low: () => void = () => {}
    constructor(
      readonly label: string,
      readonly init: Init,
    ) {}
    getProtocol() {
      return state.reportedProtocol ?? this.init?.protocol ?? ''
    }
    onOpen(cb: () => void) {
      this.#open = cb
    }
    onMessage(cb: (raw: unknown) => void) {
      this.#message = cb
    }
    onClosed() {}
    onError() {}
    onBufferedAmountLow(cb: () => void) {
      this.#low = cb
    }
    setBufferedAmountLowThreshold() {}
    isOpen() {
      return this.open && !this.closed
    }
    bufferedAmount() {
      return this.queued
    }
    sendMessage(wire: string) {
      if (this.congested) {
        this.queued += wire.length
        return false
      }
      this.sent.push(wire)
      return true
    }
    close() {
      this.closed = true
    }
    fireOpen() {
      this.#open()
    }
    emit(raw: unknown) {
      this.#message(raw)
    }
    drain() {
      this.congested = false
      this.queued = 0
      this.#low()
    }
  }
  class FakePeer {
    channels: FakeChannel[] = []
    #gathering: (state: string) => void = () => {}
    #local: { sdp: string; type: string } | null = null
    #remote: { sdp: string; type: string } | null = null
    constructor() {
      state.peers.push(this)
    }
    createDataChannel(label: string, init?: Init) {
      const channel = new FakeChannel(label, init)
      this.channels.push(channel)
      return channel
    }
    onGatheringStateChange(cb: (state: string) => void) {
      this.#gathering = cb
    }
    onStateChange() {}
    setLocalDescription() {
      this.#local = { sdp: 'v=0 fake-offer', type: 'offer' }
      queueMicrotask(() => this.#gathering('complete'))
    }
    localDescription() {
      return this.#local
    }
    setRemoteDescription(sdp: string, type: string) {
      this.#remote = { sdp, type }
    }
    remoteDescription() {
      return this.#remote
    }
    remoteFingerprint() {
      return { value: 'aa', algorithm: 'sha-256' }
    }
    state() {
      return 'connected'
    }
    close() {}
    addTrack() {
      throw Error('No media in this test')
    }
  }
  type SessionOptions = {
    genuineStatus: { assignmentRefs: readonly unknown[] }
    sendApplication: (wire: string) => void
    onVerified: () => void
    onReadonly: () => void
  }
  class FakeSession {
    status: 'pending' | 'verified' | 'readonly' = 'pending'
    received: unknown[] = []
    constructor(readonly options: SessionOptions) {
      state.sessions.push(this)
    }
    async start() {
      if (state.holdVerification)
        await new Promise<void>((resolve) => {
          state.release = resolve
        })
      if (this.status !== 'pending') return
      this.status = 'verified'
      this.options.onVerified()
    }
    snapshot() {
      return { state: this.status, accepted: [], commands_enabled: false }
    }
    inspectProof() {}
    /** The real connector-role genuine session rejects every inbound frame. */
    receiveApplication(raw: unknown) {
      this.received.push(raw)
      this.close()
    }
    sendGenuineStatus(input: unknown) {
      if (this.status !== 'verified') return false
      try {
        const message = state.validate(
          input,
          this.options.genuineStatus.assignmentRefs,
        )
        this.options.sendApplication(JSON.stringify(message))
        return true
      } catch {
        this.close()
        return false
      }
    }
    sendStatus() {
      return false
    }
    close() {
      if (this.status === 'readonly') return
      this.status = 'readonly'
      this.options.onReadonly()
    }
  }
  return Object.assign(state, { FakePeer, FakeSession })
})

vi.mock('node-datachannel', () => ({ PeerConnection: fake.FakePeer }))
vi.mock('../../packages/connector/src/webrtc/rtc-descriptions.ts', () => ({
  captureEffectiveRtcDescriptions: (local: unknown, remote: unknown) => ({
    local,
    remote,
  }),
  checkEffectiveRtcDescriptions: () => {},
}))
vi.mock(
  '../../packages/farm-protocol/src/rtc-session-binding.ts',
  async (actual) => ({
    ...(await actual<object>()),
    RtcSessionBinding: { parse: (input: object) => ({ ...input }) },
    rtcBindingFromDescriptions: async (binding: unknown) => binding,
    rtcDtlsFingerprint: () => 'AA',
  }),
)
vi.mock(
  '../../packages/connector/src/webrtc/readonly-session.ts',
  async (actual) => {
    const real = await actual<{
      validatedStatusMessage: (i: unknown, r: readonly unknown[]) => unknown
    }>()
    fake.validate = real.validatedStatusMessage
    return { ...real, ReadonlyRtcSession: fake.FakeSession }
  },
)

const agentId = randomUUID()
const farmId = randomUUID()
const assignmentId = randomUUID()
const serviceId = '11111111-1111-4111-8111-111111111111'
const refs = [{ assignmentId, agentId, printerKey: 'printer-a' }]
const identity = new ConnectorIdentity(
  generateKeyPairSync('ed25519').privateKey,
)
const offer = {
  offerId: '44444444-4444-4444-8444-444444444444',
  assignmentId,
  printerKey: 'printer-a',
  slot: 'ams:0:1',
  observedAt: 1_800_000_001_000,
  row: {
    spoolId: 9,
    name: 'Azul 9',
    material: 'PLA',
    colorHex: '336699',
    remainingGrams: 250,
    location: null,
    archived: false,
  },
}
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}
/** Shared runtime source carrying both extended fields. Never mutated. */
function extendedSource(seq: number) {
  return deepFreeze({
    t: 'snapshot' as const,
    seq,
    printers: [
      {
        printerKey: 'printer-a',
        state: 'idle' as const,
        observedAt: 1,
        progress: 0,
        materials: [
          {
            slot: 'ams:0:1',
            rfidEvidence: {
              kind: 'observed',
              identities: [{ field: 'tag_uid', literal: '04aa1122334455' }],
            },
            remainingPercent: 50,
          },
        ],
      },
    ],
    inventory: {
      observedAt: 1_800_000_000_000,
      stale: false,
      total: 9,
      serviceId,
      spools: [],
      rfidOffers: [offer],
    },
  })
}
/** Exact pre-extension bytes for extendedSource(0), written literally. */
const LEGACY_GOLDEN =
  '{"t":"snapshot","seq":0,"printers":[{"printerKey":"printer-a","state":"idle","progress":0,' +
  '"materials":[{"slot":"ams:0:1","remainingPercent":50}],"observedAt":1}],' +
  '"inventory":{"observedAt":1800000000000,"stale":false,"total":9,' +
  `"serviceId":"${serviceId}","spools":[]}}`

const peers: ReadonlyConnectorPeer[] = []
afterEach(() => {
  for (const peer of peers.splice(0)) peer.close('test-end')
  fake.peers.length = 0
  fake.sessions.length = 0
  fake.reportedProtocol = undefined
  fake.holdVerification = false
  vi.restoreAllMocks()
})

function binding() {
  return {
    v: 2,
    agent_id: agentId,
    farm_id: farmId,
    browser_public_key: {},
    issued_at: Date.now() - 1,
    expires_at: Date.now() + 60_000,
  }
}
function newPeer(options: { genuine?: boolean; detail?: () => undefined }) {
  const peer = new ReadonlyConnectorPeer({
    identity,
    expectedAgentId: agentId,
    admittedBinding: Promise.resolve(binding()),
    ...(options.genuine === false
      ? {}
      : {
          genuineStatus: {
            assignmentRefs: refs,
            ...(options.detail ? { detailSourceFor: options.detail } : {}),
          },
        }),
  })
  peers.push(peer)
  const native = fake.peers.at(-1)!
  const [proof, application] = native.channels
  return { peer, proof: proof!, application: application! }
}
async function connect(handle: ReturnType<typeof newPeer>) {
  await handle.peer.offer()
  handle.peer.answer('v=0 fake-answer')
  handle.proof.fireOpen()
}
async function verifiedPeer(options: { detail?: () => undefined } = {}) {
  const handle = newPeer(options)
  await connect(handle)
  await vi.waitFor(() => expect(handle.peer.snapshot().state).toBe('verified'))
  return handle
}

describe('Connector RFID read negotiation', () => {
  test('advertises the exact token on the unchanged status channel only for genuine status', () => {
    const genuine = newPeer({})
    expect(genuine.proof.label).toBe('readonly-proof-v1')
    expect(genuine.proof.init).toEqual({ unordered: false })
    expect(genuine.application.label).toBe('readonly-fixture-status-v1')
    expect(genuine.application.init).toEqual({
      unordered: false,
      protocol: RFID_OFFERS_PROTOCOL,
    })
    expect(genuine.application.getProtocol()).toBe(RFID_OFFERS_PROTOCOL)
    expect(Buffer.byteLength(genuine.application.getProtocol())).toBe(25)
    expect(genuine.peer.rfidOfferSupport()).toEqual({
      advertised: true,
      accepted: false,
    })
    const fixture = newPeer({ genuine: false })
    expect(fixture.application.init).toEqual({ unordered: false })
    expect(fixture.peer.rfidOfferSupport()).toEqual({
      advertised: false,
      accepted: false,
    })
  })

  test('accepts the exact literal once verified, idempotently, without a response, deadline change or printer query', async () => {
    const detail = vi.fn(() => undefined)
    const { peer, application } = await verifiedPeer({ detail })
    const timers = vi.spyOn(globalThis, 'setTimeout')
    application.emit(RFID_OFFERS_ACCEPT_WIRE)
    expect(peer.rfidOfferSupport()).toEqual({
      advertised: true,
      accepted: true,
    })
    application.emit(RFID_OFFERS_ACCEPT_WIRE)
    application.emit(RFID_OFFERS_ACCEPT_WIRE)
    expect(peer.rfidOfferSupport()).toEqual({
      advertised: true,
      accepted: true,
    })
    expect(timers).not.toHaveBeenCalled()
    expect(detail).not.toHaveBeenCalled()
    expect(fake.sessions.at(-1)!.received).toEqual([])
    expect(application.sent).toEqual([])
    expect(peer.snapshot().terminal).toBeUndefined()
  })

  test('rejects the literal before proofs under the existing rules', async () => {
    const early = newPeer({})
    early.application.emit(RFID_OFFERS_ACCEPT_WIRE)
    expect(early.peer.snapshot().terminal).toBe('application-before-proof')
    expect(early.peer.rfidOfferSupport()).toEqual({
      advertised: false,
      accepted: false,
    })

    fake.holdVerification = true
    const pending = newPeer({})
    await connect(pending)
    await vi.waitFor(() => expect(fake.sessions).toHaveLength(1))
    pending.application.emit(RFID_OFFERS_ACCEPT_WIRE)
    expect(fake.sessions[0]!.received).toEqual([RFID_OFFERS_ACCEPT_WIRE])
    expect(pending.peer.snapshot().terminal).toBe('session-readonly')
    expect(pending.peer.rfidOfferSupport().accepted).toBe(false)
    fake.release()
  })

  test('wrong literals follow existing application rejection', async () => {
    for (const wire of [
      '{ "t": "rfid.offers.accept", "v": 1 }',
      '{"t":"rfid.offers.accept","v":1}\n',
      '{"v":1,"t":"rfid.offers.accept"}',
      '{"t":"rfid.offers.accept","v":2}',
      '{"t":"rfid.offers.accept","v":1,"x":0}',
    ]) {
      const { peer, application } = await verifiedPeer()
      application.emit(wire)
      expect(fake.sessions.at(-1)!.received).toEqual([wire])
      expect(peer.snapshot().terminal).toBe('session-readonly')
      expect(peer.rfidOfferSupport()).toEqual({
        advertised: false,
        accepted: false,
      })
    }
  })

  test('an unknown or empty reported protocol keeps offers off', async () => {
    for (const reported of ['', 'open3dfarm.rfid-offers.v2']) {
      fake.reportedProtocol = reported
      const { peer, application } = await verifiedPeer()
      expect(peer.rfidOfferSupport().advertised).toBe(false)
      application.emit(RFID_OFFERS_ACCEPT_WIRE)
      expect(fake.sessions.at(-1)!.received).toEqual([RFID_OFFERS_ACCEPT_WIRE])
      expect(peer.rfidOfferSupport().accepted).toBe(false)
    }
  })

  test('an old browser receives exact legacy bytes from an extended shared source', async () => {
    const { peer, application } = await verifiedPeer()
    const source = extendedSource(0)
    const before = JSON.stringify(source)
    expect(peer.sendStatus(source)).toBe(true)
    expect(application.sent).toEqual([LEGACY_GOLDEN])
    expect(JSON.stringify(source)).toBe(before)
    // The same input without any extension serializes to the same bytes.
    const { rfidOffers: _offers, ...legacyInventory } = source.inventory
    const unextended = {
      ...source,
      printers: [
        {
          ...source.printers[0]!,
          materials: [{ slot: 'ams:0:1', remainingPercent: 50 }],
        },
      ],
      inventory: legacyInventory,
    }
    expect(JSON.stringify(validatedStatusMessage(unextended, refs))).toBe(
      LEGACY_GOLDEN,
    )
  })

  test('two simultaneous peers with opposite support stay isolated', async () => {
    const accepted = await verifiedPeer()
    const legacy = await verifiedPeer()
    accepted.application.emit(RFID_OFFERS_ACCEPT_WIRE)
    const source = extendedSource(0)
    expect(accepted.peer.sendStatus(source)).toBe(true)
    expect(legacy.peer.sendStatus(source)).toBe(true)
    expect(legacy.application.sent).toEqual([LEGACY_GOLDEN])
    const wire = accepted.application.sent[0]!
    expect(JSON.parse(wire).inventory.rfidOffers).toEqual([offer])
    expect(wire).not.toContain('rfidEvidence')
    expect(wire).not.toContain('04aa1122334455')
    expect(legacy.peer.rfidOfferSupport().accepted).toBe(false)
  })

  test('close resets acceptance and discards coalesced extended frames', async () => {
    const { peer, application } = await verifiedPeer()
    application.emit(RFID_OFFERS_ACCEPT_WIRE)
    application.congested = true
    expect(peer.sendStatus(extendedSource(0))).toBe(false)
    expect(peer.sendStatus(extendedSource(1))).toBe(false)
    peer.close('replaced')
    application.drain()
    expect(application.sent).toEqual([])
    expect(peer.rfidOfferSupport()).toEqual({
      advertised: false,
      accepted: false,
    })
    // A replacement peer always starts off.
    const replacement = await verifiedPeer()
    expect(replacement.peer.rfidOfferSupport().accepted).toBe(false)
    expect(replacement.peer.sendStatus(extendedSource(0))).toBe(true)
    expect(replacement.application.sent).toEqual([LEGACY_GOLDEN])
  })
})

describe('per-session projection', () => {
  test('never mutates the source and adds no field when nothing is extended', () => {
    const source = extendedSource(3)
    const off = projectReadonlyStatusForSession(source, false)
    const on = projectReadonlyStatusForSession(source, true)
    expect(source.printers[0]!.materials[0]).toHaveProperty('rfidEvidence')
    expect(source.inventory).toHaveProperty('rfidOffers')
    expect(JSON.stringify(off)).not.toMatch(/rfidEvidence|rfidOffers/)
    expect(JSON.stringify(on)).not.toContain('rfidEvidence')
    expect(JSON.stringify(on)).toContain('rfidOffers')
    const plain = deepFreeze({
      t: 'snapshot',
      seq: 1,
      printers: [{ printerKey: 'printer-a', state: 'idle', observedAt: 1 }],
    })
    expect(JSON.stringify(projectReadonlyStatusForSession(plain, false))).toBe(
      JSON.stringify(plain),
    )
    expect(projectReadonlyStatusForSession('raw', false)).toBe('raw')
  })

  test('negotiation state is instance-local and resets on close', () => {
    const a = new RfidOfferNegotiation(RFID_OFFERS_PROTOCOL)
    const b = new RfidOfferNegotiation(RFID_OFFERS_PROTOCOL)
    expect(a.receive(RFID_OFFERS_ACCEPT_WIRE, false)).toBe(false)
    expect(a.receive(RFID_OFFERS_ACCEPT_WIRE, true)).toBe(true)
    expect(a.accepted()).toBe(true)
    expect(b.accepted()).toBe(false)
    a.close()
    expect(a.receive(RFID_OFFERS_ACCEPT_WIRE, true)).toBe(false)
    expect(a.support()).toEqual({ advertised: false, accepted: false })
  })

  test('keeps the 2048-byte escaped boundary after removing raw evidence', () => {
    const spools: Record<string, unknown>[] = []
    const build = () => ({
      t: 'snapshot',
      seq: Number.MAX_SAFE_INTEGER,
      printers: extendedSource(0).printers,
      inventory: {
        observedAt: 1,
        stale: false,
        total: 8,
        serviceId,
        spools,
      },
    })
    const size = () =>
      Buffer.byteLength(
        JSON.stringify(projectReadonlyStatusForSession(build(), false)),
      )
    for (let i = 0; i < 8; i++)
      spools.push({
        name: '',
        material: null,
        colorHex: null,
        remainingGrams: null,
        location: '',
        archived: false,
      })
    for (const spool of spools)
      for (const field of ['name', 'location'])
        while (
          (spool[field] as string).length < 32 &&
          size() < MAX_RTC_APPLICATION_BYTES
        )
          spool[field] += MAX_RTC_APPLICATION_BYTES - size() >= 2 ? '"' : 'a'
    expect(size()).toBe(MAX_RTC_APPLICATION_BYTES)
    const projected = projectReadonlyStatusForSession(build(), false)
    expect(
      Buffer.byteLength(
        JSON.stringify(validatedStatusMessage(projected, refs)),
      ),
    ).toBe(MAX_RTC_APPLICATION_BYTES)
    // The raw evidence alone would have pushed the frame over the cap.
    expect(() => validatedStatusMessage(build(), refs)).toThrow()
    const last = spools.at(-1)!
    last.location = `${last.location as string}a`
    if ((last.location as string).length > 32) last.name += 'a'
    expect(() =>
      validatedStatusMessage(
        projectReadonlyStatusForSession(build(), false),
        refs,
      ),
    ).toThrow()
  })
})

describe('FarmStatusSender per-session projection', () => {
  async function admission(): Promise<VerifiedRtcAdmission> {
    const set = await assignmentSetDigest({ farmId, agentId }, refs)
    return immutableAdmission(
      {
        ...binding(),
        assignment_count: set.count,
        assignment_digest: set.digest,
      },
      performance.now() + 20_000,
    )
  }
  async function send(rfidOffersAccepted?: () => boolean) {
    const sent: unknown[] = []
    let admit: (value: VerifiedRtcAdmission) => void = () => {}
    let complete: ((value: never) => void) | undefined
    const sender = new FarmStatusSender({
      client: {
        start: async () => {},
        subscribeVerifiedAdmission: (listener) => {
          admit = listener
          return () => {}
        },
        subscribeTerminal: () => () => {},
        sendStatus: (message) => {
          sent.push(message)
          return true
        },
        close: () => {},
        ...(rfidOffersAccepted ? { rfidOffersAccepted } : {}),
      },
      assignmentRefs: refs,
      openSnapshots: (input) => {
        complete = input.onComplete as (value: never) => void
        return { close: () => {} }
      },
      signal: new AbortController().signal,
    })
    admit(await admission())
    await vi.waitFor(() => expect(complete).toBeDefined())
    const source = extendedSource(0)
    const now = performance.now()
    complete!({
      assignmentRefs: refs,
      complete: true,
      printers: source.printers,
      inventory: source.inventory,
      capturedAtMonoMs: now,
      validUntilMonoMs: now + 5_000,
    } as never)
    sender.close()
    expect(JSON.stringify(source)).toBe(JSON.stringify(extendedSource(0)))
    return JSON.stringify(sent)
  }

  test('strips offers for a client without acceptance and always strips raw evidence', async () => {
    for (const wire of [await send(), await send(() => false)]) {
      expect(wire).toContain('"materials"')
      expect(wire).not.toMatch(/rfidEvidence|rfidOffers/)
    }
    const accepted = await send(() => true)
    expect(accepted).toContain('rfidOffers')
    expect(accepted).not.toContain('rfidEvidence')
  })
})
