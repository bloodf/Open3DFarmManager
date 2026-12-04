// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import {
  CommandAck,
  StatusMessage,
  parseStatusMessageTolerant,
} from '../../packages/farm-protocol/src/channel.ts'
import { SignedCommand } from '../../packages/farm-protocol/src/command.ts'

/** A printer entry as a status frame carries it: identity plus a live state. */
const printer = {
  printerKey: 'printer-a',
  state: 'idle' as const,
  observedAt: 1,
  progress: 0,
}
const snapshot = { t: 'snapshot' as const, seq: 1, printers: [printer] }
const acknowledgement = {
  t: 'ack' as const,
  cmd_id: 'aaaaaaaa-0000-4000-8000-000000000001',
  ok: true,
}
/** A control frame the command channel really accepts, not a loose impostor. */
const controlFrame = {
  v: 1 as const,
  cmd_id: 'aaaaaaaa-0000-4000-8000-000000000002',
  farm_id: 'aaaaaaaa-0000-4000-8000-000000000003',
  agent_id: 'aaaaaaaa-0000-4000-8000-000000000004',
  printer_id: 'aaaaaaaa-0000-4000-8000-000000000005',
  user_id: 'aaaaaaaa-0000-4000-8000-000000000006',
  key_id: 'aaaaaaaa-0000-4000-8000-000000000007',
  session_id: 'aaaaaaaa-0000-4000-8000-000000000008',
  action: 'pause' as const,
  args: {},
  issued_at: 1000,
  expires_at: 2000,
  nonce: `${'A'.repeat(21)}Q`,
  sig: `${'A'.repeat(85)}Q`,
}
/** An inventory that breaks a size bound rather than an unknown key. */
const oversizedInventory = {
  observedAt: 1,
  stale: false,
  total: 10_001,
  spools: [],
}

/**
 * Pure in-process stand-in for the status data channel. It classifies a frame
 * the way the readers do, with no RTC peer, transport or runtime service.
 */
type ChannelDispatch = 'status' | 'ack' | 'refused'
function deliverToChannel(frame: unknown): ChannelDispatch {
  if (StatusMessage.safeParse(frame).success) return 'status'
  if (CommandAck.safeParse(frame).success) return 'ack'
  return 'refused'
}

describe('protocol channel kind separation', () => {
  it('reads a snapshot on the status channel and an acknowledgement on its own', () => {
    expect(deliverToChannel(snapshot)).toBe('status')
    expect(deliverToChannel(acknowledgement)).toBe('ack')
  })
  it('never lets a snapshot pass as an acknowledgement or the reverse', () => {
    expect(CommandAck.safeParse(snapshot).success).toBe(false)
    expect(StatusMessage.safeParse(acknowledgement).success).toBe(false)
  })
  it('refuses a control frame on the status channel', () => {
    expect(SignedCommand.safeParse(controlFrame).success).toBe(true)
    expect(deliverToChannel(controlFrame)).toBe('refused')
    expect(StatusMessage.safeParse(controlFrame).success).toBe(false)
    expect(CommandAck.safeParse(controlFrame).success).toBe(false)
  })
  it.each(['ack', 'command', 'connector-heartbeat', 'snapshot '])(
    'refuses a frame that claims the %s channel kind',
    (kind) => {
      expect(StatusMessage.safeParse({ ...snapshot, t: kind }).success).toBe(
        false,
      )
      expect(deliverToChannel({ ...snapshot, t: kind })).toBe('refused')
    },
  )
  it('refuses a frame that carries no channel kind at all', () => {
    const { t: _kind, ...withoutKind } = snapshot
    expect(StatusMessage.safeParse(withoutKind).success).toBe(false)
  })
})

describe('status frame authority boundary', () => {
  it.each([
    ['cmd_id', 'aaaaaaaa-0000-4000-8000-000000000009'],
    ['action', 'pause'],
    ['farm_id', 'aaaaaaaa-0000-4000-8000-00000000000a'],
    ['assignment_id', 'aaaaaaaa-0000-4000-8000-00000000000b'],
    ['agent_id', 'aaaaaaaa-0000-4000-8000-00000000000c'],
    ['user_id', 'aaaaaaaa-0000-4000-8000-00000000000d'],
  ])(
    'refuses a status frame that carries the %s control field',
    (key, value) => {
      expect(
        StatusMessage.safeParse({ ...snapshot, [key]: value }).success,
      ).toBe(false)
    },
  )
  it('refuses a frame carrying a prototype key and leaves the prototype clean', () => {
    const frame = JSON.parse(
      '{"t":"snapshot","seq":1,"printers":[],"__proto__":{"polluted":true}}',
    )
    // The same key next to a broken inventory, so the tolerant path spreads
    // the frame instead of refusing it outright.
    const frameWithInventory = JSON.parse(
      '{"t":"snapshot","seq":1,"printers":[],"inventory":{"observedAt":1,"stale":false,"total":10001,"spools":[]},"__proto__":{"polluted":true}}',
    )
    expect(StatusMessage.safeParse(frame).success).toBe(false)
    expect(parseStatusMessageTolerant(frameWithInventory).success).toBe(false)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
  it('refuses a malformed printer entry instead of dispatching a partial identity', () => {
    expect(
      StatusMessage.safeParse({
        ...snapshot,
        printers: [{ ...printer, rogue: true }],
      }).success,
    ).toBe(false)
    expect(
      StatusMessage.safeParse({
        ...snapshot,
        printers: [{ state: 'idle', observedAt: 1, progress: 0 }],
      }).success,
    ).toBe(false)
    expect(
      StatusMessage.safeParse({
        ...snapshot,
        printers: [{ ...printer, printerKey: '' }],
      }).success,
    ).toBe(false)
  })
})

describe('status frame metadata bounds', () => {
  it('bounds the reported Connector version', () => {
    expect(
      StatusMessage.safeParse({
        ...snapshot,
        connectorVersion: 'v'.repeat(128),
      }).success,
    ).toBe(true)
    expect(
      StatusMessage.safeParse({
        ...snapshot,
        connectorVersion: 'v'.repeat(129),
      }).success,
    ).toBe(false)
    expect(
      StatusMessage.safeParse({ ...snapshot, connectorVersion: '' }).success,
    ).toBe(false)
    expect(
      StatusMessage.safeParse({ ...snapshot, connectorVersion: 1 }).success,
    ).toBe(false)
  })
  it('bounds the reported protocol revision', () => {
    expect(
      StatusMessage.safeParse({ ...snapshot, protocolRevision: 0 }).success,
    ).toBe(true)
    expect(
      StatusMessage.safeParse({
        ...snapshot,
        protocolRevision: Number.MAX_SAFE_INTEGER,
      }).success,
    ).toBe(true)
    for (const revision of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 2,
      '1',
      null,
    ])
      expect(
        StatusMessage.safeParse({ ...snapshot, protocolRevision: revision })
          .success,
      ).toBe(false)
  })
  it('accepts only the status channel scope', () => {
    for (const scope of ['loopback', 'lan'])
      expect(
        StatusMessage.safeParse({ ...snapshot, rtcScope: scope }).success,
      ).toBe(true)
    // The link-health channel also reports "disabled"; the status frame must
    // not carry a scope it never owns.
    for (const scope of ['disabled', 'LAN', '', 1, null])
      expect(
        StatusMessage.safeParse({ ...snapshot, rtcScope: scope }).success,
      ).toBe(false)
  })
  it('accepts only the degraded storage marker', () => {
    expect(
      StatusMessage.safeParse({ ...snapshot, storage: 'degraded' }).success,
    ).toBe(true)
    // The heartbeat vocabulary is "ok" or "healthy"; the status frame owns
    // neither and must refuse them.
    for (const storage of ['ok', 'healthy', '', 1, null])
      expect(StatusMessage.safeParse({ ...snapshot, storage }).success).toBe(
        false,
      )
  })
})

describe('status frame size bounds', () => {
  const frameWith = (count: number) => ({
    ...snapshot,
    printers: Array.from({ length: count }, (_, index) => ({
      ...printer,
      printerKey: `printer-${index}`,
    })),
  })
  it('accepts a full printer set and refuses one printer more', () => {
    expect(StatusMessage.safeParse(frameWith(100)).success).toBe(true)
    expect(StatusMessage.safeParse(frameWith(101)).success).toBe(false)
  })
  it('bounds the frame sequence number', () => {
    expect(StatusMessage.safeParse({ ...snapshot, seq: 0 }).success).toBe(true)
    for (const seq of [-1, 1.5, Number.NaN, '1', null])
      expect(StatusMessage.safeParse({ ...snapshot, seq }).success).toBe(false)
  })
  it('bounds the acknowledgement reason', () => {
    expect(
      CommandAck.safeParse({
        ...acknowledgement,
        ok: false,
        error: 'e'.repeat(256),
      }).success,
    ).toBe(true)
    expect(
      CommandAck.safeParse({
        ...acknowledgement,
        ok: false,
        error: 'e'.repeat(257),
      }).success,
    ).toBe(false)
  })
})

describe('acknowledgement channel bounds', () => {
  it('requires a command identity and a boolean outcome', () => {
    expect(
      CommandAck.safeParse({ ...acknowledgement, cmd_id: 'not-a-uuid' })
        .success,
    ).toBe(false)
    expect(
      CommandAck.safeParse({ ...acknowledgement, ok: 'true' }).success,
    ).toBe(false)
    expect(
      CommandAck.safeParse({ t: 'ack', cmd_id: acknowledgement.cmd_id })
        .success,
    ).toBe(false)
  })
  it('refuses a status payload riding on the acknowledgement channel', () => {
    expect(
      CommandAck.safeParse({ ...acknowledgement, printers: [printer] }).success,
    ).toBe(false)
    expect(
      CommandAck.safeParse({ ...acknowledgement, extra: true }).success,
    ).toBe(false)
  })
})

describe('tolerant receive-side parsing', () => {
  it.each([null, undefined, 'snapshot', 42, true, [], [printer]])(
    'refuses the non-object frame %j',
    (frame) => {
      expect(parseStatusMessageTolerant(frame).success).toBe(false)
    },
  )
  it('drops the invalid inventory and keeps the printer identity', () => {
    const parsed = parseStatusMessageTolerant({
      ...snapshot,
      inventory: oversizedInventory,
    })
    expect(parsed.success).toBe(true)
    if (!parsed.success)
      throw Error('inventory tolerance must recover the frame')
    expect('inventory' in parsed.data).toBe(false)
    expect(parsed.data.printers).toEqual([printer])
  })
  it('keeps refusing a frame that exceeds the printer bound', () => {
    const printers = Array.from({ length: 101 }, (_, index) => ({
      ...printer,
      printerKey: `printer-${index}`,
    }))
    expect(
      parseStatusMessageTolerant({
        ...snapshot,
        printers,
        inventory: oversizedInventory,
      }).success,
    ).toBe(false)
  })
  it('keeps refusing a frame of another channel kind', () => {
    expect(
      parseStatusMessageTolerant({
        ...snapshot,
        t: 'ack',
        inventory: oversizedInventory,
      }).success,
    ).toBe(false)
  })
  it('reports the original defect, not only the dropped inventory', () => {
    const parsed = parseStatusMessageTolerant({
      ...snapshot,
      seq: -1,
      inventory: oversizedInventory,
    })
    expect(parsed.success).toBe(false)
    if (parsed.success) return
    const paths = parsed.error.issues.map((issue) => issue.path.join('.'))
    expect(paths.some((path) => path.startsWith('seq'))).toBe(true)
    expect(paths.some((path) => path.startsWith('inventory'))).toBe(true)
  })
})
