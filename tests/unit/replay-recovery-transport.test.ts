import { describe, expect, it, vi } from 'vitest'
import {
  MAX_RECOVERY_REQUESTS_PER_SESSION,
  RECOVERY_DEADLINE_MS,
  createReplayRecoveryController,
  type VerifiedRecoveryControl,
} from '../../apps/farm/app/utils/replay-recovery-controller'
import type { createReplayAttemptStore } from '../../apps/farm/app/utils/replay-attempt-store'
import { createRecoveryChannelTransport } from '../../apps/farm/app/utils/webrtc/replay-recovery-transport'
import {
  MAX_REPLAY_RECOVERY_WIRE_BYTES,
  decodeReplayRecoveryRequest,
  encodeReplayRecoveryReply,
} from '../../packages/farm-protocol/src/replay-recovery'

type Store = Pick<
  ReturnType<typeof createReplayAttemptStore>,
  'loadReplayAttempts' | 'recordReplayEvidence' | 'recordReplayInspection'
>

const id = '11111111-1111-4111-8111-111111111111'
const transportId = '33333333-3333-4333-8333-333333333333'
const otherTransport = '44444444-4444-4444-8444-444444444444'
const context = {
  account_id: id,
  key_id: id,
  browser_thumbprint: 'a'.repeat(42) + 'A',
  origin: 'https://farm.example',
  farm_id: id,
  agent_id: id,
  assignment_id: id,
  printer_key: 'printer-1',
  epoch: 'session-1',
}
const { epoch: _epoch, ...binding } = context
function attemptFor(cmd: string) {
  return {
    ...binding,
    command_origin: 'browser-v2' as const,
    cmd_id: cmd,
    action: 'start_library_print' as const,
    command_wire_sha256: 'b'.repeat(64),
  }
}
function rowFor(cmd: string) {
  return {
    version: 1 as const,
    prepared: {
      version: 1 as const,
      context,
      attempt: attemptFor(cmd),
      itemId: id,
      versionId: id,
      sha256: 'c'.repeat(64),
      plate: null,
      contextCommitment: 'd'.repeat(64),
      createdAt: 10,
      originalOutcome: 'outcome-unknown' as const,
    },
    evidence: null,
    receipt: null,
  }
}
function controlFor(
  overrides: Partial<VerifiedRecoveryControl> = {},
): VerifiedRecoveryControl {
  return {
    ...binding,
    role: 'operator',
    actions: ['start_library_print'],
    transport_id: transportId,
    connector_fingerprint: 'SHA256:' + 'e'.repeat(42) + 'A',
    issued_at: 1000,
    expires_at: 31_000,
    view: 'library-dialog',
    ...overrides,
  }
}

/** Only the three store methods the controller uses, over plain rows. */
function fakeStore(rows: ReturnType<typeof rowFor>[]): Store {
  return {
    async loadReplayAttempts() {
      return { status: 'available' as const, records: rows }
    },
    async recordReplayEvidence(
      _context: unknown,
      attempt: { cmd_id: string },
      input: unknown,
    ) {
      const row = rows.find(
        (value) => value.prepared.attempt.cmd_id === attempt.cmd_id,
      )
      if (row) (row as { evidence: unknown }).evidence = input
    },
    async recordReplayInspection(
      _context: unknown,
      receipt: { attempt: { cmd_id: string } },
    ) {
      const row = rows.find(
        (value) => value.prepared.attempt.cmd_id === receipt.attempt.cmd_id,
      )
      if (row) (row as { receipt: unknown }).receipt = receipt
    },
  } as unknown as Store
}

function fakeChannel() {
  const sent: string[] = []
  let closes = 0
  const channel = {
    readyState: 'open' as RTCDataChannelState,
    send(wire: string) {
      sent.push(wire)
    },
    close() {
      closes++
      channel.readyState = 'closed'
    },
    onmessage: null as ((event: { data: unknown }) => void) | null,
    onclose: null as (() => void) | null,
    onerror: null as (() => void) | null,
  }
  return {
    channel: channel as unknown as RTCDataChannel,
    sent,
    closes: () => closes,
    emit: (data: unknown) => channel.onmessage?.({ data }),
    remoteClose: () => channel.onclose?.(),
    fail: () => channel.onerror?.(),
    setState: (state: RTCDataChannelState) => {
      channel.readyState = state
    },
  }
}

function fakeTimers() {
  const scheduled = new Map<number, { run: () => void; ms: number }>()
  let next = 0
  return {
    timers: {
      set: (run: () => void, ms: number) => {
        scheduled.set(++next, { run, ms })
        return next
      },
      clear: (handle: unknown) => scheduled.delete(handle as number),
    },
    fireAll: () => {
      for (const [handle, entry] of [...scheduled]) {
        scheduled.delete(handle)
        entry.run()
      }
    },
    lastDelay: () => [...scheduled.values()].at(-1)?.ms,
  }
}

function setup(rows: string[] = [id]) {
  const net = fakeChannel()
  const clock = fakeTimers()
  let available = true
  const transport = createRecoveryChannelTransport({
    channel: net.channel,
    transportId: () => transportId,
    available: () => available,
  })
  const controller = createReplayRecoveryController({
    store: fakeStore(rows.map(rowFor)),
    context,
    currentControl: () => controlFor(),
    transport,
    now: () => 2000,
    requestId: () =>
      `66666666-6666-4666-8666-${String(++requestIds).padStart(12, '0')}`,
    timers: clock.timers,
  })
  let requestIds = 0
  return {
    net,
    clock,
    controller,
    transport,
    setAvailable: (value: boolean) => {
      available = value
    },
    lastRequest: () => decodeReplayRecoveryRequest(net.sent.at(-1)),
  }
}

function replyFor(
  request: ReturnType<ReturnType<typeof setup>['lastRequest']>,
  overrides: Record<string, unknown> = {},
) {
  return encodeReplayRecoveryReply({
    v: 1,
    t: 'control.recovery-result',
    request_id: request.request_id,
    transport_id: request.transport_id,
    seq: request.seq,
    attempt: request.attempt,
    result: {
      status: 'evidence',
      evidence: { outcome: 'outcome-unknown', claimed_at: 10, finished_at: 20 },
      inspection: null,
    },
    ...overrides,
  })
}

async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

describe('recovery channel transport', () => {
  it('is negotiated only while the opted-in channel is open and available', () => {
    const net = fakeChannel()
    let available = true
    const transport = createRecoveryChannelTransport({
      channel: net.channel,
      transportId: () => transportId,
      available: () => available,
    })
    expect(transport.negotiated()).toBe(true)
    expect(transport.transportId()).toBe(transportId)
    available = false
    expect(transport.negotiated()).toBe(false)
    expect(() => transport.nextSeq()).toThrow()
    expect(() => transport.send('{}')).toThrow()
    available = true
    net.setState('connecting')
    expect(transport.negotiated()).toBe(false)
    net.setState('open')
    expect(transport.negotiated()).toBe(true)
  })

  it('owns only its sequence counter and refuses an oversized frame', () => {
    const net = fakeChannel()
    const transport = createRecoveryChannelTransport({
      channel: net.channel,
      transportId: () => transportId,
      available: () => true,
    })
    expect([
      transport.nextSeq(),
      transport.nextSeq(),
      transport.nextSeq(),
    ]).toEqual([0, 1, 2])
    transport.send('{"v":1}')
    expect(net.sent).toEqual(['{"v":1}'])
    expect(() =>
      transport.send('x'.repeat(MAX_REPLAY_RECOVERY_WIRE_BYTES + 1)),
    ).toThrow()
    expect(net.sent).toHaveLength(1)
  })

  it('ends only its own channel on close and on error, with no retry', () => {
    const net = fakeChannel()
    const transport = createRecoveryChannelTransport({
      channel: net.channel,
      transportId: () => transportId,
      available: () => true,
    })
    const listener = vi.fn()
    const detach = transport.onReply(listener)
    net.remoteClose()
    expect(transport.negotiated()).toBe(false)
    expect(() => transport.send('{"v":1}')).toThrow()
    expect(net.sent).toEqual([])
    net.emit('late')
    expect(listener).not.toHaveBeenCalled()
    detach()
    const failing = fakeChannel()
    const other = createRecoveryChannelTransport({
      channel: failing.channel,
      transportId: () => transportId,
      available: () => true,
    })
    failing.fail()
    expect(other.negotiated()).toBe(false)
    expect(failing.closes()).toBe(1)
  })

  it('delivers inbound frames to every listener and survives a throwing one', () => {
    const net = fakeChannel()
    const transport = createRecoveryChannelTransport({
      channel: net.channel,
      transportId: () => transportId,
      available: () => true,
    })
    const seen: unknown[] = []
    transport.onReply(() => {
      throw new Error('listener failure')
    })
    const detach = transport.onReply((wire) => seen.push(wire))
    net.emit('first')
    expect(seen).toEqual(['first'])
    detach()
    net.emit('second')
    expect(seen).toEqual(['first'])
  })
})

describe('recovery transport under the existing controller budgets', () => {
  it('reads one exact attempt over the channel and commits the reply', async () => {
    const f = setup()
    const running = f.controller.read(id, 'user-read')
    await settle()
    expect(f.net.sent).toHaveLength(1)
    const request = f.lastRequest()
    expect(request.transport_id).toBe(transportId)
    expect(request.seq).toBe(0)
    f.net.emit(replyFor(request))
    await expect(running).resolves.toMatchObject({ status: 'evidence' })
    expect(f.controller.requestsSent).toBe(1)
  })

  it('keeps one pending request, ignores a mismatched reply and honours the deadline', async () => {
    const f = setup()
    const running = f.controller.read(id, 'user-read')
    await settle()
    expect(await f.controller.read(id, 'user-read')).toEqual({
      status: 'refused',
      reason: 'busy',
    })
    expect(f.net.sent).toHaveLength(1)
    const request = f.lastRequest()
    f.net.emit(replyFor(request, { request_id: otherTransport }))
    f.net.emit(replyFor(request, { seq: request.seq + 1 }))
    f.net.emit('not json')
    expect(f.controller.outstanding).toBe(true)
    expect(f.clock.lastDelay()).toBe(RECOVERY_DEADLINE_MS)
    f.clock.fireAll()
    await expect(running).resolves.toEqual({ status: 'deadline' })
    // A late reply after the deadline never commits anything.
    f.net.emit(replyFor(request))
    await settle()
    expect(f.controller.requestsSent).toBe(1)
  })

  it('stops sending after the channel closes and never retries', async () => {
    const f = setup()
    const running = f.controller.read(id, 'user-read')
    await settle()
    f.net.remoteClose()
    await expect(f.controller.read(id, 'user-read')).resolves.toEqual({
      status: 'refused',
      reason: 'unsupported',
    })
    expect(f.net.sent).toHaveLength(1)
    f.clock.fireAll()
    await expect(running).resolves.toEqual({ status: 'deadline' })
    expect(f.net.sent).toHaveLength(1)
  })

  it('refuses an unnegotiated transport and a foreign transport id without sending', async () => {
    const f = setup()
    f.setAvailable(false)
    await expect(f.controller.read(id, 'user-read')).resolves.toEqual({
      status: 'refused',
      reason: 'unsupported',
    })
    expect(f.net.sent).toEqual([])
    const foreign = createRecoveryChannelTransport({
      channel: f.net.channel,
      transportId: () => otherTransport,
      available: () => true,
    })
    const controller = createReplayRecoveryController({
      store: fakeStore([rowFor(id)]),
      context,
      currentControl: () => controlFor(),
      transport: foreign,
      now: () => 2000,
      requestId: () => '66666666-6666-4666-8666-000000000099',
      timers: f.clock.timers,
    })
    await expect(controller.read(id, 'user-read')).resolves.toEqual({
      status: 'refused',
      reason: 'unauthorized',
    })
    expect(f.net.sent).toEqual([])
  })

  it('stops at the eight-request session budget', async () => {
    const cmds = Array.from(
      { length: MAX_RECOVERY_REQUESTS_PER_SESSION + 1 },
      (_unused, index) =>
        `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`,
    )
    const f = setup(cmds)
    for (const cmd of cmds.slice(0, MAX_RECOVERY_REQUESTS_PER_SESSION)) {
      const running = f.controller.read(cmd, 'user-read')
      await settle()
      f.net.emit(replyFor(f.lastRequest()))
      await expect(running).resolves.toMatchObject({ status: 'evidence' })
    }
    expect(f.net.sent).toHaveLength(MAX_RECOVERY_REQUESTS_PER_SESSION)
    await expect(
      f.controller.read(cmds[MAX_RECOVERY_REQUESTS_PER_SESSION]!, 'user-read'),
    ).resolves.toEqual({ status: 'refused', reason: 'session-limit' })
    expect(f.net.sent).toHaveLength(MAX_RECOVERY_REQUESTS_PER_SESSION)
  })

  it('detaches its listener on dispose', async () => {
    const f = setup()
    const running = f.controller.read(id, 'user-read')
    await settle()
    const request = f.lastRequest()
    f.controller.dispose()
    f.net.emit(replyFor(request))
    await expect(running).resolves.toEqual({ status: 'aborted' })
    await expect(f.controller.read(id, 'user-read')).resolves.toEqual({
      status: 'refused',
      reason: 'disposed',
    })
  })
})
