// Boundaries of the integration action service (#576, #668): explicit grant
// scopes, malformed control arguments, printer binding and no resend.
// In-memory store and issuer doubles only: nothing is signed or delivered.
import { describe, expect, it } from 'vitest'
import {
  actionRequestHash,
  IntegrationActionsService,
  parseActionRequest,
  type ActionEnvelopes,
  type ActionRecord,
  type ActionTarget,
  type CreateActionOutcome,
  type IntegrationActionsStore,
  type NewAction,
} from '../../apps/farm/server/services/integration-actions.ts'
import type { IntegrationGrant } from '../../apps/farm/server/services/integration-apps.ts'
import type {
  DeliveryResult,
  EnvelopeRecord,
  IssueEnvelope,
  IssueResult,
} from '../../apps/farm/server/services/integration-delivery.ts'
import { HELD_TTL_MS } from '../../apps/farm/server/services/integration-jobs.ts'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'
import type { ApiEnvelopeAction } from '../../packages/farm-protocol/src/api-envelope.ts'

const appId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const otherAppId = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002'
const farmId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const otherFarmId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'
const printerId = 'aaaaaaaa-0000-4000-8000-00000000000a'
const otherPrinterId = 'aaaaaaaa-0000-4000-8000-00000000000b'
const agentId = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const grantId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const otherGrantId = 'cccccccc-cccc-4ccc-8ccc-000000000002'
const jobId = 'dddddddd-0000-4000-8000-000000000001'
const runId = 'dddddddd-0000-4000-8000-000000000002'
const cmdId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'

type Scope = IntegrationGrant['scopes'][number]

const pause = { action: 'pause', args: {} }
const stop = { action: 'emergency_stop', args: {} }
const fan = { action: 'set_fan', args: { fan: 'part', percent: 50 } }
const collect = { action: 'confirm_collection', args: { attempt: '7' } }
const everyControl = [
  'pause',
  'resume',
  'cancel',
  'emergency_stop',
  'set_temperature',
  'set_fan',
  'confirm_collection',
]

function grant(
  scopes: readonly Scope[],
  overrides: Partial<IntegrationGrant> = {},
): IntegrationGrant {
  return {
    id: grantId,
    appId,
    farmId,
    printerAssignmentId: printerId,
    scopes: [...scopes],
    requiresApproval: false,
    createdAt: 1,
    disabledAt: null,
    disabledReason: null,
    ...overrides,
  }
}

function principal(
  scopes: readonly Scope[],
  grants: readonly IntegrationGrant[] = [grant(scopes)],
  id = appId,
): IntegrationPrincipal {
  return { appId: id, scopes, grants }
}

function fixture(
  options: {
    target?: ActionTarget | null
    delivery?: () => Promise<DeliveryResult>
    issue?: 'invalid' | 'refused'
    refuseCreate?: boolean
    withoutEnvelopes?: boolean
  } = {},
) {
  const clock = { now: 1_000 }
  const records: ActionRecord[] = []
  const sent = new Map<string, EnvelopeRecord>()
  const calls = {
    target: [] as string[],
    create: [] as NewAction[],
    issue: [] as IssueEnvelope[],
    deliver: [] as string[],
  }
  const find = (match: (record: ActionRecord) => boolean) => {
    const record = records.find(match)
    return record ? { record, envelope: sent.get(record.id) ?? null } : null
  }
  const store: IntegrationActionsStore = {
    async target(id) {
      calls.target.push(id)
      return options.target === undefined
        ? { farmId, agentId, controls: everyControl }
        : options.target
    },
    async create(input, now): Promise<CreateActionOutcome> {
      calls.create.push(input)
      if (options.refuseCreate) return { kind: 'refused' }
      const record: ActionRecord = { ...input, createdAt: now, updatedAt: now }
      records.push(record)
      return { kind: 'created', record }
    },
    async existing(app, key) {
      return find(
        (record) => record.appId === app && record.idempotencyKey === key,
      )
    },
    async get(id, app) {
      return find((record) => record.id === id && record.appId === app)
    },
  }
  const envelopes: ActionEnvelopes = {
    async issue(input): Promise<IssueResult> {
      calls.issue.push(input)
      if (options.issue) return { ok: false, reason: options.issue }
      const envelope: EnvelopeRecord = {
        cmdId,
        appId: input.appId,
        grantId: input.grantId,
        farmId: input.farmId,
        agentId: input.agentId,
        printerAssignmentId: input.printerAssignmentId,
        kind: 'action',
        resourceId: input.resourceId,
        requiredScope: 'control:basic',
        nonce: 'a'.repeat(22),
        wire: 'unsigned-test-double',
        issuedAt: clock.now,
        expiresAt: clock.now + input.ttlMs,
        status: 'pending',
        refusalCode: null,
        resultDetail: null,
        historyEntryId: null,
        createdAt: clock.now,
        updatedAt: clock.now,
      }
      sent.set(input.resourceId, envelope)
      return { ok: true, record: envelope, created: true }
    },
    async deliver(id) {
      calls.deliver.push(id)
      return options.delivery ? options.delivery() : 'sent'
    },
    async get(id) {
      return [...sent.values()].find((entry) => entry.cmdId === id) ?? null
    },
  }
  const service = new IntegrationActionsService({
    store,
    ...(options.withoutEnvelopes ? {} : { envelopes }),
    now: () => clock.now,
  })
  return { service, clock, records, sent, calls }
}

describe('integration action arguments', () => {
  it.each([
    ['a missing body', null],
    ['an array body', [pause]],
    ['a text body', 'pause'],
    ['missing args', { action: 'pause' }],
    ['an extra top-level key', { ...pause, printerId: otherPrinterId }],
    ['an extra argument', { action: 'pause', args: { force: true } }],
    ['start_print', { action: 'start_print', args: { file: 'a.gcode' } }],
    ['firmware_restart', { action: 'firmware_restart', args: {} }],
    ['clear_hold', { action: 'clear_hold', args: {} }],
    ['raw G-code', { action: 'gcode', args: { line: 'G28' } }],
    ['a power switch', { action: 'power', args: { device: 'a', on: true } }],
    ['an internal run control', { action: 'job_pause', args: {} }],
    [
      'the envelope temperature name',
      { action: 'set_temperature', args: { heater: 'bed', target_c: 60 } },
    ],
    [
      'both temperature names',
      {
        action: 'set_temperature',
        args: { heater: 'bed', target_c: 60, targetCelsius: 60 },
      },
    ],
    [
      'a fractional temperature',
      {
        action: 'set_temperature',
        args: { heater: 'bed', targetCelsius: 60.5 },
      },
    ],
    [
      'a textual temperature',
      {
        action: 'set_temperature',
        args: { heater: 'bed', targetCelsius: '60' },
      },
    ],
    ['temperature args as a list', { action: 'set_temperature', args: [60] }],
    [
      'fan above range',
      { action: 'set_fan', args: { fan: 'p', percent: 101 } },
    ],
    [
      'a fan name carrying a second command',
      { action: 'set_fan', args: { fan: 'p\nM112', percent: 1 } },
    ],
    [
      'a macro parameter carrying a second command',
      { action: 'run_macro', args: { name: 'A', params: { B: '1;M112' } } },
    ],
  ])('refuses %s before any store read', async (_name, body) => {
    expect(parseActionRequest(body)).toBeNull()
    const f = fixture()
    const scopes: Scope[] = [
      'control:basic',
      'control:extended',
      'control:emergency',
    ]
    expect(
      await f.service.submit(principal(scopes), printerId, 'key-1', body),
    ).toEqual({ ok: false, problem: 'validation-failed' })
    expect(f.calls).toEqual({ target: [], create: [], issue: [], deliver: [] })
  })

  it('refuses a malformed printer id or idempotency key', async () => {
    const f = fixture()
    const app = principal(['control:basic'])
    expect(
      await f.service.submit(app, `${printerId}/..`, 'key-1', pause),
    ).toEqual({ ok: false, problem: 'not-found' })
    for (const key of ['', 'a b', 'a'.repeat(129)])
      expect(await f.service.submit(app, printerId, key, pause)).toEqual({
        ok: false,
        problem: 'validation-failed',
      })
    expect(f.calls.target).toEqual([])
  })

  it('never starts a library print through the action path', async () => {
    const f = fixture()
    expect(
      await f.service.submit(
        principal(['jobs:write', 'jobs:start']),
        printerId,
        'key-1',
        { action: 'start_library_print', args: { sha256: 'a'.repeat(64) } },
      ),
    ).toEqual({ ok: false, problem: 'unsupported' })
    expect(f.calls.create).toEqual([])
  })
})

describe('integration action grant scopes', () => {
  it.each([
    ['emergency_stop', stop, ['control:basic', 'control:extended']],
    ['set_fan', fan, ['control:basic', 'control:emergency']],
    ['pause', pause, ['control:extended', 'control:emergency']],
    ['confirm_collection', collect, ['control:basic', 'control:extended']],
  ] as const)(
    'does not let other scopes stand in for %s',
    async (_name, body, scopes) => {
      const f = fixture()
      expect(
        await f.service.submit(principal(scopes), printerId, 'key-1', body),
      ).toEqual({ ok: false, problem: 'insufficient-scope' })
      expect(f.calls.target).toEqual([])
    },
  )

  it.each([
    ['another farm', { farmId: otherFarmId, printerAssignmentId: null }],
    ['another printer', { printerAssignmentId: otherPrinterId }],
  ])('hides the printer from a grant on %s', async (_name, overrides) => {
    const f = fixture()
    expect(
      await f.service.submit(
        principal(['control:basic'], [grant(['control:basic'], overrides)]),
        printerId,
        'key-1',
        pause,
      ),
    ).toEqual({ ok: false, problem: 'not-found' })
    expect(f.calls.create).toEqual([])
  })

  it('does not combine the token scope with a grant that lacks it', async () => {
    const f = fixture()
    const app = principal(
      ['control:basic', 'control:emergency'],
      [
        grant(['control:basic']),
        grant(['control:emergency'], {
          id: otherGrantId,
          printerAssignmentId: otherPrinterId,
        }),
      ],
    )
    expect(await f.service.submit(app, printerId, 'key-1', stop)).toEqual({
      ok: false,
      problem: 'not-found',
    })
    expect(f.calls.create).toEqual([])
  })

  it('records the grant that carries the scope and needs no approval', async () => {
    const f = fixture()
    const app = principal(
      ['control:basic'],
      [
        grant(['control:basic'], { requiresApproval: true }),
        grant(['control:basic'], {
          id: otherGrantId,
          printerAssignmentId: null,
        }),
      ],
    )
    await f.service.submit(app, printerId, 'key-1', pause)
    expect(f.calls.create[0]).toMatchObject({
      grantId: otherGrantId,
      requiredScope: 'control:basic',
      status: 'submitted',
    })
    expect(f.calls.issue[0]).toMatchObject({ grantId: otherGrantId })
  })

  it('reports a store or issuer refusal without delivering', async () => {
    const created = fixture({ refuseCreate: true })
    const app = principal(['control:basic'])
    expect(await created.service.submit(app, printerId, 'k', pause)).toEqual({
      ok: false,
      problem: 'insufficient-scope',
    })
    expect(created.calls.issue).toEqual([])
    for (const [reason, problem] of [
      ['refused', 'insufficient-scope'],
      ['invalid', 'validation-failed'],
    ] as const) {
      const f = fixture({ issue: reason })
      expect(await f.service.submit(app, printerId, 'k', pause)).toEqual({
        ok: false,
        problem,
      })
      expect(f.calls.issue).toHaveLength(1)
      expect(f.calls.deliver).toEqual([])
    }
  })

  it('stores nothing it cannot deliver, but can still hold it', async () => {
    const direct = fixture({ withoutEnvelopes: true })
    expect(
      await direct.service.submit(
        principal(['control:basic']),
        printerId,
        'key-1',
        pause,
      ),
    ).toEqual({ ok: false, problem: 'service-unavailable' })
    expect(direct.calls.create).toEqual([])
    const held = fixture({ withoutEnvelopes: true })
    const app = principal(
      ['control:basic'],
      [grant(['control:basic'], { requiresApproval: true })],
    )
    expect(
      await held.service.submit(app, printerId, 'key-1', pause),
    ).toMatchObject({ ok: true, action: { status: 'held' } })
  })
})

describe('integration action printer and job binding', () => {
  it('binds the stored command to the canonical printer and its Connector', async () => {
    const f = fixture()
    await f.service.submit(
      principal(['control:basic']),
      printerId.toUpperCase(),
      'key-1',
      pause,
    )
    expect(f.calls.target).toEqual([printerId])
    expect(f.calls.create[0]).toMatchObject({
      farmId,
      printerAssignmentId: printerId,
      requestHash: actionRequestHash(printerId, pause as ApiEnvelopeAction),
    })
    expect(f.calls.issue[0]).toMatchObject({
      farmId,
      agentId,
      printerAssignmentId: printerId,
      resourceId: f.records[0]!.id,
      command: { kind: 'action', action: pause },
    })
  })

  it('does not replay a key onto another printer', async () => {
    const f = fixture()
    const app = principal(
      ['control:basic'],
      [grant(['control:basic'], { printerAssignmentId: null })],
    )
    await f.service.submit(app, printerId, 'key-1', pause)
    expect(await f.service.submit(app, otherPrinterId, 'key-1', pause)).toEqual(
      { ok: false, problem: 'idempotency-key-reused' },
    )
    expect(f.calls.issue).toHaveLength(1)
    expect(f.calls.deliver).toHaveLength(1)
  })

  it('binds a job control to the run the server supplied', async () => {
    const job = { id: jobId, farmId, runId }
    const f = fixture({ target: { farmId, agentId, controls: null } })
    const result = await f.service.submit(
      principal(['control:basic']),
      printerId,
      'key-1',
      pause,
      job,
    )
    expect(result).toMatchObject({ ok: true, action: { action: 'pause' } })
    expect(f.calls.create[0]!.action).toEqual({
      action: 'job_pause',
      args: { expectedRunId: runId },
    })
    expect(f.calls.create[0]!.requestHash).toBe(
      actionRequestHash(printerId, f.calls.create[0]!.action, jobId),
    )
  })

  const startedRun = { id: jobId, farmId, runId }
  it.each([
    ['without a started run', pause, { ...startedRun, runId: undefined }],
    [
      'with a client-chosen run',
      { ...pause, args: { expectedRunId: runId } },
      startedRun,
    ],
    [
      'with the internal run control',
      { action: 'job_pause', args: { expectedRunId: runId } },
      startedRun,
    ],
    ['with an emergency stop', stop, startedRun],
    ['with an extended control', fan, startedRun],
  ])('refuses a job control %s', async (_name, body, job) => {
    const f = fixture()
    expect(
      await f.service.submit(
        principal(['control:basic', 'control:extended', 'control:emergency']),
        printerId,
        'key-1',
        body,
        job,
      ),
    ).toEqual({ ok: false, problem: 'validation-failed' })
    expect(f.calls.create).toEqual([])
  })

  it('refuses a job whose printer now belongs to another farm', async () => {
    const f = fixture({
      target: { farmId: otherFarmId, agentId, controls: everyControl },
    })
    const app = principal(
      ['control:basic'],
      [
        grant(['control:basic']),
        grant(['control:basic'], { id: otherGrantId, farmId: otherFarmId }),
      ],
    )
    expect(
      await f.service.submit(app, printerId, 'key-1', pause, {
        id: jobId,
        farmId,
        runId,
      }),
    ).toEqual({ ok: false, problem: 'not-found' })
    expect(f.calls.create).toEqual([])
  })
})

describe('integration action replay and visibility', () => {
  it.each([
    ['throws', () => Promise.reject(new Error('uncertain write'))],
    ['reports uncertain', () => Promise.resolve('uncertain' as const)],
    ['has no inbox', () => Promise.resolve('no-inbox' as const)],
  ])('never delivers again after delivery %s', async (_name, delivery) => {
    const f = fixture({ delivery })
    const app = principal(['control:basic'])
    const first = await f.service.submit(app, printerId, 'key-1', pause)
    const replay = await f.service.submit(app, printerId, 'key-1', pause)
    expect(first).toMatchObject({ ok: true, created: true })
    expect(replay).toMatchObject({
      ok: true,
      created: false,
      action: { status: 'queued' },
    })
    expect(f.calls.issue).toHaveLength(1)
    expect(f.calls.deliver).toEqual([cmdId])
  })

  it('shows a replay only while a grant still covers the stored target', async () => {
    const f = fixture()
    await f.service.submit(
      principal(['control:basic']),
      printerId,
      'key-1',
      pause,
    )
    const moved = principal(
      ['control:basic'],
      [grant(['control:basic'], { printerAssignmentId: otherPrinterId })],
    )
    expect(await f.service.submit(moved, printerId, 'key-1', pause)).toEqual({
      ok: false,
      problem: 'not-found',
    })
    expect(await f.service.get(moved, f.records[0]!.id)).toEqual({
      error: 'not-found',
    })
    expect(f.calls.issue).toHaveLength(1)
  })

  it('shows an action only to its app and with its stored scope', async () => {
    const f = fixture()
    await f.service.submit(
      principal(['control:basic']),
      printerId,
      'key-1',
      pause,
    )
    const id = f.records[0]!.id
    expect(
      await f.service.get(
        principal(['control:basic'], [grant(['control:basic'])], otherAppId),
        id,
      ),
    ).toEqual({ error: 'not-found' })
    expect(await f.service.get(principal(['control:extended']), id)).toEqual({
      error: 'insufficient-scope',
    })
    expect(await f.service.get(principal(['control:basic']), 'x')).toEqual({
      error: 'not-found',
    })
  })

  it('reports an overdue held action as expired on replay, like a read', async () => {
    const f = fixture()
    const app = principal(
      ['control:basic'],
      [grant(['control:basic'], { requiresApproval: true })],
    )
    await f.service.submit(app, printerId, 'key-1', pause)
    f.clock.now += HELD_TTL_MS - 1
    expect(
      await f.service.submit(app, printerId, 'key-1', pause),
    ).toMatchObject({ ok: true, action: { status: 'held' } })
    f.clock.now += 1
    expect(await f.service.get(app, f.records[0]!.id)).toMatchObject({
      status: 'expired',
    })
    expect(
      await f.service.submit(app, printerId, 'key-1', pause),
    ).toMatchObject({
      ok: true,
      created: false,
      action: { status: 'expired' },
    })
    expect(f.calls.create).toHaveLength(1)
    expect(f.calls.issue).toEqual([])
  })

  it('reports an overdue held action as expired when the store returns it', async () => {
    // A concurrent first submission wins between the lookup and the insert.
    const app = principal(
      ['control:basic'],
      [grant(['control:basic'], { requiresApproval: true })],
    )
    const service = new IntegrationActionsService({
      store: {
        existing: async () => null,
        get: async () => null,
        target: async () => ({ farmId, agentId, controls: null }),
        create: async (input) => ({
          kind: 'existing',
          record: { ...input, createdAt: 1_000, updatedAt: 1_000 },
          cmdId: null,
        }),
      },
      now: () => 1_000 + HELD_TTL_MS,
    })
    expect(await service.submit(app, printerId, 'key-1', pause)).toMatchObject({
      ok: true,
      created: false,
      action: { status: 'expired' },
    })
  })
})
