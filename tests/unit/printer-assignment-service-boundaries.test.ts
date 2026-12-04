import type { Sql } from 'postgres'
import { describe, expect, test, vi } from 'vitest'
import { printerAssignments } from '../../apps/farm/server/services/printer-assignments.ts'
import { PostgresPrinterOwnership } from '../../apps/farm/server/storage/postgres-printer-ownership.ts'
import type { AuthRuntime } from '../../apps/farm/server/utils/auth/runtime.ts'

// Sealing and session authorization are covered elsewhere. Here the service runs
// against the real ownership class over a synthetic in-memory SQL double, so a
// refusal is observed as unchanged rows. This is not PostgreSQL evidence.
vi.mock('../../apps/farm/server/services/authenticated-session.ts', () => ({
  authResponse: vi.fn(),
  authenticatedSession: vi.fn(),
  sealedSessionRecordId: () => 'boundary-session',
}))

const origin = 'https://farm.example.invalid'
const farmId = '11111111-1111-4111-8111-111111111111'
const otherFarmId = '44444444-4444-4444-8444-444444444444'
const agentId = '22222222-2222-4222-8222-222222222222'
const otherAgentId = '55555555-5555-4555-8555-555555555555'
const foreignAgentId = '66666666-6666-4666-8666-666666666666'
const assignmentId = '33333333-3333-4333-8333-333333333333'
const foreignAssignmentId = '77777777-7777-4777-8777-777777777777'
const printerKey = 'synthetic-printer'

type Operation = 'register' | 'revoke' | 'edit'
type Role = 'owner' | 'admin' | 'operator' | 'viewer'

interface Assignment {
  id: string
  farmId: string
  agentId: string
  printerKey: string
  revokedAt: number | null
  revokedBy: string | null
  displayName: string | null
}

const row = (overrides: Partial<Assignment> = {}): Assignment => ({
  id: assignmentId,
  farmId,
  agentId,
  printerKey,
  revokedAt: null,
  revokedBy: null,
  displayName: 'Mesa 1',
  ...overrides,
})

function fixture(
  options: {
    membership?: { role: Role; revokedAt: number | null } | null
    enrollment?: 'approved' | 'revoked'
    assignments?: Assignment[]
    insertError?: string
  } = {},
) {
  const membership =
    options.membership === undefined
      ? { role: 'owner' as Role, revokedAt: null }
      : options.membership
  // The caller belongs to farmId only; foreignAgentId belongs to the other farm.
  const enrollments = [
    { agentId, farmId, status: options.enrollment ?? 'approved' },
    { agentId: otherAgentId, farmId, status: 'approved' },
    { agentId: foreignAgentId, farmId: otherFarmId, status: 'approved' },
  ]
  const assignments = (options.assignments ?? []).map((item) => ({ ...item }))
  const writes: string[] = []
  const tx = Object.assign(
    async (parts: TemplateStringsArray, ...args: unknown[]) => {
      const statement = parts.join('?').replace(/\s+/g, ' ').trim()
      if (statement.startsWith('SET LOCAL')) return []
      if (statement.startsWith('SELECT id, session_version'))
        return [{ id: 'account', sessionVersion: 0, disabled: false }]
      if (statement.startsWith('SELECT id, account_id'))
        return [
          {
            id: 'boundary-session',
            accountId: 'account',
            accountVersion: 0,
            createdAt: 0,
            lastSeenAt: 10,
            absoluteExpiresAt: 1000,
            revokedAt: null,
          },
        ]
      if (statement.startsWith('UPDATE farm.account_sessions')) return []
      if (statement.includes('FROM farm.memberships'))
        return args[0] === farmId && args[1] === 'account' && membership
          ? [{ role: membership.role, revoked_at: membership.revokedAt }]
          : []
      if (statement.includes('FROM farm.connector_enrollments'))
        return enrollments.filter(
          (item) => item.agentId === args[0] && item.farmId === args[1],
        )
      if (statement.startsWith('SELECT count(*)'))
        return [
          {
            count: assignments.filter(
              (item) => item.agentId === args[0] && item.revokedAt === null,
            ).length,
          },
        ]
      if (statement.startsWith('SELECT id, revoked_at')) {
        const [farm, agent, key, byId, expected] = args
        return assignments
          .filter(
            (item) =>
              item.farmId === farm &&
              item.agentId === agent &&
              item.printerKey === key &&
              (byId ? item.id === expected : item.revokedAt === null),
          )
          .map((item) => ({ id: item.id, revoked_at: item.revokedAt }))
      }
      if (statement.startsWith('INSERT INTO farm.printer_assignments')) {
        if (options.insertError)
          throw Object.assign(new Error('synthetic constraint detail'), {
            code: options.insertError,
          })
        const [id, farm, agent, key] = args as string[]
        writes.push('insert')
        assignments.push(
          row({
            id: id!,
            farmId: farm!,
            agentId: agent!,
            printerKey: key!,
            displayName: null,
          }),
        )
        return []
      }
      if (
        statement.startsWith(
          'UPDATE farm.printer_assignments SET revoked_at = ?, revoked_by = ? WHERE id',
        )
      ) {
        const target = assignments.find((item) => item.id === args[2])!
        writes.push('revoke')
        target.revokedAt = args[0] as number
        target.revokedBy = args[1] as string
        return []
      }
      if (
        statement.startsWith('UPDATE farm.printer_assignments SET display_name')
      ) {
        const target = assignments.find((item) => item.id === args[4])!
        writes.push('edit')
        target.displayName = args[0] as string | null
        return []
      }
      // Anything else, including a DELETE of ownership history, is unexpected.
      throw new Error(`Unexpected statement: ${statement}`)
    },
    {
      savepoint: (action: (sql: unknown) => unknown): unknown => action(tx),
    },
  )
  const begin = vi.fn((action: (sql: unknown) => unknown) => action(tx))
  const ownership = new PostgresPrinterOwnership(
    { begin } as unknown as Sql,
    () => 20,
  )
  const consumeLimit = vi.fn(async () => true)
  // Pass-through spies: they show whether the service reached ownership at all.
  const calls = [
    vi.spyOn(ownership, 'register'),
    vi.spyOn(ownership, 'revoke'),
    vi.spyOn(ownership, 'editGrouping'),
  ]
  const ownershipCalls = () =>
    calls.reduce((total, spy) => total + spy.mock.calls.length, 0)
  const auth = {
    origin,
    idleTimeoutMs: 100,
    credentials: { consumeLimit },
  } as unknown as AuthRuntime
  const list = vi.fn()

  function send(
    operation: Operation,
    body: Record<string, unknown> = {},
    target: { farmId?: string; assignmentId?: string } = {},
  ) {
    const identity = { agentId, printerKey }
    const defaults = {
      register: { ...identity, confirmedLocalConfiguration: true },
      revoke: identity,
      edit: {
        ...identity,
        displayName: 'Mesa 2',
        groupName: null,
        location: null,
        sortOrder: null,
      },
    }[operation]
    return printerAssignments(
      {
        req: new Request(`${origin}/api/farms/synthetic/printers`, {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ ...defaults, ...body }),
        }),
        res: { headers: new Headers() },
      } as Parameters<typeof printerAssignments>[0],
      operation,
      { farmId, assignmentId, ...target },
      { auth, runtime: { ownership, inventory: { list } } },
    )
  }
  return { send, assignments, writes, begin, consumeLimit, ownershipCalls }
}

const operations: Operation[] = ['register', 'revoke', 'edit']
/** Register starts unowned; revoke and edit start from the active assignment. */
const seed = (operation: Operation) => (operation === 'register' ? [] : [row()])
const denied = {
  status: 403,
  message: 'Não foi possível autorizar esta solicitação.',
}

async function expectRefusal(
  f: ReturnType<typeof fixture>,
  attempt: () => Promise<unknown>,
  error: { status: number; message?: string } = denied,
) {
  const before = structuredClone(f.assignments)
  await expect(attempt()).rejects.toMatchObject(error)
  expect(f.writes).toEqual([])
  expect(f.assignments).toEqual(before)
}

describe('printer assignment role boundary', () => {
  const refused = [
    ['operator', { role: 'operator' as const, revokedAt: null }],
    ['viewer', { role: 'viewer' as const, revokedAt: null }],
    ['revoked owner', { role: 'owner' as const, revokedAt: 5 }],
    ['revoked admin', { role: 'admin' as const, revokedAt: 5 }],
    ['non-member', null],
  ] as const

  test.each(
    operations.flatMap((operation) =>
      refused.map(
        ([name, membership]) => [operation, name, membership] as const,
      ),
    ),
  )('%s refuses this caller: %s', async (operation, _name, membership) => {
    const f = fixture({ membership, assignments: seed(operation) })
    await expectRefusal(f, () => f.send(operation))
  })

  test.each(['owner', 'admin'] as const)(
    '%s can register and then revoke while history is retained',
    async (role) => {
      const f = fixture({ membership: { role, revokedAt: null } })
      const registered = await f.send('register')
      expect(registered).toEqual({
        assignmentId: expect.any(String),
        status: 'active',
      })
      const id = registered!.assignmentId as string
      await expect(f.send('revoke', {}, { assignmentId: id })).resolves.toEqual(
        { assignmentId: id, status: 'revoked' },
      )
      expect(f.writes).toEqual(['insert', 'revoke'])
      expect(f.assignments).toEqual([
        row({
          id,
          revokedAt: 20,
          revokedBy: 'account',
          displayName: null,
        }),
      ])
    },
  )
})

describe('printer assignment farm and Connector scope', () => {
  const existing = [
    row(),
    row({
      id: foreignAssignmentId,
      farmId: otherFarmId,
      agentId: foreignAgentId,
    }),
  ]

  test.each(operations)(
    '%s refuses a route farm the caller does not belong to',
    async (operation) => {
      const f = fixture({ assignments: existing })
      await expectRefusal(f, () =>
        f.send(
          operation,
          { agentId: foreignAgentId },
          { farmId: otherFarmId, assignmentId: foreignAssignmentId },
        ),
      )
    },
  )

  test.each(operations)(
    '%s refuses a Connector enrolled in another farm',
    async (operation) => {
      const f = fixture({ assignments: existing })
      await expectRefusal(f, () =>
        f.send(
          operation,
          { agentId: foreignAgentId },
          { assignmentId: foreignAssignmentId },
        ),
      )
    },
  )

  test.each(['revoke', 'edit'] as const)(
    '%s refuses an assignment ID that does not match the exact identity',
    async (operation) => {
      for (const [body, target] of [
        [{}, { assignmentId: foreignAssignmentId }],
        [{ agentId: otherAgentId }, {}],
        [{ printerKey: `${printerKey} ` }, {}],
        [{ printerKey: printerKey.toUpperCase() }, {}],
      ] as const) {
        const f = fixture({ assignments: existing })
        await expectRefusal(f, () => f.send(operation, body, target))
      }
    },
  )

  test.each(operations)(
    '%s never accepts a farm or role override from the body',
    async (operation) => {
      for (const body of [
        { farmId: otherFarmId },
        { farm_id: otherFarmId },
        { role: 'owner' },
        { accountId: 'other-account' },
      ]) {
        const f = fixture({ assignments: seed(operation) })
        await expectRefusal(f, () => f.send(operation, body), { status: 400 })
        expect(f.ownershipCalls()).toBe(0)
      }
    },
  )
})

describe('printer assignment malformed identity', () => {
  test.each(operations)(
    '%s refuses malformed printer keys before ownership storage',
    async (operation) => {
      for (const key of [
        '',
        'x'.repeat(129),
        'a\0b',
        '\ud800',
        'a\udc00',
        '\udc00\ud800',
        1,
        null,
        ['synthetic-printer'],
        { printerKey: 'synthetic-printer' },
        undefined,
      ]) {
        const f = fixture({ assignments: seed(operation) })
        await expectRefusal(f, () => f.send(operation, { printerKey: key }), {
          status: 400,
        })
        expect(f.ownershipCalls()).toBe(0)
      }
    },
  )

  test.each(operations)(
    '%s refuses malformed route or Connector IDs without storage access',
    async (operation) => {
      const routeTargets = [
        { farmId: 'not-a-uuid' },
        { farmId: `${farmId}/` },
        ...(operation === 'register'
          ? []
          : [{ assignmentId: 'not-a-uuid' }, { assignmentId: '' }]),
      ]
      for (const target of routeTargets) {
        const f = fixture({ assignments: seed(operation) })
        await expectRefusal(f, () => f.send(operation, {}, target), {
          status: 400,
        })
        expect(f.consumeLimit).not.toHaveBeenCalled()
        expect(f.ownershipCalls()).toBe(0)
      }
      const f = fixture({ assignments: seed(operation) })
      await expectRefusal(
        f,
        () => f.send(operation, { agentId: `${agentId} ` }),
        { status: 400 },
      )
      expect(f.ownershipCalls()).toBe(0)
    },
  )
})

describe('printer assignment uniqueness and retained history', () => {
  const conflict = {
    status: 409,
    message:
      'Esta chave já tem uma atribuição ativa. Atualize a lista antes de continuar.',
  }

  test('a second registration of an active identity changes nothing', async () => {
    const f = fixture({ assignments: [row()] })
    await expectRefusal(f, () => f.send('register'), conflict)
  })

  test('a lost uniqueness race is a conflict, without retry or leaked detail', async () => {
    const f = fixture({ insertError: '23505' })
    await expectRefusal(f, () => f.send('register'), conflict)
    expect(f.begin).toHaveBeenCalledTimes(1)
  })

  test('another storage failure is unavailable, without retry or leaked detail', async () => {
    const f = fixture({ insertError: '57014' })
    await expectRefusal(f, () => f.send('register'), {
      status: 503,
      message: 'Cadastro de impressoras indisponível. Tente novamente.',
    })
    expect(f.begin).toHaveBeenCalledTimes(1)
  })

  test('registration after revocation adds a new row and keeps the old one', async () => {
    const old = row({ revokedAt: 12, revokedBy: 'earlier-account' })
    const f = fixture({ assignments: [old] })
    const result = await f.send('register')
    expect(result?.assignmentId).not.toBe(assignmentId)
    expect(f.assignments).toHaveLength(2)
    expect(f.assignments[0]).toEqual(old)
  })

  test('repeating a revocation preserves when and by whom it was revoked', async () => {
    const old = row({ revokedAt: 12, revokedBy: 'earlier-account' })
    const f = fixture({ assignments: [old] })
    await expect(f.send('revoke')).resolves.toEqual({
      assignmentId,
      status: 'revoked',
    })
    expect(f.writes).toEqual([])
    expect(f.assignments).toEqual([old])
  })

  test('revoking a stale ID cannot revoke the replacement assignment', async () => {
    const replacement = row({ id: foreignAssignmentId })
    const old = row({ revokedAt: 12, revokedBy: 'earlier-account' })
    const f = fixture({ assignments: [old, replacement] })
    await expect(f.send('revoke')).resolves.toEqual({
      assignmentId,
      status: 'revoked',
    })
    expect(f.writes).toEqual([])
    expect(f.assignments).toEqual([old, replacement])
  })

  test('a revoked assignment cannot be edited back into use', async () => {
    const f = fixture({
      assignments: [row({ revokedAt: 12, revokedBy: 'earlier-account' })],
    })
    await expectRefusal(f, () => f.send('edit'))
  })

  test('a revoked Connector accepts cleanup but no new registration', async () => {
    const registration = fixture({ enrollment: 'revoked' })
    await expectRefusal(registration, () => registration.send('register'))

    const cleanup = fixture({ enrollment: 'revoked', assignments: [row()] })
    await expect(cleanup.send('revoke')).resolves.toEqual({
      assignmentId,
      status: 'revoked',
    })
    expect(cleanup.writes).toEqual(['revoke'])
  })
})
