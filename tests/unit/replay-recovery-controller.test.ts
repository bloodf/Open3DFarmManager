import { describe, expect, it } from 'vitest'
import {
  createReplayAttemptStore,
  replaySha256,
  type ReplayAttempt,
} from '../../apps/farm/app/utils/replay-attempt-store'
import {
  MAX_RECOVERY_REQUESTS_PER_SESSION,
  RECOVERY_DEADLINE_MS,
  createReplayRecoveryController,
  type RecoveryTransport,
  type VerifiedRecoveryControl,
} from '../../apps/farm/app/utils/replay-recovery-controller'
import { createRecoveryChannelTransport } from '../../apps/farm/app/utils/webrtc/replay-recovery-transport'
import { canonicalize } from '../../packages/farm-protocol/src/canonical'
import {
  decodeReplayRecoveryRequest,
  encodeReplayRecoveryReply,
} from '../../packages/farm-protocol/src/replay-recovery'

// Controlled IDB transaction boundary. Writes become visible only at commit.
function database() {
  let rows: unknown[] = []
  let abortAfterRequest = false
  const key = (value: unknown) =>
    (value as { prepared: ReplayAttempt }).prepared.attempt.cmd_id
  const factory = {
    open() {
      const request = {} as IDBOpenDBRequest
      const db = {
        close() {},
        transaction() {
          let draft = structuredClone(rows)
          let aborted = false
          const tx = {
            abort() {
              aborted = true
            },
            objectStore() {
              return {
                getAll() {
                  const read = {} as IDBRequest
                  queueMicrotask(() => {
                    Object.assign(read, { result: structuredClone(rows) })
                    read.onsuccess?.({} as Event)
                    if (aborted || abortAfterRequest) tx.onabort?.()
                    else {
                      rows = draft
                      tx.oncomplete?.()
                    }
                  })
                  return read
                },
                add(value: unknown) {
                  draft.push(structuredClone(value))
                },
                put(value: unknown) {
                  draft = draft.map((old) =>
                    key(old) === key(value) ? structuredClone(value) : old,
                  )
                },
                delete(id: string) {
                  draft = draft.filter((old) => key(old) !== id)
                },
              }
            },
            onabort: undefined as undefined | (() => void),
            oncomplete: undefined as undefined | (() => void),
          }
          return tx
        },
      }
      queueMicrotask(() => {
        Object.assign(request, { result: db })
        request.onsuccess?.({} as Event)
      })
      return request
    },
  } as unknown as IDBFactory
  return {
    factory,
    rows: () => structuredClone(rows),
    abort: () => {
      abortAfterRequest = true
    },
    corrupt: () => {
      rows = [{}]
    },
  }
}

const id = '11111111-1111-4111-8111-111111111111'
const cmdB = '22222222-2222-4222-8222-222222222222'
const transportId = '33333333-3333-4333-8333-333333333333'
const otherTransport = '44444444-4444-4444-8444-444444444444'
const inspectionId = '55555555-5555-4555-8555-555555555555'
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
function attemptFor(cmd: string, digest = 'b'.repeat(64)) {
  return {
    ...binding,
    command_origin: 'browser-v2' as const,
    cmd_id: cmd,
    action: 'start_library_print' as const,
    command_wire_sha256: digest,
  }
}
const attempt = attemptFor(id)
function preparedFor(cmd: string): ReplayAttempt {
  return {
    version: 1,
    context,
    attempt: attemptFor(cmd),
    itemId: id,
    versionId: id,
    sha256: 'c'.repeat(64),
    plate: null,
    contextCommitment: 'd'.repeat(64),
    createdAt: 10,
    originalOutcome: 'outcome-unknown',
  }
}
const unknownEvidence = {
  outcome: 'outcome-unknown',
  claimed_at: 10,
  finished_at: 20,
} as const
const receipt = {
  inspection_id: inspectionId,
  attempt,
  inspected_at: 30,
  declaration: 'printer-checked',
  original_outcome: 'outcome-unknown',
  hold: 'released',
} as const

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
    expires_at: 31000,
    view: 'library-dialog',
    ...overrides,
  }
}

function fakeTransport() {
  const listeners = new Set<(wire: unknown) => void>()
  const sent: string[] = []
  let seq = 0
  const transport: RecoveryTransport = {
    negotiated: () => true,
    transportId: () => transportId,
    nextSeq: () => ++seq,
    send: (wire) => {
      sent.push(wire)
    },
    onReply: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return {
    transport,
    sent,
    listeners,
    deliver: (wire: unknown) => listeners.forEach((listener) => listener(wire)),
    lastRequest: () => decodeReplayRecoveryRequest(sent.at(-1)),
  }
}

function fakeTimers() {
  const scheduled = new Map<number, () => void>()
  let next = 0
  return {
    timers: {
      set: (run: () => void) => {
        scheduled.set(++next, run)
        return next
      },
      clear: (handle: unknown) => scheduled.delete(handle as number),
    },
    fireAll: () => {
      for (const [handle, run] of [...scheduled]) {
        scheduled.delete(handle)
        run()
      }
    },
    size: () => scheduled.size,
  }
}

async function setup(
  options: {
    control?: VerifiedRecoveryControl | null
    rows?: string[]
  } = {},
) {
  const db = database()
  const store = createReplayAttemptStore(db.factory)
  for (const cmd of options.rows ?? [id])
    await store.persistReplayAttempt(preparedFor(cmd), 10)
  const net = fakeTransport()
  const clock = fakeTimers()
  const state = {
    control: options.control === undefined ? controlFor() : options.control,
    now: 2000,
  }
  let ids = 0
  const controller = createReplayRecoveryController({
    store,
    context,
    currentControl: () => state.control,
    transport: net.transport,
    now: () => state.now,
    requestId: () =>
      `66666666-6666-4666-8666-${String(++ids).padStart(12, '0')}`,
    timers: clock.timers,
  })
  return { db, store, net, clock, state, controller }
}

async function waitForSend(net: ReturnType<typeof fakeTransport>, count = 1) {
  for (let i = 0; i < 50 && net.sent.length < count; i++)
    await new Promise((resolve) => setTimeout(resolve, 0))
  expect(net.sent).toHaveLength(count)
}

function readReply(
  request: ReturnType<ReturnType<typeof fakeTransport>['lastRequest']>,
  result: unknown,
  overrides: Record<string, unknown> = {},
) {
  return encodeReplayRecoveryReply({
    v: 1,
    t: 'control.recovery-result',
    request_id: request.request_id,
    transport_id: request.transport_id,
    seq: request.seq,
    attempt: request.attempt,
    result,
    ...overrides,
  })
}

async function reload(db: ReturnType<typeof database>) {
  return createReplayAttemptStore(db.factory).loadReplayAttempts(context)
}

describe('inactive replay recovery controller', () => {
  it.each(['applied', 'not-sent', 'outcome-unknown'] as const)(
    'keeps a handoff blocked with historical %s evidence',
    async (outcome) => {
      const db = database()
      const store = createReplayAttemptStore(db.factory)
      const prepared: ReplayAttempt = {
        ...preparedFor(id),
        originalOutcome: 'pending',
        contextCommitment: await replaySha256(canonicalize(context)),
      }
      const { handle } = await store.prepareReplayHandoff(prepared, 10)
      const evidence = { outcome, claimed_at: 10, finished_at: 20 }
      await store.recordReplayEvidence(context, attempt, evidence)
      const originalTransportResult =
        outcome === 'outcome-unknown' ? { outcome, recordedAt: 21 } : null
      if (originalTransportResult)
        await store.recordOriginalTransportResult({
          context,
          attempt,
          handle,
          result: originalTransportResult,
        })

      const before = db.rows()
      const sent: string[] = []
      const channel = {
        readyState: 'open',
        send: (wire: string) => sent.push(wire),
        onmessage: null as ((event: { data: string }) => void) | null,
      }
      const transport = createRecoveryChannelTransport({
        channel: channel as unknown as RTCDataChannel,
        transportId: () => transportId,
        available: () => true,
      })
      const controller = createReplayRecoveryController({
        store,
        context,
        currentControl: () => controlFor(),
        transport,
        now: () => 2000,
        requestId: () => inspectionId,
      })
      const read = controller.resolvePending(id, 'user-read')
      channel.onmessage?.({
        data: encodeReplayRecoveryReply({
          v: 1,
          t: 'control.recovery-result',
          request_id: inspectionId,
          transport_id: transportId,
          seq: 0,
          attempt,
          result: {
            status: 'evidence',
            evidence: {
              ...evidence,
              outcome: outcome === 'not-sent' ? 'not-sent' : 'applied',
            },
            inspection: null,
          },
        }),
      })
      await expect(read).resolves.toEqual({ status: 'unavailable' })
      expect(sent).toEqual([])
      expect(controller.requestsSent).toBe(0)
      expect(db.rows()).toEqual(before)
      expect(await reload(db)).toMatchObject({
        status: 'available',
        records: [{ originalTransportResult, evidence, receipt: null }],
      })
      await expect(
        store.prepareReplayHandoff(
          { ...prepared, attempt: attemptFor(cmdB) },
          2001,
        ),
      ).rejects.toThrow('blocked')
    },
  )

  it('emits nothing and touches no store under the default unsupported negotiation', async () => {
    const calls: string[] = []
    const controller = createReplayRecoveryController({
      store: {
        loadReplayAttempts: async () => {
          calls.push('load')
          return { status: 'unavailable' }
        },
        recordReplayEvidence: async () => {
          calls.push('evidence')
        },
        recordReplayInspection: async () => {
          calls.push('inspection')
        },
      },
      context,
      currentControl: () => controlFor({ role: 'owner' }),
      now: () => 2000,
      requestId: () => id,
    })
    expect(await controller.read(id, 'user-read')).toEqual({
      status: 'refused',
      reason: 'unsupported',
    })
    expect(
      await controller.inspect(id, inspectionId, 'printer-checked'),
    ).toEqual({ status: 'refused', reason: 'unsupported' })
    expect(calls).toEqual([])
    expect(controller.requestsSent).toBe(0)
  })

  it('reads one exact attempt, commits evidence separately and keeps the original unknown and hold', async () => {
    const { db, net, controller } = await setup()
    const pending = controller.read(id, 'user-read')
    await waitForSend(net)
    const request = net.lastRequest()
    expect(request).toMatchObject({
      t: 'control.recovery-read',
      transport_id: transportId,
      seq: 1,
      attempt,
    })
    const reply = readReply(request, {
      status: 'evidence',
      evidence: unknownEvidence,
      inspection: null,
    })
    net.deliver(reply)
    net.deliver(reply)
    expect(await pending).toEqual({
      status: 'evidence',
      evidence: unknownEvidence,
      holdReleased: false,
    })
    const loaded = await reload(db)
    expect(loaded).toEqual({
      status: 'available',
      records: [
        { prepared: preparedFor(id), evidence: unknownEvidence, receipt: null },
      ],
    })
    expect(net.sent).toHaveLength(1)
    expect(controller.outstanding).toBe(false)
    expect(await controller.holdReleased(attempt)).toBe(false)
  })

  it('records terminal not-sent evidence without releasing the hold or sending anything else', async () => {
    const { db, net, controller } = await setup()
    const pending = controller.read(id, 'user-read')
    await waitForSend(net)
    const notSent = { outcome: 'not-sent', claimed_at: 10, finished_at: 15 }
    net.deliver(
      readReply(net.lastRequest(), {
        status: 'evidence',
        evidence: notSent,
        inspection: null,
      }),
    )
    expect(await pending).toEqual({
      status: 'evidence',
      evidence: notSent,
      holdReleased: false,
    })
    const loaded = await reload(db)
    expect(loaded.status === 'available' && loaded.records[0]).toMatchObject({
      prepared: { originalOutcome: 'outcome-unknown' },
      evidence: notSent,
      receipt: null,
    })
    expect(net.sent).toHaveLength(1)
  })

  it('applies a lost inspection receipt recovered by read only after it commits durably', async () => {
    const { db, net, controller } = await setup()
    const pending = controller.read(id, 'user-read')
    await waitForSend(net)
    net.deliver(
      readReply(net.lastRequest(), {
        status: 'evidence',
        evidence: unknownEvidence,
        inspection: receipt,
      }),
    )
    expect(await pending).toMatchObject({ holdReleased: true })
    const loaded = await reload(db)
    expect(loaded.status === 'available' && loaded.records[0]).toMatchObject({
      prepared: { originalOutcome: 'outcome-unknown' },
      receipt,
    })
    expect(await controller.holdReleased(attempt)).toBe(true)
    expect(await controller.holdReleased(attemptFor(cmdB))).toBe(false)
  })

  it('lets only fresh owner/admin clear_hold inspect, releasing only the exact attempt', async () => {
    for (const actions of [
      ['start_library_print'],
      ['start_library_print', 'clear_hold'],
    ] as const) {
      // An operator never inspects, even if a loosened issuer listed clear_hold.
      const operator = await setup({
        control: controlFor({ actions: [...actions] }),
      })
      expect(
        await operator.controller.inspect(id, inspectionId, 'printer-checked'),
      ).toEqual({ status: 'refused', reason: 'unauthorized' })
      expect(operator.net.sent).toHaveLength(0)
    }

    const { db, net, controller } = await setup({
      control: controlFor({ role: 'admin', actions: ['clear_hold'] }),
      rows: [id, cmdB],
    })
    const pending = controller.inspect(id, inspectionId, 'printer-checked')
    await waitForSend(net)
    const request = net.lastRequest()
    expect(request).toMatchObject({
      t: 'control.recovery-inspect',
      inspection_id: inspectionId,
      declaration: 'printer-checked',
      attempt,
    })
    // Earlier committed terminal-unknown evidence for the same attempt.
    const seeded = createReplayAttemptStore(db.factory)
    await seeded.recordReplayEvidence(context, attempt, unknownEvidence)
    net.deliver(
      encodeReplayRecoveryReply({
        v: 1,
        t: 'control.recovery-inspection-result',
        request_id: request.request_id,
        transport_id: request.transport_id,
        seq: request.seq,
        attempt,
        inspection_id: inspectionId,
        result: { status: 'recorded', receipt },
      }),
    )
    expect(await pending).toEqual({ status: 'recorded', holdReleased: true })
    expect(await controller.holdReleased(attempt)).toBe(true)
    expect(await controller.holdReleased(attemptFor(cmdB))).toBe(false)
    const loaded = await reload(db)
    expect(loaded.status === 'available' && loaded.records).toEqual([
      { prepared: preparedFor(id), evidence: unknownEvidence, receipt },
      { prepared: preparedFor(cmdB), evidence: null, receipt: null },
    ])
    expect(net.sent).toHaveLength(1)
  })

  it('keeps the hold when the receipt commit fails at the store boundary', async () => {
    const { db, net, controller } = await setup({
      control: controlFor({ role: 'owner', actions: ['clear_hold'] }),
    })
    const pending = controller.inspect(id, inspectionId, 'printer-checked')
    await waitForSend(net)
    const request = net.lastRequest()
    db.abort()
    net.deliver(
      encodeReplayRecoveryReply({
        v: 1,
        t: 'control.recovery-inspection-result',
        request_id: request.request_id,
        transport_id: request.transport_id,
        seq: request.seq,
        attempt,
        inspection_id: inspectionId,
        result: { status: 'recorded', receipt },
      }),
    )
    expect(await pending).toEqual({ status: 'commit-failed' })
    expect(db.rows()).toEqual([
      { prepared: preparedFor(id), evidence: null, receipt: null },
    ])
    expect(await controller.holdReleased(attempt)).toBe(false)
    expect(net.sent).toHaveLength(1)
  })

  it('refuses wrong principals, missing capability and stale views without emitting', async () => {
    for (const control of [
      controlFor({ account_id: cmdB }),
      controlFor({ browser_thumbprint: 'f'.repeat(42) + 'A' }),
      controlFor({ origin: 'https://other.example' }),
      controlFor({ printer_key: 'printer-2' }),
      controlFor({ transport_id: otherTransport }),
      controlFor({ actions: ['pause'] }),
      controlFor({ expires_at: 1500 }),
      null,
    ]) {
      const { net, controller } = await setup({ control })
      expect(await controller.read(id, 'user-read')).toEqual({
        status: 'refused',
        reason: 'unauthorized',
      })
      expect(net.sent).toHaveLength(0)
    }
    const { net, controller } = await setup()
    expect(await controller.read(cmdB, 'user-read')).toEqual({
      status: 'refused',
      reason: 'not-found',
    })
    expect(await controller.read(id, 'auto' as unknown as 'user-read')).toEqual(
      { status: 'refused', reason: 'unauthorized' },
    )
    expect(net.sent).toHaveLength(0)
  })

  it('aborts and drops the reply when role, capability, peer or view changes before the response', async () => {
    const { db, net, state, controller } = await setup({
      control: controlFor({ role: 'owner', actions: ['clear_hold'] }),
    })
    const pending = controller.inspect(id, inspectionId, 'printer-checked')
    await waitForSend(net)
    const request = net.lastRequest()
    state.control = controlFor({ role: 'operator' })
    net.deliver(
      encodeReplayRecoveryReply({
        v: 1,
        t: 'control.recovery-inspection-result',
        request_id: request.request_id,
        transport_id: request.transport_id,
        seq: request.seq,
        attempt,
        inspection_id: inspectionId,
        result: { status: 'recorded', receipt },
      }),
    )
    expect(await pending).toEqual({ status: 'aborted' })
    expect(db.rows()).toEqual([
      { prepared: preparedFor(id), evidence: null, receipt: null },
    ])

    const second = await setup()
    const read = second.controller.read(id, 'user-read')
    await waitForSend(second.net)
    second.state.now = 31000
    second.net.deliver(
      readReply(second.net.lastRequest(), {
        status: 'evidence',
        evidence: unknownEvidence,
        inspection: null,
      }),
    )
    expect(await read).toEqual({ status: 'aborted' })
    expect((second.db.rows()[0] as { evidence: unknown }).evidence).toBeNull()

    for (const change of [
      { connector_fingerprint: 'SHA256:' + 'g'.repeat(42) + 'A' },
      { view: 'other-dialog' },
      { issued_at: 1500 },
    ]) {
      const third = await setup()
      const next = third.controller.read(id, 'user-read')
      await waitForSend(third.net)
      third.state.control = controlFor(change)
      third.net.deliver(
        readReply(third.net.lastRequest(), {
          status: 'evidence',
          evidence: unknownEvidence,
          inspection: null,
        }),
      )
      expect(await next).toEqual({ status: 'aborted' })
      expect((third.db.rows()[0] as { evidence: unknown }).evidence).toBeNull()
    }
  })

  it('ignores replayed, foreign, oversized and malformed replies, then seals at the deadline without retry', async () => {
    const { db, net, clock, controller } = await setup()
    const pending = controller.read(id, 'user-read')
    await waitForSend(net)
    const request = net.lastRequest()
    const result = {
      status: 'evidence',
      evidence: unknownEvidence,
      inspection: null,
    }
    net.deliver(readReply(request, result, { request_id: cmdB }))
    net.deliver(readReply(request, result, { seq: request.seq + 1 }))
    net.deliver(readReply(request, result, { transport_id: otherTransport }))
    net.deliver(
      readReply(request, result, {
        attempt: attemptFor(id, 'f'.repeat(64)),
      }),
    )
    net.deliver(readReply(request, result, { attempt: attemptFor(cmdB) }))
    net.deliver('x'.repeat(4097))
    net.deliver('{"v":1')
    net.deliver({ not: 'a wire' })
    expect(controller.outstanding).toBe(true)
    expect(clock.size()).toBe(1)
    clock.fireAll()
    expect(await pending).toEqual({ status: 'deadline' })
    // A late exact reply after the deadline is sealed and changes nothing.
    net.deliver(readReply(request, result))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((db.rows()[0] as { evidence: unknown }).evidence).toBeNull()
    expect(net.sent).toHaveLength(1)
    expect(RECOVERY_DEADLINE_MS).toBe(5000)
  })

  it('cancels without inferring outcome, keeps one outstanding and bounds requests per session', async () => {
    const { db, net, controller } = await setup()
    const first = controller.read(id, 'user-read')
    await waitForSend(net)
    expect(await controller.read(id, 'user-read')).toEqual({
      status: 'refused',
      reason: 'busy',
    })
    const request = net.lastRequest()
    controller.cancel()
    expect(await first).toEqual({ status: 'cancelled' })
    net.deliver(
      readReply(request, {
        status: 'evidence',
        evidence: unknownEvidence,
        inspection: null,
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((db.rows()[0] as { evidence: unknown }).evidence).toBeNull()
    for (let i = 1; i < MAX_RECOVERY_REQUESTS_PER_SESSION; i++) {
      const next = controller.read(id, 'user-read')
      await waitForSend(net, i + 1)
      controller.cancel()
      expect(await next).toEqual({ status: 'cancelled' })
    }
    expect(await controller.read(id, 'user-read')).toEqual({
      status: 'refused',
      reason: 'session-limit',
    })
    expect(net.sent).toHaveLength(MAX_RECOVERY_REQUESTS_PER_SESSION)
  })

  it('aborts on context change during load and on disposal, dropping late facts', async () => {
    const { net, controller } = await setup()
    const loading = controller.read(id, 'user-read')
    controller.invalidate()
    expect(await loading).toEqual({ status: 'aborted' })
    expect(net.sent).toHaveLength(0)

    const pending = controller.read(id, 'user-read')
    await waitForSend(net)
    const request = net.lastRequest()
    controller.dispose()
    expect(await pending).toEqual({ status: 'aborted' })
    expect(net.listeners.size).toBe(0)
    net.deliver(
      readReply(request, {
        status: 'evidence',
        evidence: unknownEvidence,
        inspection: receipt,
      }),
    )
    expect(await controller.holdReleased(attempt)).toBe(false)
    expect(await controller.read(id, 'user-read')).toEqual({
      status: 'refused',
      reason: 'disposed',
    })
  })

  it('fails closed on unavailable storage and never sends', async () => {
    const { db, net, controller } = await setup()
    db.corrupt()
    expect(await controller.read(id, 'user-read')).toEqual({
      status: 'refused',
      reason: 'storage-unavailable',
    })
    expect(net.sent).toHaveLength(0)
  })
})
