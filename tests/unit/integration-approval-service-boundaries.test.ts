/**
 * Unit boundaries of IntegrationApprovalService against in-process doubles.
 * Role checks, row locks, expiry and envelope uniqueness belong to the stores:
 * nothing here proves database or concurrency behaviour.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  heldItemView,
  IntegrationApprovalService,
  type ApprovalEnvelopes,
  type DecideOutcome,
  type HeldItem,
  type IntegrationApprovalOptions,
  type IntegrationApprovalStore,
} from '../../apps/farm/server/services/integration-approval.ts'
import type {
  EnvelopeRecord,
  EnvelopeStatus,
} from '../../apps/farm/server/services/integration-delivery.ts'
import { DEFAULT_JOB_ENVELOPE_TTL_MS } from '../../apps/farm/server/services/integration-jobs.ts'

const NOW = 1_700_000_000_000
const account = 'synthetic-account'
// Letters in every group so that case handling is observable.
const farm = 'aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa'
const id = 'bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbbb'
const appId = 'cccccccc-3333-4ccc-8ccc-cccccccccccc'
const grantId = 'dddddddd-4444-4ddd-8ddd-dddddddddddd'
const agentId = 'eeeeeeee-5555-4eee-8eee-eeeeeeeeeeee'
const printerAssignmentId = 'ffffffff-6666-4fff-8fff-ffffffffffff'

const common = {
  id,
  farmId: farm,
  appId,
  appName: 'Aplicativo sintético',
  grantId,
  printerAssignmentId,
  printerKey: 'printer-synthetic',
  agentId,
  createdAt: NOW - 1_000,
  expiresAt: NOW + 1_000,
}
const jobItem: HeldItem = {
  bedEmptyConfirmed: true,
  ...common,
  kind: 'job',
  summary: 'peca.gcode',
  command: {
    kind: 'job',
    job: {
      file_url: 'https://files.example.invalid/private/peca.gcode',
      sha256: 'ab'.repeat(32),
      size_bytes: 42,
      display_name: 'peca.gcode',
    },
  },
}
const actionItem: HeldItem = {
  ...common,
  kind: 'action',
  summary: 'pause',
  command: { kind: 'action', action: { action: 'pause', args: {} } },
}

const record = (status: EnvelopeStatus) =>
  ({ cmdId: 'synthetic-command', status }) as EnvelopeRecord

function setup(
  item: HeldItem = jobItem,
  options: Partial<IntegrationApprovalOptions> & { signer?: boolean } = {},
) {
  const { signer = true, ...overrides } = options
  const store = {
    list: vi.fn<IntegrationApprovalStore['list']>(async () => [item]),
    decide: vi.fn<IntegrationApprovalStore['decide']>(async (input) => ({
      kind: 'decided',
      item,
      decision: input.decision,
    })),
    rejectApproved: vi.fn<IntegrationApprovalStore['rejectApproved']>(
      async () => {},
    ),
    expireHeld: vi.fn<IntegrationApprovalStore['expireHeld']>(async () => 3),
  }
  const envelopes = {
    issue: vi.fn<ApprovalEnvelopes['issue']>(async () => ({
      ok: true,
      record: record('pending'),
      created: true,
    })),
    deliver: vi.fn<ApprovalEnvelopes['deliver']>(async () => 'sent'),
    get: vi.fn<ApprovalEnvelopes['get']>(async () => record('sent')),
  }
  const onError = vi.fn<(site: 'deliver') => void>()
  const service = new IntegrationApprovalService({
    store,
    ...(signer ? { envelopes } : {}),
    now: () => NOW,
    onError,
    ...overrides,
  })
  const untouched = () => {
    expect(envelopes.issue).not.toHaveBeenCalled()
    expect(envelopes.deliver).not.toHaveBeenCalled()
    expect(envelopes.get).not.toHaveBeenCalled()
    expect(store.rejectApproved).not.toHaveBeenCalled()
  }
  return { service, store, envelopes, onError, untouched }
}

const approved = (status: string, item: HeldItem = jobItem) => ({
  ok: true,
  result: { kind: item.kind, id: item.id, decision: 'approve', status },
})

const badIds = [
  '',
  'not-a-uuid',
  `${id}\n`,
  ` ${id}`,
  `{${id}}`,
  `${id}' OR '1'='1`,
  id.replaceAll('-', ''),
  // Only canonical lowercase identifiers are accepted.
  id.toUpperCase(),
]

describe('refusals before the store is reached', () => {
  it.each([undefined, null, '', 'APPROVE', 'approve ', true, ['approve']])(
    'does not treat %j as an explicit decision',
    async (decision) => {
      const f = setup()
      expect(await f.service.decide(account, farm, id, decision)).toEqual({
        ok: false,
        problem: 'validation-failed',
      })
      expect(f.store.decide).not.toHaveBeenCalled()
      f.untouched()
    },
  )

  it.each(badIds)(
    'refuses malformed farm or item id %j without a store call',
    async (bad) => {
      const f = setup()
      for (const decision of ['approve', 'reject']) {
        expect(await f.service.decide(account, bad, id, decision)).toEqual({
          ok: false,
          problem: 'not-found',
        })
        expect(await f.service.decide(account, farm, bad, decision)).toEqual({
          ok: false,
          problem: 'not-found',
        })
      }
      expect(await f.service.list(account, bad)).toEqual({
        ok: false,
        problem: 'forbidden',
      })
      expect(f.store.decide).not.toHaveBeenCalled()
      expect(f.store.list).not.toHaveBeenCalled()
      f.untouched()
    },
  )

  it('leaves the item undecided when approval has no signer, but allows rejection', async () => {
    const f = setup(jobItem, { signer: false })
    expect(await f.service.decide(account, farm, id, 'approve')).toEqual({
      ok: false,
      problem: 'service-unavailable',
    })
    expect(f.store.decide).not.toHaveBeenCalled()
    expect(await f.service.decide(account, farm, id, 'reject')).toMatchObject({
      ok: true,
      result: { status: 'rejected' },
    })
    expect(f.store.decide).toHaveBeenCalledTimes(1)
    f.untouched()
  })
})

describe('store verdicts', () => {
  const refusals: DecideOutcome[] = [
    { kind: 'forbidden' },
    { kind: 'not-found' },
    { kind: 'conflict' },
    { kind: 'expired', item: jobItem },
    { kind: 'authority-lost', item: jobItem },
    { kind: 'version-unavailable', item: jobItem },
  ]

  it.each(refusals)(
    'reports $kind and never touches envelopes or the item again',
    async (outcome) => {
      for (const decision of ['approve', 'reject']) {
        const f = setup()
        f.store.decide.mockResolvedValue(outcome)
        expect(await f.service.decide(account, farm, id, decision)).toEqual({
          ok: false,
          problem: outcome.kind,
        })
        expect(f.store.decide).toHaveBeenCalledTimes(1)
        f.untouched()
      }
    },
  )

  it('passes the caller, requested farm, item, decision and clock unchanged to the store', async () => {
    // The store owns the wrong-owner and wrong-farm checks, so the service
    // must never substitute an identity of its own.
    const f = setup()
    f.store.decide.mockResolvedValue({ kind: 'forbidden' })
    const otherFarm = '99999999-7777-4999-8999-999999999999'
    await f.service.decide('synthetic-stranger', otherFarm, id, 'approve')
    expect(f.store.decide.mock.calls).toEqual([
      [
        {
          accountId: 'synthetic-stranger',
          farmId: otherFarm,
          id,
          decision: 'approve',
          now: NOW,
        },
      ],
    ])
    f.untouched()
  })

  it('does not command anything when the decision cannot be stored', async () => {
    const f = setup()
    f.store.decide.mockRejectedValue(new Error('synthetic store failure'))
    await expect(
      f.service.decide(account, farm, id, 'approve'),
    ).rejects.toThrow('synthetic store failure')
    expect(f.store.decide).toHaveBeenCalledTimes(1)
    f.untouched()
  })

  it('releases only the approval the store accepted, not a repeat of it', async () => {
    const f = setup()
    f.store.decide
      .mockResolvedValueOnce({
        kind: 'decided',
        item: jobItem,
        decision: 'approve',
      })
      .mockResolvedValue({ kind: 'conflict' })
    expect(await f.service.decide(account, farm, id, 'approve')).toEqual(
      approved('queued'),
    )
    expect(await f.service.decide(account, farm, id, 'approve')).toEqual({
      ok: false,
      problem: 'conflict',
    })
    expect(f.envelopes.issue).toHaveBeenCalledTimes(1)
    expect(f.envelopes.deliver).toHaveBeenCalledTimes(1)
  })

  it.each([jobItem, actionItem])(
    'never issues an envelope for a rejected $kind',
    async (item) => {
      const f = setup(item)
      expect(await f.service.decide(account, farm, id, 'reject')).toEqual({
        ok: true,
        result: {
          kind: item.kind,
          id,
          decision: 'reject',
          status: 'rejected',
        },
      })
      f.untouched()
    },
  )
})

describe('releasing an approved item', () => {
  it.each([jobItem, actionItem])(
    'binds the $kind envelope to the held item authority and payload',
    async (item) => {
      const f = setup(item)
      expect(await f.service.decide(account, farm, id, 'approve')).toEqual(
        approved('queued', item),
      )
      expect(f.envelopes.issue.mock.calls).toEqual([
        [
          {
            appId,
            grantId,
            farmId: farm,
            agentId,
            printerAssignmentId,
            resourceId: id,
            ttlMs: DEFAULT_JOB_ENVELOPE_TTL_MS,
            command: item.command,
          },
        ],
      ])
      expect(f.envelopes.deliver.mock.calls).toEqual([['synthetic-command']])
    },
  )

  it('uses the configured envelope lifetime', async () => {
    const f = setup(jobItem, { envelopeTtlMs: 60_000 })
    await f.service.decide(account, farm, id, 'approve')
    expect(f.envelopes.issue.mock.calls[0]![0].ttlMs).toBe(60_000)
  })

  it.each(['invalid', 'refused'] as const)(
    'terminally rejects an action whose envelope is %s',
    async (reason) => {
      const f = setup(actionItem)
      f.envelopes.issue.mockResolvedValue({ ok: false, reason })
      expect(await f.service.decide(account, farm, id, 'approve')).toEqual(
        approved('rejected', actionItem),
      )
      expect(f.store.rejectApproved.mock.calls).toEqual([
        [{ kind: 'action', id, now: NOW, reason }],
      ])
      expect(f.envelopes.deliver).not.toHaveBeenCalled()
      expect(f.envelopes.get).not.toHaveBeenCalled()
    },
  )

  it('surfaces a failed terminal rejection without delivering or retrying', async () => {
    const f = setup()
    f.envelopes.issue.mockResolvedValue({ ok: false, reason: 'refused' })
    f.store.rejectApproved.mockRejectedValue(
      new Error('synthetic store failure'),
    )
    await expect(
      f.service.decide(account, farm, id, 'approve'),
    ).rejects.toThrow('synthetic store failure')
    expect(f.envelopes.issue).toHaveBeenCalledTimes(1)
    expect(f.store.rejectApproved).toHaveBeenCalledTimes(1)
    expect(f.envelopes.deliver).not.toHaveBeenCalled()
  })

  it('does not retry, deliver or declare rejection when issuing has an unknown outcome', async () => {
    // The insert may have committed before the failure reached the service.
    const f = setup()
    f.envelopes.issue.mockRejectedValue(new Error('synthetic lost reply'))
    await expect(
      f.service.decide(account, farm, id, 'approve'),
    ).rejects.toThrow('synthetic lost reply')
    expect(f.envelopes.issue).toHaveBeenCalledTimes(1)
    expect(f.envelopes.deliver).not.toHaveBeenCalled()
    expect(f.store.rejectApproved).not.toHaveBeenCalled()
  })

  it.each([
    ['pending', 'queued'],
    ['outcome-unknown', 'outcome-unknown'],
    ['refused', 'refused'],
    ['completed', 'completed'],
    ['rejected', 'expired'],
  ] as const)(
    'never redelivers an existing %s envelope',
    async (stored, status) => {
      const f = setup()
      f.envelopes.issue.mockResolvedValue({
        ok: true,
        record: record(stored),
        created: false,
      })
      expect(await f.service.decide(account, farm, id, 'approve')).toEqual(
        approved(status),
      )
      expect(f.envelopes.deliver).not.toHaveBeenCalled()
      expect(f.envelopes.get).not.toHaveBeenCalled()
      expect(f.store.rejectApproved).not.toHaveBeenCalled()
    },
  )

  it('reports an uncertain write as unknown after a single delivery', async () => {
    const f = setup()
    f.envelopes.deliver.mockResolvedValue('uncertain')
    f.envelopes.get.mockResolvedValue(record('outcome-unknown'))
    expect(await f.service.decide(account, farm, id, 'approve')).toEqual(
      approved('outcome-unknown'),
    )
    expect(f.envelopes.deliver).toHaveBeenCalledTimes(1)
    expect(f.store.rejectApproved).not.toHaveBeenCalled()
  })

  it.each(['deliver', 'get'] as const)(
    'keeps the approval and does not retry when %s throws',
    async (failing) => {
      const f = setup()
      f.envelopes[failing].mockRejectedValue(
        new Error('synthetic secret detail'),
      )
      // Even a failing error reporter must not change the answer.
      f.onError.mockImplementation(() => {
        throw new Error('synthetic reporter failure')
      })
      expect(await f.service.decide(account, farm, id, 'approve')).toEqual(
        approved('queued'),
      )
      expect(f.envelopes.issue).toHaveBeenCalledTimes(1)
      expect(f.envelopes.deliver).toHaveBeenCalledTimes(1)
      expect(f.store.rejectApproved).not.toHaveBeenCalled()
      expect(f.onError.mock.calls).toEqual([['deliver']])
    },
  )

  it('falls back to the issued record when it cannot be read back', async () => {
    const f = setup()
    f.envelopes.get.mockResolvedValue(null)
    expect(await f.service.decide(account, farm, id, 'approve')).toEqual(
      approved('queued'),
    )
    expect(f.envelopes.deliver).toHaveBeenCalledTimes(1)
  })
})

describe('listing and sweeping', () => {
  it('returns only operator fields without altering the stored item', async () => {
    const f = setup()
    const { command, agentId: agent, grantId: grant, ...view } = jobItem
    expect(await f.service.list(account, farm)).toEqual({
      ok: true,
      items: [view],
    })
    expect(heldItemView(jobItem)).toEqual(view)
    expect([jobItem.command, jobItem.agentId, jobItem.grantId]).toEqual([
      command,
      agent,
      grant,
    ])
    expect(f.store.list.mock.calls).toEqual([[account, farm, NOW, 100]])
    expect(f.store.decide).not.toHaveBeenCalled()
    f.untouched()
  })

  it('distinguishes no control rights from an empty queue', async () => {
    const f = setup()
    f.store.list.mockResolvedValueOnce(null).mockResolvedValueOnce([])
    expect(await f.service.list(account, farm)).toEqual({
      ok: false,
      problem: 'forbidden',
    })
    expect(await f.service.list(account, farm)).toEqual({
      ok: true,
      items: [],
    })
    f.untouched()
  })

  it('expires held items without deciding or commanding any of them', async () => {
    const f = setup()
    expect(await f.service.sweep()).toBe(3)
    expect(await f.service.sweep(7)).toBe(3)
    expect(f.store.expireHeld.mock.calls).toEqual([
      [NOW, 100],
      [NOW, 7],
    ])
    expect(f.store.decide).not.toHaveBeenCalled()
    f.untouched()
  })
})
