import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { IntegrationAuditService } from '../../apps/farm/server/services/integration-audit.ts'
import type { IntegrationAuditEntry } from '../../apps/farm/server/services/integration-audit.ts'
import {
  IntegrationDeliveryService,
  type DeliveryErrorSite,
  type EnvelopeInbox,
  type EnvelopeRecord,
  type EnvelopeStatus,
  type IntegrationDeliveryStore,
  type IssueEnvelope,
} from '../../apps/farm/server/services/integration-delivery.ts'
import {
  decodeApiEnvelopeFrame,
  encodeApiEnvelopeFrame,
  encodeApiEnvelopeResultFrame,
  verifyApiEnvelope,
} from '../../packages/farm-protocol/src/api-envelope.ts'

const NOW = 1_800_000_000_000
const TTL = 30_000
const APP = '11111111-1111-4111-8111-111111111111'
const GRANT = '22222222-2222-4222-8222-222222222222'
const FARM = '33333333-3333-4333-8333-333333333333'
const AGENT = '44444444-4444-4444-8444-444444444444'
const ASSIGNMENT = '55555555-5555-4555-8555-555555555555'
const OTHER = '66666666-6666-4666-8666-666666666666'

const pause: IssueEnvelope['command'] = {
  kind: 'action',
  action: { action: 'pause', args: {} },
}
const replay: IssueEnvelope['command'] = {
  kind: 'action',
  action: {
    action: 'start_library_print',
    args: {
      sha256: 'ab'.repeat(32),
      versionId: OTHER,
      filename: 'part.pm7m',
      profile: 'anycubic:photon-mono-m7',
      plate: 1,
    },
  },
}

type Write = Parameters<EnvelopeInbox['sendToAgentInbox']>
type StoreFault = (to: EnvelopeStatus) => boolean

/** The delivery store contract in memory; no database, socket or network. */
async function fixture() {
  const keys = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const rows = new Map<string, EnvelopeRecord>()
  const clock = { now: NOW }
  const faults: { transition?: StoreFault | undefined; list?: boolean } = {}
  /** What a damaged claim returns instead of the stored row. */
  const claimed: { patch: Partial<EnvelopeRecord> } = { patch: {} }
  const update = (row: EnvelopeRecord, patch: Partial<EnvelopeRecord>) => {
    const next = { ...row, ...patch, updatedAt: clock.now }
    rows.set(row.cmdId, next)
    return next
  }
  const store: IntegrationDeliveryStore = {
    async insert(envelope, now) {
      const existing = [...rows.values()].find(
        (row) =>
          row.kind === envelope.kind && row.resourceId === envelope.resourceId,
      )
      if (existing) return { kind: 'existing', record: existing }
      const record: EnvelopeRecord = {
        ...envelope,
        status: 'pending',
        refusalCode: null,
        resultDetail: null,
        historyEntryId: null,
        createdAt: now,
        updatedAt: now,
      }
      rows.set(record.cmdId, record)
      return { kind: 'created', record }
    },
    async get(cmdId) {
      return rows.get(cmdId) ?? null
    },
    async listPending(farmId, agentId, now, limit) {
      if (faults.list) {
        faults.list = false
        throw new Error('store down')
      }
      return [...rows.values()]
        .filter(
          (row) =>
            row.farmId === farmId &&
            row.agentId === agentId &&
            row.status === 'pending' &&
            row.expiresAt > now,
        )
        .slice(0, limit)
    },
    async claim(cmdId, now) {
      const row = rows.get(cmdId)
      if (!row || row.status !== 'pending' || row.expiresAt <= now) return null
      return { ...update(row, { status: 'sending' }), ...claimed.patch }
    },
    async settleUnclaimable(cmdId, now) {
      const row = rows.get(cmdId)
      if (!row || row.status !== 'pending' || row.expiresAt > now) return null
      return update(row, { status: 'expired' })
    },
    async transition(cmdId, from, to, _now, result) {
      if (faults.transition?.(to)) throw new Error('store down')
      const row = rows.get(cmdId)
      if (!row || !from.includes(row.status)) return null
      return update(row, {
        status: to,
        refusalCode: result?.refusalCode ?? row.refusalCode,
        resultDetail: result?.detail ?? row.resultDetail,
      })
    },
    async sweep(now, limit) {
      return [...rows.values()]
        .filter(
          (row) =>
            row.expiresAt <= now &&
            ['pending', 'sending', 'sent'].includes(row.status),
        )
        .slice(0, limit)
        .map((row) =>
          update(row, {
            status: row.status === 'pending' ? 'expired' : 'outcome-unknown',
          }),
        )
    },
  }
  /** Every call to the inbox, including the ones that wrote nothing or threw. */
  const writes: Write[] = []
  const inbox: { send: () => 'sent' | 'no-inbox' } = { send: () => 'sent' }
  const audits: IntegrationAuditEntry[] = []
  const errors: DeliveryErrorSite[] = []
  const service = new IntegrationDeliveryService({
    store,
    inbox: {
      sendToAgentInbox: (...call) => {
        writes.push(call)
        return inbox.send()
      },
    },
    audit: new IntegrationAuditService(
      {
        append: async (input) => {
          const entry = { ...input, id: randomUUID() }
          audits.push(entry)
          return entry
        },
        listForOwner: async () => audits,
      },
      () => clock.now,
    ),
    signer: { kid: 'test', signingKey: keys.privateKey },
    now: () => clock.now,
    onError: (site) => errors.push(site),
  })
  const issue = async (command: IssueEnvelope['command'] = pause) => {
    const result = await service.issue({
      appId: APP,
      grantId: GRANT,
      farmId: FARM,
      agentId: AGENT,
      printerAssignmentId: ASSIGNMENT,
      resourceId: randomUUID(),
      ttlMs: TTL,
      command,
    })
    if (!result.ok) throw new Error('expected a signed envelope')
    return result.record
  }
  const report = (
    cmdId: string,
    outcome: 'delivered' | 'completed' | 'refused',
    farmId = FARM,
    agentId = AGENT,
  ) =>
    service.recordResult(
      farmId,
      agentId,
      encodeApiEnvelopeResultFrame({
        v: 1,
        t: 'api-envelope.result',
        cmd_id: cmdId,
        outcome,
        ...(outcome === 'refused' ? { refusal_code: 'expired' } : {}),
        at: clock.now,
      }),
    )
  const status = (cmdId: string) => rows.get(cmdId)?.status
  return {
    keys,
    rows,
    clock,
    faults,
    claimed,
    inbox,
    writes,
    audits,
    errors,
    service,
    issue,
    report,
    status,
  }
}

describe('expired envelope delivery', () => {
  it('is refused from the exact expiry instant, with one system audit', async () => {
    const f = await fixture()
    const record = await f.issue()
    const { envelope } = decodeApiEnvelopeFrame(record.wire)
    expect(envelope.expires_at).toBe(NOW + TTL)
    const verdict = (now: number) =>
      verifyApiEnvelope(envelope, f.keys.publicKey, {
        farmId: FARM,
        agentId: AGENT,
        now,
      })
    expect((await verdict(NOW + TTL - 1)).ok).toBe(true)
    expect(await verdict(NOW + TTL)).toEqual({ ok: false, reason: 'expired' })

    f.clock.now = NOW + TTL
    expect(await f.service.deliver(record.cmdId)).toBe('expired')
    expect(await f.service.deliver(record.cmdId)).toBe('expired')
    expect(f.writes).toEqual([])
    expect(f.audits).toMatchObject([
      { actorKind: 'system', actorId: null, outcome: 'failed' },
    ])
  })

  it('is not written when the inbox returns only after expiry', async () => {
    const f = await fixture()
    const record = await f.issue()
    f.inbox.send = () => 'no-inbox'
    expect(await f.service.deliver(record.cmdId)).toBe('no-inbox')
    expect(f.status(record.cmdId)).toBe('pending')

    f.inbox.send = () => 'sent'
    f.clock.now = record.expiresAt
    expect(await f.service.deliverPending(FARM, AGENT)).toEqual([])
    expect(await f.service.deliver(record.cmdId)).toBe('expired')
    // Only the attempt that found no inbox ever reached it.
    expect(f.writes).toHaveLength(1)
  })

  it('never writes an unknown command', async () => {
    const f = await fixture()
    expect(await f.service.deliver(randomUUID())).toBe('rejected')
    expect(f.writes).toEqual([])
    expect(f.audits).toEqual([])
  })
})

describe('wrong-target envelope delivery', () => {
  it('addresses only the signed target, and retargeting breaks the signature', async () => {
    const f = await fixture()
    const record = await f.issue()
    expect(await f.service.deliver(record.cmdId)).toBe('sent')
    expect(f.writes.map((call) => call.slice(0, 3))).toEqual([
      [FARM, AGENT, record.wire],
    ])
    const { envelope } = decodeApiEnvelopeFrame(f.writes[0]![2])
    const verify = (input: unknown, farmId: string, agentId: string) =>
      verifyApiEnvelope(input, f.keys.publicKey, { farmId, agentId, now: NOW })
    for (const [farmId, agentId] of [
      [OTHER, AGENT],
      [FARM, OTHER],
    ] as const)
      expect(await verify(envelope, farmId, agentId)).toEqual({
        ok: false,
        reason: 'identity',
      })
    expect(await verify({ ...envelope, agent_id: OTHER }, FARM, OTHER)).toEqual(
      { ok: false, reason: 'invalid' },
    )
  })

  it('confirms replay authority for an intact claim', async () => {
    const f = await fixture()
    const record = await f.issue(replay)
    expect(await f.service.deliver(record.cmdId)).toBe('sent')
    expect(f.writes[0]![3].grantConfirmation).toMatchObject({
      farm_id: FARM,
      agent_id: AGENT,
      cmd_id: record.cmdId,
    })
  })

  it.each<[string, Partial<EnvelopeRecord>]>([
    ['app', { appId: OTHER }],
    ['grant', { grantId: OTHER }],
    ['farm', { farmId: OTHER }],
    ['agent', { agentId: OTHER }],
    ['printer assignment', { printerAssignmentId: OTHER }],
    ['command', { cmdId: OTHER }],
    ['nonce', { nonce: 'A'.repeat(22) }],
    ['grant epoch', { issuedAt: NOW - 1 }],
    ['scope', { requiredScope: 'control:basic' }],
  ])(
    'withholds replay authority when the claimed %s differs from the signed one',
    async (_name, patch) => {
      const f = await fixture()
      const record = await f.issue(replay)
      f.claimed.patch = patch
      await f.service.deliver(record.cmdId)
      expect(f.writes).toHaveLength(1)
      expect(f.writes[0]![3]).not.toHaveProperty('grantConfirmation')
    },
  )

  it('never writes a stored frame that is not the canonical signed one', async () => {
    const f = await fixture()
    const record = await f.issue()
    const frame = decodeApiEnvelopeFrame(record.wire)
    expect(encodeApiEnvelopeFrame(frame)).toBe(record.wire)
    f.claimed.patch = { wire: ` ${record.wire}` }
    expect(await f.service.deliver(record.cmdId)).toBe('uncertain')
    expect(f.writes).toEqual([])
    expect(f.status(record.cmdId)).toBe('outcome-unknown')
  })

  it('ignores results from another target and leaves uncertainty untouched', async () => {
    const f = await fixture()
    const record = await f.issue()
    await f.service.deliver(record.cmdId)
    const before = f.rows.get(record.cmdId)
    const audited = f.audits.length
    expect(await f.report(record.cmdId, 'refused', OTHER, AGENT)).toBe(
      'unknown-command',
    )
    expect(await f.report(record.cmdId, 'completed', FARM, OTHER)).toBe(
      'unknown-command',
    )
    expect(f.rows.get(record.cmdId)).toBe(before)
    expect(f.audits).toHaveLength(audited)

    f.clock.now = record.expiresAt
    expect(await f.service.sweep()).toBe(1)
    expect(await f.report(record.cmdId, 'refused')).toBe('ignored')
    expect(f.status(record.cmdId)).toBe('outcome-unknown')
  })
})

describe('uncertain delivery is never dispatched twice', () => {
  /** Reconnect, direct retry, expiry sweep and a retry after it. */
  async function retryEveryWay(
    f: Awaited<ReturnType<typeof fixture>>,
    record: EnvelopeRecord,
  ) {
    f.faults.transition = undefined
    f.inbox.send = () => 'sent'
    expect(await f.service.deliverPending(FARM, AGENT)).toEqual([])
    await f.service.deliver(record.cmdId)
    f.clock.now = record.expiresAt
    await f.service.sweep()
    await f.service.deliver(record.cmdId)
    expect(f.writes).toHaveLength(1)
    expect(f.status(record.cmdId)).toBe('outcome-unknown')
  }

  it.each<[string, 'sent' | 'no-inbox' | 'throw', EnvelopeStatus]>([
    ['a successful write cannot be marked sent', 'sent', 'sent'],
    ['a thrown write cannot be marked unknown', 'throw', 'outcome-unknown'],
    ['a claim with no inbox cannot be released', 'no-inbox', 'pending'],
  ])('keeps the claim when %s', async (_name, write, failing) => {
    const f = await fixture()
    const record = await f.issue()
    f.inbox.send = () => {
      if (write === 'throw') throw new Error('socket error')
      return write
    }
    f.faults.transition = (to) => to === failing
    await expect(f.service.deliver(record.cmdId)).rejects.toThrow('store down')
    expect(f.status(record.cmdId)).toBe('sending')
    await retryEveryWay(f, record)
  })

  it('reports only the failing site for a thrown write', async () => {
    const f = await fixture()
    const record = await f.issue()
    f.inbox.send = () => {
      throw new Error(record.wire)
    }
    expect(await f.service.deliver(record.cmdId)).toBe('uncertain')
    expect(f.errors).toEqual(['inbox'])
    expect(f.audits).toMatchObject([
      { outcome: 'unknown', details: { status: 'outcome-unknown' } },
    ])
    expect(JSON.stringify(f.audits)).not.toContain('signature')
    await retryEveryWay(f, record)
  })

  it('keeps one write per envelope across overlapping inbox reconnects', async () => {
    const f = await fixture()
    const first = await f.issue()
    const second = await f.issue()
    const results = await Promise.all([
      f.service.deliverPending(FARM, AGENT),
      f.service.deliverPending(FARM, AGENT),
    ])
    expect(results).toEqual([['sent', 'sent'], []])
    expect(f.writes.map((call) => call[2])).toEqual([first.wire, second.wire])
  })

  it('still serves a later reconnect after a failed one', async () => {
    const f = await fixture()
    const record = await f.issue()
    f.faults.list = true
    const failed = f.service.deliverPending(FARM, AGENT)
    const next = f.service.deliverPending(FARM, AGENT)
    await expect(failed).rejects.toThrow('store down')
    expect(await next).toEqual(['sent'])
    expect(f.writes.map((call) => call[2])).toEqual([record.wire])
  })

  it('returns the same command for a repeated resource without a second write', async () => {
    const f = await fixture()
    const record = await f.issue()
    await f.service.deliver(record.cmdId)
    const again = await f.service.issue({
      appId: APP,
      grantId: GRANT,
      farmId: FARM,
      agentId: AGENT,
      printerAssignmentId: ASSIGNMENT,
      resourceId: record.resourceId,
      ttlMs: TTL,
      command: pause,
    })
    expect(again).toMatchObject({
      ok: true,
      created: false,
      record: { cmdId: record.cmdId, status: 'sent' },
    })
    expect(await f.service.deliver(record.cmdId)).toBe('sent')
    expect(f.writes).toHaveLength(1)
  })
})
