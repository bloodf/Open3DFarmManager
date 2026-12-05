import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  fixture,
  until,
  cleanup,
  Channel,
} from '../helpers/replay-recovery-provenance'
import {
  authenticatedRecoveryEvidence,
  prepareAuthenticatedRecoveryRead,
  verifyAuthenticatedRecoveryRead,
} from '../../apps/farm/app/utils/webrtc/pause-control-peer'
import { createRecoveryChannelTransport } from '../../apps/farm/app/utils/webrtc/replay-recovery-transport'
import { createReplayRecoveryController } from '../../apps/farm/app/utils/replay-recovery-controller'
import { createReplayAttemptStore } from '../../apps/farm/app/utils/replay-attempt-store'
import {
  decodeReplayRecoveryRequest,
  decodeReplayRecoveryReply,
  encodeReplayRecoveryRequest,
  encodeReplayRecoveryReply,
} from '../../packages/farm-protocol/src/replay-recovery'
import { RECOVERY_CHANNEL_LABEL } from '../../packages/farm-protocol/src/pause-channel'
describe('production peer authenticated recovery provenance', () => {
  it.each(['applied', 'not-sent'] as const)(
    'resolves only the local missing first result with fresh exact %s evidence',
    async (outcome) => {
      const f = await fixture()
      const pending = f.controller.resolvePending(f.attempt.cmd_id, 'user-read')
      await until(() => f.net.wires.length === 1)
      f.net.receive(
        f.reply(decodeReplayRecoveryRequest(f.net.wires[0]), outcome),
      )
      expect(await pending).toMatchObject({
        status: 'evidence',
        evidence: { outcome },
        holdReleased: false,
      })
      const loaded = await f.store.loadReplayAttempts(f.context)
      expect(loaded.status).toBe('available')
      if (loaded.status !== 'available')
        throw new Error('missing committed row')
      expect(loaded.records[0]).toMatchObject({
        originalTransportResult: null,
        version: 3,
        authorizedTerminalRecovery: { outcome },
        receipt: null,
      })
      expect(f.net.wires).toHaveLength(1)
      await expect(
        f.store.prepareReplayHandoff(
          { ...f.prepared, attempt: { ...f.attempt, cmd_id: randomUUID() } },
          f.clock.now,
        ),
      ).resolves.toHaveProperty('handle')
    },
  )
  it('does not authenticate an arbitrary injected channel or an unadmitted peer', async () => {
    const f = await fixture({ admit: false })
    const channel = new Channel(RECOVERY_CHANNEL_LABEL)
    const injected = createRecoveryChannelTransport({
      channel: channel as unknown as RTCDataChannel,
      transportId: () => f.authority.transport_id,
      available: () => true,
    })
    const request = f.request()
    expect(
      prepareAuthenticatedRecoveryRead(injected, request, f.authority),
    ).toBe(false)
    expect(
      verifyAuthenticatedRecoveryRead(
        injected,
        request,
        decodeReplayRecoveryReply(f.reply(request)),
        f.authority,
        () => f.authority,
      ),
    ).toBeNull()
    expect(
      prepareAuthenticatedRecoveryRead(f.transport, request, f.authority),
    ).toBe(false)
    expect(
      await f.controller.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'unavailable' })
    expect(f.net.wires).toHaveLength(0)
  })
  it.each([
    'expired',
    'revoked',
    'context',
    'digest',
    'stale',
    'reconnect',
  ] as const)('cannot produce verified proof after %s', async (change) => {
    const f = await fixture()
    const request = f.request()
    expect(
      prepareAuthenticatedRecoveryRead(f.transport, request, f.authority),
    ).toBe(true)
    await f.store.beginReplayRecovery(f.context, request)
    f.transport.send(encodeReplayRecoveryRequest(request))
    const reply = decodeReplayRecoveryReply(f.reply(request))
    if (change === 'expired') f.clock.now = f.authority.expires_at
    if (change === 'revoked') f.state.authority = null
    if (change === 'context')
      f.state.authority = { ...f.authority, assignment_id: randomUUID() }
    if (change === 'digest') reply.attempt.command_wire_sha256 = 'd'.repeat(64)
    if (change === 'stale') f.clock.now += 5000
    if (change === 'reconnect') f.peer.close()
    f.net.receive(encodeReplayRecoveryReply(reply))
    expect(
      verifyAuthenticatedRecoveryRead(
        f.transport,
        request,
        reply,
        f.authority,
        () => f.state.authority,
      ),
    ).toBeNull()
    const loaded = await f.store.loadReplayAttempts(f.context)
    if (loaded.status !== 'available') throw new Error('missing row')
    expect(loaded.records[0]).not.toHaveProperty('recoveryResult')
  })
  it('rejects a structurally valid outgoing capability for another binding', async () => {
    const f = await fixture({ wrongBinding: true })
    expect(
      await f.controller.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'unavailable' })
    expect(f.net.wires).toHaveLength(0)
  })
  it('a reply delivered on another channel cannot authenticate the peer request', async () => {
    const f = await fixture()
    const request = f.request()
    expect(
      prepareAuthenticatedRecoveryRead(f.transport, request, f.authority),
    ).toBe(true)
    await f.store.beginReplayRecovery(f.context, request)
    f.transport.send(encodeReplayRecoveryRequest(request))
    const other = new Channel(RECOVERY_CHANNEL_LABEL)
    const injected = createRecoveryChannelTransport({
      channel: other as unknown as RTCDataChannel,
      transportId: () => f.authority.transport_id,
      available: () => true,
    })
    other.receive(f.reply(request))
    const reply = decodeReplayRecoveryReply(f.reply(request))
    expect(
      verifyAuthenticatedRecoveryRead(
        f.transport,
        request,
        reply,
        f.authority,
        () => f.state.authority,
      ),
    ).toBeNull()
    expect(
      verifyAuthenticatedRecoveryRead(
        injected,
        request,
        reply,
        f.authority,
        () => f.state.authority,
      ),
    ).toBeNull()
  })
  it.each(['revoked', 'expired', 'generation', 'view'] as const)(
    'rejects an already minted proof when %s before persistence',
    async (change) => {
      const f = await fixture()
      const request = f.request()
      expect(
        prepareAuthenticatedRecoveryRead(f.transport, request, f.authority),
      ).toBe(true)
      await f.store.beginReplayRecovery(f.context, request)
      f.transport.send(encodeReplayRecoveryRequest(request))
      const wire = f.reply(request)
      f.net.receive(wire)
      const proof = verifyAuthenticatedRecoveryRead(
        f.transport,
        request,
        decodeReplayRecoveryReply(wire),
        f.authority,
        () => f.state.authority,
      )
      if (!proof) throw new Error('missing proof')
      if (change === 'revoked') f.state.authority = null
      if (change === 'expired') f.clock.now = f.authority.expires_at
      if (change === 'generation') f.peer.close()
      if (change === 'view') f.authority.view = 'other-view'
      await expect(
        f.store.recordReplayRecovery(f.context, f.attempt, proof, f.clock.now),
      ).rejects.toThrow()
      const loaded = await f.store.loadReplayAttempts(f.context)
      if (loaded.status !== 'available') throw new Error('missing row')
      expect(loaded.records[0]).not.toHaveProperty('recoveryResult')
    },
  )
  it('proofs are local, exact, fresh through commit and consumed once', async () => {
    const f = await fixture()
    const request = f.request()
    expect(
      prepareAuthenticatedRecoveryRead(f.transport, request, f.authority),
    ).toBe(true)
    await f.store.beginReplayRecovery(f.context, request)
    f.transport.send(encodeReplayRecoveryRequest(request))
    const wire = f.reply(request)
    f.net.receive(wire)
    const proof = verifyAuthenticatedRecoveryRead(
      f.transport,
      request,
      decodeReplayRecoveryReply(wire),
      f.authority,
      () => f.state.authority,
    )
    expect(proof).not.toBeNull()
    if (!proof) throw new Error('missing proof')
    expect(
      authenticatedRecoveryEvidence(
        proof,
        {
          ...f.attempt,
          command_wire_sha256: 'd'.repeat(64),
        },
        request,
      ),
    ).toBeNull()
    expect(
      prepareAuthenticatedRecoveryRead(f.transport, request, f.authority),
    ).toBe(false)
    await f.store.recordReplayRecovery(f.context, f.attempt, proof, f.clock.now)
    expect(authenticatedRecoveryEvidence(proof, f.attempt, request)).toBeNull()
    await expect(
      f.store.recordReplayRecovery(f.context, f.attempt, proof, f.clock.now),
    ).rejects.toThrow()
    expect(f.net.wires).toHaveLength(1)
  })
  it('does not send when the durable exact read barrier cannot commit', async () => {
    const f = await fixture()
    const begin = f.store.beginReplayRecovery
    vi.spyOn(f.store, 'beginReplayRecovery').mockImplementation(
      async (...args) => {
        f.db.abort()
        try {
          await begin(...args)
        } finally {
          f.db.resume()
        }
      },
    )
    expect(
      await f.controller.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'commit-failed' })
    expect(f.net.wires).toHaveLength(0)
    const loaded = await f.store.loadReplayAttempts(f.context)
    if (loaded.status !== 'available') throw new Error('missing row')
    expect(loaded.records[0]).not.toHaveProperty('recoveryRead')
    expect(loaded.records[0]).not.toHaveProperty('recoveryResult')
  })
  it('keeps an observed unknown held after a failed persistence transaction', async () => {
    const f = await fixture()
    const pending = f.controller.resolvePending(f.attempt.cmd_id, 'user-read')
    await until(() => f.net.wires.length === 1)
    f.db.abort()
    f.net.receive(
      f.reply(decodeReplayRecoveryRequest(f.net.wires[0]), 'outcome-unknown'),
    )
    expect(await pending).toEqual({ status: 'commit-failed' })
    f.db.resume()
    const reloadedController = createReplayRecoveryController({
      store: f.store,
      context: f.context,
      transport: f.transport,
      currentControl: () => f.state.authority,
      now: () => f.clock.now,
      requestId: randomUUID,
    })
    cleanup.push(async () => {
      reloadedController.dispose()
    })
    expect(
      await reloadedController.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'unavailable' })
    expect(
      await f.controller.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'unavailable' })
    expect(f.net.wires).toHaveLength(1)
    await expect(
      f.store.prepareReplayHandoff(
        { ...f.prepared, attempt: { ...f.attempt, cmd_id: randomUUID() } },
        f.clock.now,
      ),
    ).rejects.toThrow(/unresolved/)
  })
  it('authenticated unknown stays held and a later terminal read cannot resolve it', async () => {
    const f = await fixture()
    const pending = f.controller.resolvePending(f.attempt.cmd_id, 'user-read')
    await until(() => f.net.wires.length === 1)
    f.net.receive(
      f.reply(decodeReplayRecoveryRequest(f.net.wires[0]), 'outcome-unknown'),
    )
    expect(await pending).toMatchObject({
      status: 'evidence',
      evidence: { outcome: 'outcome-unknown' },
      holdReleased: false,
    })
    expect(
      await f.controller.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'unavailable' })
    expect(f.net.wires).toHaveLength(1)
    const loaded = await f.store.loadReplayAttempts(f.context)
    if (loaded.status !== 'available') throw new Error('missing row')
    expect(loaded.records[0]).toMatchObject({
      unknownEvidence: true,
      evidence: { outcome: 'outcome-unknown' },
    })
    expect(loaded.records[0]).not.toHaveProperty('recoveryResult')
    await expect(
      f.store.prepareReplayHandoff(
        { ...f.prepared, attempt: { ...f.attempt, cmd_id: randomUUID() } },
        f.clock.now,
      ),
    ).rejects.toThrow(/unresolved/)
  })
  it('requires the live exact proof to promote a barrier to the incoming v3 record', async () => {
    const f = await fixture()
    const request = f.request()
    const record = {
      outcome: 'applied' as const,
      attempt: f.attempt,
      context: f.context,
      request_id: request.request_id,
      transport_id: request.transport_id,
      seq: request.seq,
      recovered_at: f.clock.now,
    }
    await expect(
      f.store.recordAuthorizedTerminalRecovery(record, f.clock.now),
    ).rejects.toThrow()
    expect(
      prepareAuthenticatedRecoveryRead(f.transport, request, f.authority),
    ).toBe(true)
    await f.store.beginReplayRecovery(f.context, request)
    f.transport.send(encodeReplayRecoveryRequest(request))
    const wire = f.reply(request)
    f.net.receive(wire)
    const proof = verifyAuthenticatedRecoveryRead(
      f.transport,
      request,
      decodeReplayRecoveryReply(wire),
      f.authority,
      () => f.state.authority,
    )
    if (!proof) throw new Error('missing proof')
    const before = await f.store.loadReplayAttempts(f.context)
    for (const mismatch of [
      { outcome: 'not-sent' as const },
      { request_id: randomUUID() },
      { transport_id: randomUUID() },
      { seq: request.seq + 1 },
    ]) {
      await expect(
        f.store.recordAuthorizedTerminalRecovery(
          { ...record, ...mismatch },
          f.clock.now,
          proof,
        ),
      ).rejects.toThrow()
      expect(await f.store.loadReplayAttempts(f.context)).toEqual(before)
    }
    await f.store.recordAuthorizedTerminalRecovery(record, f.clock.now, proof)
    const loaded = await f.store.loadReplayAttempts(f.context)
    expect(loaded).toMatchObject({
      status: 'available',
      records: [
        {
          version: 3,
          originalTransportResult: null,
          authorizedTerminalRecovery: record,
        },
      ],
    })
    if (loaded.status !== 'available') throw new Error('missing row')
    expect(loaded.records[0]).not.toHaveProperty('recoveryRead')
    expect(loaded.records[0]).not.toHaveProperty('recoveryResult')
    expect(authenticatedRecoveryEvidence(proof, f.attempt, request)).toBeNull()
    await f.store.recordOriginalTransportResult({
      context: f.context,
      attempt: f.attempt,
      handle: f.handoff.handle,
      result: { outcome: 'outcome-unknown', recordedAt: f.clock.now + 1 },
    })
    const reloaded = createReplayAttemptStore(f.db.factory)
    expect(await reloaded.loadReplayAttempts(f.context)).toMatchObject({
      records: [
        {
          version: 3,
          originalTransportResult: { outcome: 'outcome-unknown' },
          authorizedTerminalRecovery: record,
        },
      ],
    })
    await expect(
      reloaded.prepareReplayHandoff(
        { ...f.prepared, attempt: { ...f.attempt, cmd_id: randomUUID() } },
        f.clock.now + 2,
      ),
    ).rejects.toThrow(/unresolved/)
    await reloaded.recordReplayEvidence(f.context, f.attempt, {
      outcome: 'outcome-unknown',
      claimed_at: f.clock.now - 90,
      finished_at: f.clock.now - 80,
    })
    await reloaded.recordReplayInspection(f.context, {
      inspection_id: randomUUID(),
      attempt: f.attempt,
      inspected_at: f.clock.now + 2,
      declaration: 'printer-checked',
      original_outcome: 'outcome-unknown',
      hold: 'released',
    })
    await expect(
      reloaded.prepareReplayHandoff(
        { ...f.prepared, attempt: { ...f.attempt, cmd_id: randomUUID() } },
        f.clock.now + 3,
      ),
    ).resolves.toHaveProperty('handle')
  })
  it('refuses an unknown command and a foreign account identically, without sending', async () => {
    const f = await fixture()
    const foreign = createReplayRecoveryController({
      store: f.store,
      context: { ...f.context, account_id: 'foreign-account' },
      transport: f.transport,
      currentControl: () => f.state.authority,
      now: () => f.clock.now,
      requestId: randomUUID,
    })
    cleanup.push(async () => {
      foreign.dispose()
    })
    const unknown = await f.controller.resolvePending(randomUUID(), 'user-read')
    expect(unknown).toEqual({ status: 'refused', reason: 'not-found' })
    expect(await foreign.resolvePending(f.attempt.cmd_id, 'user-read')).toEqual(
      unknown,
    )
    expect(f.net.wires).toHaveLength(0)
    expect(f.controller.requestsSent).toBe(0)
    expect(foreign.requestsSent).toBe(0)
    const loaded = await f.store.loadReplayAttempts(f.context)
    if (loaded.status !== 'available') throw new Error('missing row')
    expect(loaded.records[0]).not.toHaveProperty('recoveryRead')
  })
  it('keeps an attempt whose first transport result exists unavailable and unsent', async () => {
    const f = await fixture()
    await f.store.recordOriginalTransportResult({
      context: f.context,
      attempt: f.attempt,
      handle: f.handoff.handle,
      result: { outcome: 'applied', recordedAt: f.clock.now },
    })
    expect(
      await f.controller.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'unavailable' })
    expect(f.net.wires).toHaveLength(0)
    expect(f.controller.requestsSent).toBe(0)
    const loaded = await f.store.loadReplayAttempts(f.context)
    if (loaded.status !== 'available') throw new Error('missing row')
    expect(loaded.records[0]).toMatchObject({
      originalTransportResult: { outcome: 'applied' },
    })
    expect(loaded.records[0]).not.toHaveProperty('recoveryRead')
  })
  it.each(['expired', 'revoked'] as const)(
    'refuses a %s authority before any barrier, request or send',
    async (change) => {
      const f = await fixture()
      if (change === 'expired') f.clock.now = f.authority.expires_at
      if (change === 'revoked') f.state.authority = null
      expect(
        await f.controller.resolvePending(f.attempt.cmd_id, 'user-read'),
      ).toEqual({ status: 'refused', reason: 'unauthorized' })
      expect(f.net.wires).toHaveLength(0)
      expect(f.controller.requestsSent).toBe(0)
      const loaded = await f.store.loadReplayAttempts(f.context)
      if (loaded.status !== 'available') throw new Error('missing row')
      expect(loaded.records[0]).not.toHaveProperty('recoveryRead')
    },
  )
  it.each(['view', 'assignment', 'role'] as const)(
    'aborts without resolving when the current %s changes before the reply',
    async (change) => {
      const f = await fixture()
      const pending = f.controller.resolvePending(f.attempt.cmd_id, 'user-read')
      await until(() => f.net.wires.length === 1)
      if (change === 'view')
        f.state.authority = { ...f.authority, view: 'other-view' }
      if (change === 'assignment')
        f.state.authority = { ...f.authority, assignment_id: randomUUID() }
      if (change === 'role')
        f.state.authority = { ...f.authority, role: 'admin' }
      f.net.receive(
        f.reply(decodeReplayRecoveryRequest(f.net.wires[0]), 'applied'),
      )
      expect(await pending).toEqual({ status: 'aborted' })
      expect(f.net.wires).toHaveLength(1)
      expect(f.controller.requestsSent).toBe(1)
      const loaded = await f.store.loadReplayAttempts(f.context)
      if (loaded.status !== 'available') throw new Error('missing row')
      expect(loaded.records[0]).toMatchObject({ originalTransportResult: null })
      expect(loaded.records[0]).not.toHaveProperty('recoveryResult')
      await expect(
        f.store.prepareReplayHandoff(
          { ...f.prepared, attempt: { ...f.attempt, cmd_id: randomUUID() } },
          f.clock.now,
        ),
      ).rejects.toThrow(/unresolved/)
    },
  )
  it('refuses a read after disposal without touching the store or the channel', async () => {
    const f = await fixture()
    f.controller.dispose()
    expect(
      await f.controller.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'refused', reason: 'disposed' })
    expect(f.net.wires).toHaveLength(0)
    expect(f.controller.requestsSent).toBe(0)
  })
  it('keeps an original unknown inspection-only without sending a recovery read', async () => {
    const f = await fixture()
    await f.store.recordOriginalTransportResult({
      context: f.context,
      attempt: f.attempt,
      handle: f.handoff.handle,
      result: { outcome: 'outcome-unknown', recordedAt: f.clock.now },
    })
    expect(
      await f.controller.resolvePending(f.attempt.cmd_id, 'user-read'),
    ).toEqual({ status: 'unavailable' })
    expect(f.net.wires).toHaveLength(0)
    await expect(
      f.store.prepareReplayHandoff(
        { ...f.prepared, attempt: { ...f.attempt, cmd_id: randomUUID() } },
        f.clock.now,
      ),
    ).rejects.toThrow(/unresolved/)
  })
  it.each(['revoked', 'expired', 'view'] as const)(
    'rejects %s authority during the awaited terminal store operation',
    async (change) => {
      const f = await fixture()
      const record = f.store.recordAuthorizedTerminalRecovery
      vi.spyOn(f.store, 'recordAuthorizedTerminalRecovery').mockImplementation(
        async (...args) => {
          await Promise.resolve()
          if (change === 'revoked') f.state.authority = null
          if (change === 'expired') f.clock.now = f.authority.expires_at
          if (change === 'view')
            f.state.authority = { ...f.authority, view: 'other-view' }
          await record(...args)
        },
      )
      const pending = f.controller.resolvePending(f.attempt.cmd_id, 'user-read')
      await until(() => f.net.wires.length === 1)
      f.net.receive(
        f.reply(decodeReplayRecoveryRequest(f.net.wires[0]), 'applied'),
      )
      expect(await pending).toEqual({ status: 'commit-failed' })
      expect(f.net.wires).toHaveLength(1)
      const loaded = await f.store.loadReplayAttempts(f.context)
      expect(loaded).toMatchObject({
        records: [{ originalTransportResult: null, receipt: null }],
      })
      if (loaded.status !== 'available') throw new Error('missing row')
      expect(loaded.records[0]).not.toHaveProperty('authorizedTerminalRecovery')
      await expect(
        f.store.prepareReplayHandoff(
          { ...f.prepared, attempt: { ...f.attempt, cmd_id: randomUUID() } },
          f.clock.now,
        ),
      ).rejects.toThrow(/unresolved/)
    },
  )
  it('refuses terminal recovery when the original unknown arrives during the store await', async () => {
    const f = await fixture()
    const record = f.store.recordAuthorizedTerminalRecovery
    vi.spyOn(f.store, 'recordAuthorizedTerminalRecovery').mockImplementation(
      async (...args) => {
        await f.store.recordOriginalTransportResult({
          context: f.context,
          attempt: f.attempt,
          handle: f.handoff.handle,
          result: { outcome: 'outcome-unknown', recordedAt: f.clock.now },
        })
        await record(...args)
      },
    )
    const pending = f.controller.resolvePending(f.attempt.cmd_id, 'user-read')
    await until(() => f.net.wires.length === 1)
    f.net.receive(
      f.reply(decodeReplayRecoveryRequest(f.net.wires[0]), 'applied'),
    )
    expect(await pending).toEqual({ status: 'commit-failed' })
    const loaded = await f.store.loadReplayAttempts(f.context)
    expect(loaded).toMatchObject({
      records: [
        {
          originalTransportResult: { outcome: 'outcome-unknown' },
          receipt: null,
        },
      ],
    })
    if (loaded.status !== 'available') throw new Error('missing row')
    expect(loaded.records[0]).not.toHaveProperty('authorizedTerminalRecovery')
    expect(f.net.wires).toHaveLength(1)
    await expect(
      f.store.prepareReplayHandoff(
        { ...f.prepared, attempt: { ...f.attempt, cmd_id: randomUUID() } },
        f.clock.now,
      ),
    ).rejects.toThrow(/unresolved/)
  })

  it('rechecks the original result after the terminal transaction completes', async () => {
    const f = await fixture()
    const record = f.store.recordAuthorizedTerminalRecovery
    vi.spyOn(f.store, 'recordAuthorizedTerminalRecovery').mockImplementation(
      async (...args) => {
        await record(...args)
        await f.store.recordOriginalTransportResult({
          context: f.context,
          attempt: f.attempt,
          handle: f.handoff.handle,
          result: { outcome: 'outcome-unknown', recordedAt: f.clock.now },
        })
      },
    )
    const pending = f.controller.resolvePending(f.attempt.cmd_id, 'user-read')
    await until(() => f.net.wires.length === 1)
    f.net.receive(
      f.reply(decodeReplayRecoveryRequest(f.net.wires[0]), 'applied'),
    )
    expect(await pending).toEqual({ status: 'aborted' })
    expect(f.net.wires).toHaveLength(1)
    expect(await f.store.loadReplayAttempts(f.context)).toMatchObject({
      records: [
        {
          originalTransportResult: { outcome: 'outcome-unknown' },
          receipt: null,
        },
      ],
    })
    await expect(
      f.store.prepareReplayHandoff(
        { ...f.prepared, attempt: { ...f.attempt, cmd_id: randomUUID() } },
        f.clock.now,
      ),
    ).rejects.toThrow(/unresolved/)
  })
})
