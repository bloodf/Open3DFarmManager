import { useSession } from 'nuxt/server'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { connectorInventory } from '../../apps/farm/server/services/connector-inventory.ts'
import type {
  InventoryConnector,
  InventoryFailure,
  PostgresConnectorInventory,
} from '../../apps/farm/server/storage/postgres-connector-inventory.ts'
import {
  SESSION_COOKIE_ATTRIBUTES,
  SESSION_COOKIE_NAME,
} from '../../apps/farm/server/utils/auth/boundary.ts'
import type { AuthRuntime } from '../../apps/farm/server/utils/auth/runtime.ts'
import { MemorySessionRepository } from '../helpers/memory-session-repository.ts'

// Unit doubles only: cookie sealing is real; both runtimes are replaced, so no
// database pool can be constructed from this file.
const runtimes = vi.hoisted(() => ({
  auth: vi.fn<() => unknown>(),
  storage: vi.fn<() => unknown>(),
}))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: runtimes.auth,
}))
vi.mock('../../apps/farm/server/utils/connector-inventory/runtime.ts', () => ({
  connectorInventoryRuntime: runtimes.storage,
}))

const origin = 'https://farm.example.invalid'
const farmId = '12345678-1234-4234-8234-123456789abc'
const otherFarmId = '22345678-1234-4234-8234-123456789abc'
const cursor = '32345678-1234-4234-8234-123456789abc'

const auth: AuthRuntime = {
  origin,
  cookie: {
    name: SESSION_COOKIE_NAME,
    password: 'synthetic-inventory-key-used-only-by-this-test',
    maxAge: 60,
    cookie: { ...SESSION_COOKIE_ATTRIBUTES },
  },
  sessions: new MemorySessionRepository([], []),
  credentials: {
    consumeLimit: async () => false,
    find: async () => null,
    issue: async () => null,
  },
  idleTimeoutMs: 12_345,
  lifetimeMs: 60_000,
}

function event(headers: Record<string, string> = {}, query = '') {
  return {
    req: new Request(`${origin}/api/farms${query}`, { headers }),
    res: { status: 200, statusText: 'OK', headers: new Headers() },
  }
}

/** Seals data with the real session adapter and returns `name=value`. */
async function seal(
  data: Record<string, unknown>,
  config: AuthRuntime['cookie'] = auth.cookie,
) {
  const e = event()
  await (await useSession(e, config)).update(data)
  return e.res.headers.getSetCookie().at(-1)!.split(';')[0]!
}

function storageDouble() {
  const listFarms = vi.fn<PostgresConnectorInventory['listFarms']>(
    async () => ({ ok: true, farms: [], nextAfter: null }),
  )
  const listConnectors = vi.fn<PostgresConnectorInventory['listConnectors']>(
    async () => ({ ok: true, connectors: [], nextAfter: null }),
  )
  const storage = {
    listFarms,
    listConnectors,
  } as unknown as PostgresConnectorInventory
  return { listFarms, listConnectors, dependencies: { auth, storage } }
}

function expectUncacheable(e: ReturnType<typeof event>) {
  expect(e.res.headers.get('Cache-Control')).toBe('no-store')
  expect(e.res.headers.get('Pragma')).toBe('no-cache')
}

beforeEach(() => {
  runtimes.auth.mockReset()
  runtimes.storage.mockReset()
})

describe('malformed requests are refused before inventory storage', () => {
  test.each([
    ['empty', ''],
    ['not a UUID', 'farm'],
    ['upper case', farmId.toUpperCase()],
    ['unhyphenated', farmId.replaceAll('-', '')],
    ['padded', ` ${farmId}`],
    ['newline terminated', `${farmId}\n`],
    ['suffixed', `${farmId}/connectors`],
    ['a list', `${farmId},${otherFarmId}`],
  ])('a %s farm id', async (_name, malformed) => {
    const e = event()
    await expect(connectorInventory(e, malformed)).rejects.toMatchObject({
      status: 400,
      message: 'Farm inválida.',
    })
    expectUncacheable(e)
    expect(runtimes.auth).not.toHaveBeenCalled()
    expect(runtimes.storage).not.toHaveBeenCalled()
  })

  test.each([
    `farmId=${otherFarmId}`,
    'sessionRecordId=other',
    'accountId=other',
    'idleTimeoutMs=999999999',
    'limit=51',
    `after=${cursor}%0A`,
    `limit=1&after=${cursor}&after=${cursor}`,
  ])('a query of %s cannot widen or rebind the read', async (query) => {
    for (const route of [undefined, farmId]) {
      const e = event({}, `?${query}`)
      await expect(connectorInventory(e, route)).rejects.toMatchObject({
        status: 400,
        message: 'Paginação inválida.',
      })
      expectUncacheable(e)
    }
    expect(runtimes.auth).not.toHaveBeenCalled()
    expect(runtimes.storage).not.toHaveBeenCalled()
  })
})

describe('only the sealed session cookie authenticates a read', () => {
  const rejected: [string, () => Promise<Record<string, string>>][] = [
    ['no credential', async () => ({})],
    [
      'a connector bearer credential',
      async () => ({
        authorization: 'Bearer synthetic-connector-credential',
        'x-agent-id': cursor,
        'x-farm-id': farmId,
      }),
    ],
    [
      'an unsealed record id',
      async () => ({ cookie: `${SESSION_COOKIE_NAME}=current` }),
    ],
    [
      'a seal made with another secret',
      async () => ({
        cookie: await seal(
          { sessionRecordId: 'current' },
          {
            ...auth.cookie,
            password: 'another-synthetic-product-key-for-this-test',
          },
        ),
      }),
    ],
    ['a seal without a record id', async () => ({ cookie: await seal({}) })],
    [
      'an overlong sealed record id',
      async () => ({
        cookie: await seal({ sessionRecordId: 'a'.repeat(129) }),
      }),
    ],
    [
      'a sealed record id outside the alphabet',
      async () => ({ cookie: await seal({ sessionRecordId: "a' OR '1" }) }),
    ],
  ]

  test.each(rejected)(
    '%s is refused before the inventory runtime is resolved',
    async (_name, headers) => {
      runtimes.auth.mockReturnValue(auth)
      for (const route of [undefined, farmId]) {
        const e = event(await headers())
        await expect(connectorInventory(e, route)).rejects.toMatchObject({
          status: 401,
        })
        expectUncacheable(e)
      }
      expect(runtimes.storage).not.toHaveBeenCalled()
    },
  )

  test('an authenticated read resolves the configured runtimes', async () => {
    const storage = storageDouble()
    runtimes.auth.mockReturnValue(auth)
    runtimes.storage.mockReturnValue(storage.dependencies.storage)
    const cookie = await seal({ sessionRecordId: 'current' })
    await expect(connectorInventory(event({ cookie }))).resolves.toEqual({
      farms: [],
      nextAfter: null,
    })
    expect(storage.listFarms).toHaveBeenCalledOnce()
  })

  test('a disabled inventory runtime refuses an authenticated read', async () => {
    const refusal = Object.assign(new Error('Inventário indisponível.'), {
      status: 404,
    })
    runtimes.auth.mockReturnValue(auth)
    runtimes.storage.mockImplementation(() => {
      throw refusal
    })
    const cookie = await seal({ sessionRecordId: 'current' })
    await expect(connectorInventory(event({ cookie }), farmId)).rejects.toBe(
      refusal,
    )
  })
})

describe('farm and session binding', () => {
  test('a connector read is bound to the route farm and the sealed session', async () => {
    const storage = storageDouble()
    for (const [sessionRecordId, route] of [
      ['first-session', farmId],
      ['second-session', otherFarmId],
    ] as const) {
      const cookie = await seal({ sessionRecordId, farmId: cursor })
      await connectorInventory(
        event({ cookie, 'x-farm-id': cursor }, `?limit=7&after=${cursor}`),
        route,
        storage.dependencies,
      )
      expect(storage.listConnectors.mock.lastCall).toStrictEqual([
        {
          limit: 7,
          after: cursor,
          sessionRecordId,
          policy: { idleTimeoutMs: 12_345 },
          farmId: route,
        },
      ])
    }
    expect(storage.listConnectors).toHaveBeenCalledTimes(2)
    expect(storage.listFarms).not.toHaveBeenCalled()
    expect(runtimes.auth).not.toHaveBeenCalled()
    expect(runtimes.storage).not.toHaveBeenCalled()
  })

  test('a farm list carries no farm scope and never reads connectors', async () => {
    const storage = storageDouble()
    const cookie = await seal({ sessionRecordId: 'current' })
    await connectorInventory(event({ cookie }), undefined, storage.dependencies)
    expect(storage.listFarms.mock.calls).toStrictEqual([
      [
        {
          limit: 20,
          after: null,
          sessionRecordId: 'current',
          policy: { idleTimeoutMs: 12_345 },
        },
      ],
    ])
    expect(storage.listConnectors).not.toHaveBeenCalled()
  })
})

describe('storage answers', () => {
  const failures: [InventoryFailure['reason'], number, string][] = [
    ['invalid-input', 400, 'Solicitação inválida.'],
    ['unauthorized', 401, 'Entre novamente para consultar suas farms.'],
    ['forbidden', 404, 'Farm indisponível para esta conta.'],
    ['storage-unavailable', 503, 'Inventário indisponível. Tente novamente.'],
  ]

  test.each(failures)(
    '%s becomes status %i without a retry or a substitute list',
    async (reason, status, message) => {
      const storage = storageDouble()
      storage.listFarms.mockResolvedValue({ ok: false, reason })
      storage.listConnectors.mockResolvedValue({ ok: false, reason })
      const cookie = await seal({ sessionRecordId: 'current' })
      for (const route of [undefined, farmId]) {
        const e = event({ cookie })
        await expect(
          connectorInventory(e, route, storage.dependencies),
        ).rejects.toMatchObject({ status, message })
        expectUncacheable(e)
      }
      expect(storage.listFarms).toHaveBeenCalledOnce()
      expect(storage.listConnectors).toHaveBeenCalledOnce()
    },
  )

  test('every enrollment status and the continuation cursor are preserved', async () => {
    const connectors: InventoryConnector[] = (
      ['pending', 'approved', 'revoked'] as const
    ).map((status, index) => ({
      agentId: `${index}2345678-1234-4234-8234-123456789abc`,
      fingerprint: `synthetic-${status}`,
      status,
    }))
    const storage = storageDouble()
    storage.listConnectors.mockResolvedValue({
      ok: true,
      connectors: structuredClone(connectors),
      nextAfter: cursor,
    })
    const cookie = await seal({ sessionRecordId: 'current' })
    const e = event({ cookie }, '?limit=3')
    await expect(
      connectorInventory(e, farmId, storage.dependencies),
    ).resolves.toStrictEqual({ connectors, nextAfter: cursor })
    expectUncacheable(e)
  })

  test('an empty page stays an empty page rather than a refusal', async () => {
    const storage = storageDouble()
    const cookie = await seal({ sessionRecordId: 'current' })
    await expect(
      connectorInventory(event({ cookie }), undefined, storage.dependencies),
    ).resolves.toStrictEqual({ farms: [], nextAfter: null })
    await expect(
      connectorInventory(event({ cookie }), farmId, storage.dependencies),
    ).resolves.toStrictEqual({ connectors: [], nextAfter: null })
  })
})
