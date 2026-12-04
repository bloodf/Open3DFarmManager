import { createError } from 'nuxt/server'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { spoolSlotsFeature } from '../../apps/farm/server/services/spool-slots-http.ts'
import { spoolSlotsRuntime } from '../../apps/farm/server/services/spool-slots.ts'
import { SlotAccessError } from '../../apps/farm/server/storage/postgres-spool-slot-access.ts'

/*
 * Boundary between the slot routes and their production runtime. The database
 * login, the repositories and the session are fakes; nothing connects anywhere.
 */
const fake = vi.hoisted(() => ({
  login: vi.fn<() => Promise<unknown>>(),
  driver: vi.fn(),
  built: [] as [string, unknown][],
  authorize: vi.fn<(authority: unknown) => Promise<string>>(),
  list: vi.fn<(input: unknown) => Promise<unknown[]>>(),
  assign: vi.fn<(input: object) => Promise<object | null>>(),
  unassign: vi.fn<(input: unknown) => Promise<boolean>>(),
}))

vi.mock('postgres', () => ({ default: fake.driver }))
vi.mock('../../apps/farm/server/services/spool-drying.ts', () => ({
  spoolFeaturesSql: fake.login,
}))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: () => ({ idleTimeoutMs: 60000 }),
}))
vi.mock('../../apps/farm/server/services/authenticated-session.ts', () => ({
  authResponse: () => {},
  mutation: () => {},
  sealedSessionRecordId: async () => 'session-record',
}))
vi.mock(
  '../../apps/farm/server/storage/postgres-spool-slot-access.ts',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    PostgresSpoolSlotAccess: class {
      authorize = fake.authorize
      constructor(sql: unknown) {
        fake.built.push(['access', sql])
      }
    },
  }),
)
vi.mock('../../apps/farm/server/storage/postgres-spool-slots.ts', () => ({
  PostgresSpoolSlots: class {
    list = fake.list
    assign = fake.assign
    unassign = fake.unassign
    constructor(sql: unknown) {
      fake.built.push(['slots', sql])
    }
  },
}))

const farmId = '11111111-1111-4111-8111-111111111111'
const otherFarm = '44444444-4444-4444-8444-444444444444'
const printerId = '22222222-2222-4222-8222-222222222222'
const slot = { printerId, slotKind: 'toolhead', slotIndex: 1 }
const assignment = { spoolId: 7, ...slot }
const ops = ['list', 'assign', 'unassign'] as const
type Op = (typeof ops)[number]

/** Stands in for the validated login: any query on it fails the test. */
const handle = vi.fn(() => {
  throw new Error('The runtime must not query')
})

function call(op: Op, body?: unknown, query = '') {
  const url = `https://farm.example.invalid/slots${query}`
  return spoolSlotsFeature(
    {
      req:
        op === 'list'
          ? new Request(url)
          : new Request(url, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(
                body ?? (op === 'assign' ? assignment : slot),
              ),
            }),
      res: { headers: new Headers() },
    },
    farmId,
    op,
  )
}

function expectNoStorage() {
  expect(fake.list).not.toHaveBeenCalled()
  expect(fake.assign).not.toHaveBeenCalled()
  expect(fake.unassign).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.resetAllMocks()
  fake.built.length = 0
  fake.login.mockResolvedValue(handle)
  fake.authorize.mockResolvedValue('operator')
  fake.list.mockResolvedValue([])
  fake.assign.mockImplementation(async (input) => ({ ...input }))
  fake.unassign.mockResolvedValue(true)
})

describe('spoolSlotsRuntime', () => {
  test('hands out the validated feature login untouched', async () => {
    const runtime = await spoolSlotsRuntime()
    expect(Object.keys(runtime)).toEqual(['sql'])
    expect(runtime.sql).toBe(handle)
    expect(handle).not.toHaveBeenCalled()
    expect(fake.driver).not.toHaveBeenCalled()
  })

  test('asks for the login on every call instead of keeping a stale one', async () => {
    const next = vi.fn()
    fake.login.mockResolvedValueOnce(handle).mockResolvedValueOnce(next)
    expect((await spoolSlotsRuntime()).sql).toBe(handle)
    expect((await spoolSlotsRuntime()).sql).toBe(next)
    expect(fake.login).toHaveBeenCalledTimes(2)
  })

  test.each([404, 503])(
    'passes a %i refusal through without retry or fallback',
    async (status) => {
      const refusal = createError({ status, message: 'Recurso indisponível.' })
      fake.login.mockRejectedValue(refusal)
      await expect(spoolSlotsRuntime()).rejects.toBe(refusal)
      expect(fake.login).toHaveBeenCalledTimes(1)
      expect(fake.driver).not.toHaveBeenCalled()
    },
  )
})

describe('slot routes on the production runtime', () => {
  test('build both repositories on the validated login', async () => {
    await expect(call('list')).resolves.toEqual({ assignments: [] })
    expect(fake.built).toHaveLength(2)
    expect(Object.fromEntries(fake.built)).toEqual({
      access: handle,
      slots: handle,
    })
  })

  test.each(ops)(
    '%s reaches no repository when the login is refused',
    async (op) => {
      for (const status of [404, 503]) {
        fake.login.mockRejectedValueOnce(
          createError({ status, message: 'Recurso indisponível.' }),
        )
        await expect(call(op)).rejects.toMatchObject({ status })
      }
      expect(fake.login).toHaveBeenCalledTimes(2)
      expect(fake.built).toEqual([])
      expect(fake.authorize).not.toHaveBeenCalled()
      expectNoStorage()
    },
  )

  test.each(ops)('%s stops at a cross-farm refusal', async (op) => {
    fake.authorize.mockRejectedValue(new SlotAccessError(404))
    await expect(call(op)).rejects.toMatchObject({
      status: 404,
      message: 'Solicitação indisponível.',
    })
    expect(fake.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ farmId }),
    )
    expectNoStorage()
  })

  test("hides another farm's spool or printer and does not retry", async () => {
    fake.assign.mockRejectedValue(
      Object.assign(new Error('violates foreign key constraint'), {
        code: '23503',
      }),
    )
    await expect(call('assign')).rejects.toMatchObject({
      status: 404,
      message: 'Solicitação indisponível.',
    })
    expect(fake.assign).toHaveBeenCalledTimes(1)
  })

  test.each(ops)(
    '%s reports an uncertain storage failure once, without detail',
    async (op) => {
      fake[op].mockRejectedValue(new Error('connection reset by peer'))
      await expect(call(op)).rejects.toMatchObject({
        status: 503,
        message: 'Recurso indisponível.',
      })
      expect(fake[op]).toHaveBeenCalledTimes(1)
    },
  )
})

const badSlots: [string, object][] = [
  ['an unknown slot kind', { slotKind: 'tool' }],
  ['a missing slot kind', { slotKind: undefined }],
  ['a negative index', { slotIndex: -1 }],
  ['an index above 1024', { slotIndex: 1025 }],
  ['a fractional index', { slotIndex: 1.5 }],
  ['a textual index', { slotIndex: '1' }],
  ['an unknown index', { slotIndex: null }],
  ['a malformed printer', { printerId: 'printer-1' }],
  ['a farm in the body', { farmId: otherFarm }],
  // Slots carry no measurements, so none is accepted or silently dropped.
  ['a measurement field', { remainingWeightG: null }],
]
const badSpools: [string, object][] = [
  ['a missing spool', { spoolId: undefined }],
  ['an unknown spool', { spoolId: null }],
  ['spool zero', { spoolId: 0 }],
  ['a fractional spool', { spoolId: 1.5 }],
  ['a textual spool', { spoolId: '7' }],
  ['an unsafe spool number', { spoolId: Number.MAX_SAFE_INTEGER + 1 }],
]
const invalidRequest = { status: 400, message: 'Solicitação inválida.' }

describe('slot assignment input', () => {
  test.each([...badSlots, ...badSpools])(
    'assign refuses %s',
    async (_, bad) => {
      await expect(
        call('assign', { ...assignment, ...bad }),
      ).rejects.toMatchObject(invalidRequest)
      expectNoStorage()
    },
  )

  test.each([...badSlots, ['a spool number', { spoolId: 7 }] as const])(
    'unassign refuses %s',
    async (_, bad) => {
      await expect(call('unassign', { ...slot, ...bad })).rejects.toMatchObject(
        invalidRequest,
      )
      expectNoStorage()
    },
  )

  test.each(['printer', 'ams', 'toolhead'])(
    'accepts both index limits of a %s slot under the path farm',
    async (slotKind) => {
      for (const slotIndex of [0, 1024]) {
        const input = { ...assignment, slotKind, slotIndex }
        await expect(call('assign', input)).resolves.toEqual({
          assignment: { farmId, ...input },
        })
        const target = { printerId, slotKind, slotIndex }
        await expect(call('unassign', target)).resolves.toEqual({
          unassigned: true,
        })
        expect(fake.unassign).toHaveBeenLastCalledWith({ farmId, ...target })
      }
    },
  )

  test('does not report success when storage assigns nothing', async () => {
    fake.assign.mockResolvedValue(null)
    await expect(call('assign')).rejects.toMatchObject(invalidRequest)
  })

  test('reports an already empty slot as not unassigned', async () => {
    fake.unassign.mockResolvedValue(false)
    await expect(call('unassign')).resolves.toEqual({ unassigned: false })
  })
})

describe('slot list filters', () => {
  test.each([
    `?printerId=${printerId}&printerId=${printerId}`,
    '?spoolId=7&spoolId=8',
    '?printerId=printer-1',
    '?spoolId=-1',
    '?spoolId=1.5',
    `?spoolId=${'1'.repeat(17)}`,
    // A spool record id is a positive safe integer, so these name no spool and
    // must not be rounded into a filter that reads storage.
    '?spoolId=0',
    `?spoolId=${'0'.repeat(16)}`,
    `?spoolId=${Number.MAX_SAFE_INTEGER + 1}`,
    '?spoolId=9007199254740993',
    `?spoolId=${'9'.repeat(16)}`,
  ])('refuses %s before storage', async (query) => {
    await expect(call('list', undefined, query)).rejects.toMatchObject(
      invalidRequest,
    )
    expectNoStorage()
  })

  const filterableSpools: [string, string, number][] = [
    ['an ordinary spool', '7', 7],
    ['a leading-zero spelling', '007', 7],
    [
      'the largest safe spool id',
      String(Number.MAX_SAFE_INTEGER),
      Number.MAX_SAFE_INTEGER,
    ],
  ]
  test.each(filterableSpools)(
    'filters by %s with its exact id',
    async (_, value, expected) => {
      await expect(
        call('list', undefined, `?spoolId=${value}`),
      ).resolves.toEqual({ assignments: [] })
      expect(fake.list).toHaveBeenCalledTimes(1)
      expect(fake.list).toHaveBeenCalledWith({ farmId, spoolId: expected })
    },
  )

  test('keeps the path farm and treats empty filters as absent', async () => {
    await call('list', undefined, `?farmId=${otherFarm}&printerId=&spoolId=`)
    expect(fake.list).toHaveBeenCalledWith({ farmId })
  })
})
