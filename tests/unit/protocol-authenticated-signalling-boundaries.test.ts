import { describe, expect, it } from 'vitest'
import { decodeAuthenticatedSignallingFrame } from '../../packages/farm-protocol/src/authenticated-signalling.ts'
import {
  decodeSignallingClientFrame,
  decodeSignallingServerFrame,
} from '../../packages/farm-protocol/src/signalling-socket.ts'

// The coordinators relay an admitted peer's wire text verbatim to the other
// endpoint, so everything this decoder admits is something a peer can send it.

const transportId = '3f2b1c9a-1111-4222-8333-444455556666'
const otherId = '9d8c7b6a-5555-4666-9777-888899990000'
const base = { v: 1, transport_id: transportId, seq: 0 }
const pin = (hex: string) => Array(32).fill(hex).join(':')
const sdp = `v=0\r\na=fingerprint:sha-256 ${pin('AB')}\r\n`
const hostCandidate = 'candidate:1 1 udp 1 192.0.2.1 9 typ host'

const frames = {
  'rtc.offer': { ...base, t: 'rtc.offer', p: { sdp } },
  'rtc.answer': { ...base, t: 'rtc.answer', p: { sdp } },
  'rtc.ice': {
    ...base,
    t: 'rtc.ice',
    p: { candidate: hostCandidate, sdpMid: '0', sdpMLineIndex: 0 },
  },
  'rtc.close': { ...base, t: 'rtc.close', p: { reason: 'closed' } },
} as const

const decode = (value: unknown) =>
  decodeAuthenticatedSignallingFrame(JSON.stringify(value))
const refuses = (value: unknown) =>
  expect(() => decode(value), JSON.stringify(value)).toThrow()

describe('authenticated signalling endpoint boundary', () => {
  it('admits the four peer frames unchanged', () => {
    for (const frame of Object.values(frames))
      expect(decode(frame)).toEqual(frame)
  })

  it('does not let a frame name its own endpoint role or target', () => {
    // Role and counterpart come from the admitted socket, never from the wire.
    const claims = {
      role: 'connector',
      peer: 'browser',
      target: otherId,
      farm_id: otherId,
      agent_id: otherId,
      key_id: otherId,
      account_id: 'other_account',
      commands_enabled: true,
    }
    for (const frame of Object.values(frames))
      for (const [key, value] of Object.entries(claims)) {
        refuses({ ...frame, [key]: value })
        refuses({ ...frame, p: { ...frame.p, [key]: value } })
      }
  })

  it('refuses server-authored and socket control frames that a peer could relay', () => {
    const lease = {
      issued_at: 1000,
      expires_at: 31000,
      commands_enabled: false,
    }
    const server = [
      { v: 1, t: 'rtc.ready', transport_id: transportId, ...lease },
      {
        v: 1,
        t: 'connector.context-request',
        transport_id: transportId,
        ...lease,
      },
      { v: 1, t: 'connector.authority-revoked', server_seq: 1 },
      { v: 1, t: 'retry', phase: 'context', retry_after_ms: 1 },
    ]
    const client = [
      {
        v: 1,
        t: 'browser.begin',
        farm_id: otherId,
        agent_id: otherId,
        key_id: otherId,
      },
      { v: 1, t: 'connector.attach', token: 'synthetic' },
      { v: 1, t: 'connector.retry' },
    ]
    // Each is a valid frame of the surrounding socket protocol, yet none is a
    // peer frame, even when dressed in the peer envelope.
    for (const frame of server) {
      expect(decodeSignallingServerFrame(JSON.stringify(frame))).toEqual(frame)
      refuses(frame)
      refuses({ ...frame, ...base })
    }
    for (const frame of client) {
      expect(decodeSignallingClientFrame(JSON.stringify(frame))).toEqual(frame)
      refuses(frame)
      refuses({ ...frame, ...base })
    }
  })

  it('refuses unknown frame types and a payload belonging to another type', () => {
    for (const t of [
      undefined,
      null,
      '',
      'rtc.restart',
      'rtc.binding',
      'RTC.OFFER',
      'rtc.offer ',
      'command',
    ])
      refuses({ ...frames['rtc.close'], t })
    for (const [t, frame] of Object.entries(frames))
      for (const [otherType, other] of Object.entries(frames)) {
        // Offer and answer share a payload shape; the coordinator orders them.
        const shape = (name: string) =>
          name === 'rtc.answer' ? 'rtc.offer' : name
        if (shape(t) !== shape(otherType)) refuses({ ...frame, p: other.p })
      }
  })

  it('requires an exact transport, sequence and envelope', () => {
    const frame = frames['rtc.close']
    for (const change of [
      { v: 2 },
      { v: '1' },
      { transport_id: undefined },
      { transport_id: 'transport' },
      { transport_id: transportId.toUpperCase() },
      { seq: undefined },
      { seq: -1 },
      { seq: 1.5 },
      { seq: '0' },
      { p: undefined },
      { p: null },
      { p: {} },
      { p: { reason: 'retry' } },
    ])
      refuses({ ...frame, ...change })
    expect(decode({ ...frame, seq: 255 }).seq).toBe(255)
  })

  it.each(['rtc.offer', 'rtc.answer'] as const)(
    'admits only one pinned, relay-free description in %s',
    (t) => {
      for (const bad of [
        '',
        'v=0\r\n',
        `a=fingerprint:sha-256 ${pin('AB')}\r\n`,
        `${sdp}a=fingerprint:sha-256 ${pin('CD')}\r\n`,
        `${sdp}a=candidate:1 1 udp 1 192.0.2.1 9 typ relay\r\n`,
        `${sdp}${'a'.repeat(7001 - sdp.length)}`,
      ])
        refuses({ ...base, t, p: { sdp: bad } })
    },
  )

  it('admits only direct, single-line ICE candidates and bounded media references', () => {
    const frame = frames['rtc.ice']
    const ice = (change: object) => ({
      ...frame,
      p: { ...frame.p, ...change },
    })
    for (const candidate of [
      '',
      hostCandidate,
      'candidate:2 1 UDP 1 198.51.100.2 9 typ srflx raddr 192.0.2.1 rport 9',
      'candidate:3 1 tcp 1 192.0.2.1 9 typ prflx',
    ])
      expect(decode(ice({ candidate })).p).toMatchObject({ candidate })
    for (const candidate of [
      'candidate:1 1 udp 1 192.0.2.1 9 typ relay raddr 192.0.2.2 rport 9',
      'candidate:1 1 udp 1 192.0.2.1 9 typ hostile',
      'candidate:1 1 udp 1 192.0.2.1 9',
      `a=${hostCandidate}`,
      `${hostCandidate}\n`,
      `${hostCandidate}\r`,
      `${hostCandidate} \0`,
      `${hostCandidate} ${'x'.repeat(2048)}`,
    ])
      refuses(ice({ candidate }))
    for (const change of [
      { sdpMid: undefined },
      { sdpMid: 'm'.repeat(257) },
      { sdpMLineIndex: undefined },
      { sdpMLineIndex: -1 },
      { sdpMLineIndex: 65536 },
      { sdpMLineIndex: 0.5 },
    ])
      refuses(ice(change))
  })

  it('refuses ambiguous, batched, non-text and over-budget wire input', () => {
    const wire = JSON.stringify(frames['rtc.close'])
    for (const input of [
      undefined,
      null,
      frames['rtc.close'],
      Buffer.from(wire),
      [wire],
    ])
      expect(() => decodeAuthenticatedSignallingFrame(input)).toThrow(
        'Invalid signalling frame',
      )
    // A repeated discriminator must not be resolved by "last one wins".
    expect(() =>
      decodeAuthenticatedSignallingFrame(
        wire.replace('"t":"rtc.close"', '"t":"rtc.offer","t":"rtc.close"'),
      ),
    ).toThrow('duplicate-key')
    for (const input of [`[${wire}]`, `${wire}${wire}`, `${wire},`, ''])
      expect(() => decodeAuthenticatedSignallingFrame(input), input).toThrow()
    // Padding is legal JSON, so only the budget can refuse the longer wire.
    expect(decodeAuthenticatedSignallingFrame(wire.padEnd(8192))).toEqual(
      frames['rtc.close'],
    )
    expect(() => decodeAuthenticatedSignallingFrame(wire.padEnd(8193))).toThrow(
      'Invalid signalling frame',
    )
    // Fewer than 8192 UTF-16 units but more than 8192 UTF-8 bytes.
    const multibyte = JSON.stringify({ ...base, x: 'é'.repeat(4096) })
    expect(multibyte.length).toBeLessThan(8192)
    expect(() => decodeAuthenticatedSignallingFrame(multibyte)).toThrow(
      'size-limit',
    )
  })
})
