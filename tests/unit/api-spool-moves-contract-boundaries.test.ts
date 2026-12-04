// SPDX-License-Identifier: AGPL-3.0-or-later
// Spool move boundaries with in-process doubles only: no database, no SQL
// execution, no server. The "pool" below records statement text and answers
// with fixed rows, so these tests show which writes would have been issued.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { spoolMoves } from '../../apps/farm/server/services/spool-moves.ts'
import {
  SpoolMoveError,
  type SpoolMoves,
} from '../../apps/farm/server/storage/postgres-spool-moves.ts'
import { SESSION_COOKIE_NAME } from '../../apps/farm/server/utils/auth/boundary.ts'
import type { AuthRuntime } from '../../apps/farm/server/utils/auth/runtime.ts'

const doubles = vi.hoisted(() => ({
  sealed: undefined as unknown,
  useSession: vi.fn(),
  authRuntime: vi.fn(),
  spoolLibraryPool: vi.fn(),
}))

vi.mock('nuxt/server', () => ({
  createError: (input: { message: string }) =>
    Object.assign(new Error(input.message), input),
  useSession: doubles.useSession,
  useRuntimeConfig: () => {
    throw new Error('runtime configuration is not available here')
  },
  getCookie: () => undefined,
  getRequestIP: () => undefined,
}))
vi.mock('../../apps/farm/server/utils/auth/runtime.ts', () => ({
  authRuntime: doubles.authRuntime,
}))
vi.mock('../../apps/farm/server/utils/spool-library/runtime.ts', () => ({
  spoolLibraryPool: doubles.spoolLibraryPool,
}))

const origin = 'https://farm.example.invalid'
const farmA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const farmB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const printer = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const auth = {
  origin,
  cookie: { name: SESSION_COOKIE_NAME, password: 'unused-by-the-double' },
  idleTimeoutMs: 60_000,
} as AuthRuntime
const cookie = `${SESSION_COOKIE_NAME}=sealed`
const here = { to: 'location', location: 'Estante' }

beforeEach(() => {
  doubles.sealed = 'session-1'
  doubles.useSession.mockReset()
  doubles.useSession.mockImplementation(async () => ({
    data: { sessionRecordId: doubles.sealed },
  }))
  doubles.authRuntime.mockReset().mockReturnValue(auth)
  doubles.spoolLibraryPool.mockReset()
})

function post(
  body: unknown,
  headers: Record<string, string> = {},
  omit: string[] = [],
) {
  const all = new Headers({
    cookie,
    origin,
    'content-type': 'application/json',
    ...headers,
  })
  for (const name of omit) all.delete(name)
  return {
    req: new Request(`${origin}/api/move`, {
      method: 'POST',
      headers: all,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    res: { headers: new Headers() },
  }
}
const get = (headers: Record<string, string> = { cookie }) => ({
  req: new Request(`${origin}/api/moves`, { headers }),
  res: { headers: new Headers() },
})

function spyStore() {
  const move = vi.fn<SpoolMoves['move']>(async () => ({
    moved: true,
    identity: null,
    farmId: farmA,
    spoolId: 7,
  }))
  const history = vi.fn<SpoolMoves['history']>(async () => ({
    identity: null,
    moves: [],
  }))
  return { move, history }
}
const untouched = (moves: ReturnType<typeof spyStore>) => {
  expect(moves.move).not.toHaveBeenCalled()
  expect(moves.history).not.toHaveBeenCalled()
  expect(doubles.spoolLibraryPool).not.toHaveBeenCalled()
}

describe('requests refused before storage', () => {
  test.each([
    ['missing origin', {}, ['origin']],
    ['another origin', { origin: 'https://evil.example.invalid' }, []],
    ['opaque origin', { origin: 'null' }, []],
  ])(
    'a move with %s is a 403 before the session is read',
    async (_label, headers, omit) => {
      const moves = spyStore()
      const event = post(here, headers, omit)
      await expect(
        spoolMoves(event, farmA, '7', 'move', { auth, moves }),
      ).rejects.toMatchObject({ status: 403 })
      expect(doubles.useSession).not.toHaveBeenCalled()
      expect(event.req.bodyUsed).toBe(false)
      expect(event.res.headers.get('cache-control')).toBe('no-store')
      untouched(moves)
    },
  )

  test.each([
    ['no cookie', '', 'session-1'],
    ['an empty cookie', `${SESSION_COOKIE_NAME}=`, 'session-1'],
    ['a cookie that seals nothing', cookie, undefined],
    ['a malformed session ID', cookie, 'bad id'],
    ['a non-string session ID', cookie, 42],
  ])(
    '%s is a 401 for both operations, even with invalid input',
    async (_label, header, sealed) => {
      doubles.sealed = sealed
      const moves = spyStore()
      const event = post({ to: 'nowhere' }, { cookie: header })
      await expect(
        spoolMoves(event, undefined, '0', 'move', { auth, moves }),
      ).rejects.toMatchObject({ status: 401 })
      expect(event.req.bodyUsed).toBe(false)
      await expect(
        spoolMoves(get({ cookie: header }), farmA, '7', 'history', {
          auth,
          moves,
        }),
      ).rejects.toMatchObject({ status: 401 })
      untouched(moves)
    },
  )

  test.each([
    [undefined, '7'],
    ['', '7'],
    [farmA, undefined],
    [farmA, ''],
    [farmA, '0'],
    [farmA, '07'],
    [farmA, '-7'],
    [farmA, '7.5'],
    [farmA, '7e3'],
    [farmA, ' 7'],
    [farmA, '7\n'],
    [farmA, '10000000000000000'],
  ])('farm %j with spool %j is a 400', async (farmId, spoolId) => {
    const moves = spyStore()
    for (const [event, op] of [
      [post(here), 'move'],
      [get(), 'history'],
    ] as const)
      await expect(
        spoolMoves(event, farmId, spoolId, op, { auth, moves }),
      ).rejects.toMatchObject({
        status: 400,
        message: 'Solicitação inválida.',
      })
    untouched(moves)
  })

  const slot = {
    to: 'slot',
    printerId: printer,
    slotKind: 'ams',
    slotIndex: 0,
  }
  test.each([
    ['an empty object', {}],
    ['an unknown destination', { to: 'nowhere' }],
    ['a location move without a location', { to: 'location' }],
    ['a numeric location', { to: 'location', location: 1 }],
    ['an oversized location', { to: 'location', location: 'x'.repeat(257) }],
    ['a source farm override', { ...here, farmId: farmB }],
    ['a spool override', { ...here, spoolId: 1 }],
    ['a session override', { ...here, sessionRecordId: 'session-2' }],
    ['a slot without a printer', { ...slot, printerId: undefined }],
    ['a printer that is not a UUID', { ...slot, printerId: 'sim-1' }],
    ['an unknown slot kind', { ...slot, slotKind: 'drybox' }],
    ['a negative slot', { ...slot, slotIndex: -1 }],
    ['a slot past the limit', { ...slot, slotIndex: 1025 }],
    ['a fractional slot', { ...slot, slotIndex: 0.5 }],
    ['a textual slot', { ...slot, slotIndex: '0' }],
    ['a slot in another farm', { ...slot, farmId: farmB }],
    ['a farm move without a farm', { to: 'farm' }],
    ['a farm that is not a UUID', { to: 'farm', farmId: 'b' }],
    ['a farm move to a slot', { to: 'farm', farmId: farmB, slotIndex: 0 }],
    ['an array', [here]],
    ['broken JSON', '{"to":'],
  ])('%s is a 400', async (_label, body) => {
    const moves = spyStore()
    await expect(
      spoolMoves(post(body), farmA, '7', 'move', { auth, moves }),
    ).rejects.toMatchObject({ status: 400 })
    untouched(moves)
  })

  test.each([
    ['a form body', { 'content-type': 'text/plain' }, here, 415],
    ['an encoded body', { 'content-encoding': 'gzip' }, here, 415],
    ['an oversized body', {}, { to: 'x'.repeat(8192) }, 413],
  ])('%s is refused', async (_label, headers, body, status) => {
    const moves = spyStore()
    await expect(
      spoolMoves(post(body, headers), farmA, '7', 'move', { auth, moves }),
    ).rejects.toMatchObject({ status })
    untouched(moves)
  })
})

describe('what reaches storage', () => {
  const authority = {
    farmId: farmA,
    sessionRecordId: 'session-1',
    policy: { idleTimeoutMs: 60_000 },
  }

  test.each([
    [{ to: 'location', location: null }],
    [{ to: 'location', location: 'x'.repeat(256) }],
    [{ to: 'slot', printerId: printer, slotKind: 'printer', slotIndex: 0 }],
    [{ to: 'slot', printerId: printer, slotKind: 'toolhead', slotIndex: 1024 }],
    [{ to: 'farm', farmId: farmB }],
    [{ to: 'farm', farmId: farmB, location: null }],
  ])('%j moves with path farm and sealed session', async (target) => {
    const moves = spyStore()
    const event = post(target)
    await spoolMoves(event, farmA, '7', 'move', { auth, moves })
    expect(moves.move.mock.calls).toEqual([[authority, 7, target]])
    expect(moves.history).not.toHaveBeenCalled()
    expect(event.res.headers.get('cache-control')).toBe('no-store')
  })

  test('destination IDs are lowercased', async () => {
    const moves = spyStore()
    for (const target of [
      { to: 'farm', farmId: farmB.toUpperCase() },
      {
        to: 'slot',
        printerId: printer.toUpperCase(),
        slotKind: 'ams',
        slotIndex: 1,
      },
    ])
      await spoolMoves(post(target), farmA, '7', 'move', { auth, moves })
    expect(moves.move.mock.calls.map((call) => call[2])).toMatchObject([
      { farmId: farmB },
      { printerId: printer },
    ])
  })

  test('history only reads, and needs no origin', async () => {
    const moves = spyStore()
    await expect(
      spoolMoves(get(), farmA, '7', 'history', { auth, moves }),
    ).resolves.toEqual({ identity: null, moves: [] })
    expect(moves.history.mock.calls).toEqual([[authority, 7]])
    expect(moves.move).not.toHaveBeenCalled()
  })

  test.each([
    [400, 400, 'Solicitação inválida.'],
    [401, 401, 'Entre novamente para continuar.'],
    [403, 403, 'Seu papel na farm não permite mover bobinas.'],
    [404, 404, 'Bobina, impressora ou farm indisponível para esta conta.'],
    [
      409,
      409,
      'A bobina está arquivada ou já foi movida. Atualize a lista e confira.',
    ],
    [
      418,
      418,
      'Não foi possível mover a bobina agora. Confira antes de tentar de novo.',
    ],
  ])(
    'a storage refusal %i is answered once with %i',
    async (refusal, status, message) => {
      const moves = spyStore()
      moves.move.mockRejectedValue(new SpoolMoveError(refusal as 400))
      await expect(
        spoolMoves(post(here), farmA, '7', 'move', { auth, moves }),
      ).rejects.toMatchObject({ status, message })
      expect(moves.move).toHaveBeenCalledTimes(1)
    },
  )

  test('an uncertain failure is a 503 that is not retried or leaked', async () => {
    const moves = spyStore()
    moves.move.mockRejectedValue(new Error('connection to db.internal lost'))
    await expect(
      spoolMoves(post(here), farmA, '7', 'move', { auth, moves }),
    ).rejects.toMatchObject({
      status: 503,
      message:
        'Não foi possível mover a bobina agora. Confira antes de tentar de novo.',
    })
    expect(moves.move).toHaveBeenCalledTimes(1)
  })

  test('an unavailable library keeps its own status', async () => {
    const closed = Object.assign(new Error('disabled'), { status: 404 })
    doubles.spoolLibraryPool.mockRejectedValue(closed)
    await expect(spoolMoves(post(here), farmA, '7', 'move')).rejects.toBe(
      closed,
    )
  })
})

interface World {
  session: Record<string, unknown> | null
  account: Record<string, unknown> | null
  memberships: Record<string, { role: string; revoked_at: number | null }>
  spool: { archived: boolean } | null
  printer: boolean
}

function world(overrides: Partial<World> = {}): World {
  const now = Date.now()
  return {
    session: {
      id: 'session-1',
      accountId: 'account-1',
      accountVersion: 0,
      createdAt: now - 1000,
      lastSeenAt: now - 1000,
      absoluteExpiresAt: now + 3_600_000,
      revokedAt: null,
    },
    account: { id: 'account-1', sessionVersion: 0, disabled: false },
    memberships: {
      [farmA]: { role: 'operator', revoked_at: null },
      [farmB]: { role: 'owner', revoked_at: null },
    },
    spool: { archived: false },
    printer: true,
    ...overrides,
  }
}

/** Installs the default dependencies over a recording stand-in for the pool. */
function pool(state: World) {
  const statements: string[] = []
  const rows = (text: string, values: unknown[]): unknown[] => {
    if (text.includes('FROM farm.session_accounts'))
      return state.account ? [state.account] : []
    if (text.includes('FROM farm.account_sessions'))
      return state.session ? [state.session] : []
    if (text.includes('FROM farm.memberships')) {
      const held = state.memberships[values[0] as string]
      return held ? [held] : []
    }
    if (text.includes('FROM farm.spools WHERE'))
      return state.spool
        ? [{ location: 'Gaveta', filamentId: 1, ...state.spool }]
        : []
    if (text.includes('FROM farm.printer_assignments'))
      return state.printer ? [{}] : []
    return []
  }
  const sql = Object.assign(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?').trim()
      statements.push(text)
      return rows(text, values)
    },
    {
      begin: vi.fn(
        async (work: (tx: unknown) => Promise<unknown>): Promise<unknown> =>
          work(sql),
      ),
      json: (value: unknown) => value,
    },
  )
  doubles.spoolLibraryPool.mockResolvedValue(sql)
  return {
    begin: sql.begin,
    statements,
    writes: () =>
      statements.filter((text) =>
        /\b(INSERT INTO|DELETE FROM)\b|^UPDATE\b/.test(text),
      ),
  }
}

const toB = { to: 'farm', farmId: farmB }
const toSlot = {
  to: 'slot',
  printerId: printer,
  slotKind: 'ams',
  slotIndex: 0,
}

describe('refused moves issue no write', () => {
  test('control: an allowed move does write', async () => {
    const db = pool(world())
    await expect(
      spoolMoves(post(here), farmA, '7', 'move'),
    ).resolves.toMatchObject({ moved: true, farmId: farmA, spoolId: 7 })
    expect(db.writes().length).toBeGreaterThan(0)
  })

  const base = world()
  test.each<[string, Partial<World>]>([
    ['unknown', { session: null }],
    ['revoked', { session: { ...base.session, revokedAt: Date.now() } }],
    [
      'expired',
      { session: { ...base.session, absoluteExpiresAt: Date.now() - 1 } },
    ],
    ['disabled-account', { account: { ...base.account, disabled: true } }],
    ['superseded', { account: { ...base.account, sessionVersion: 1 } }],
  ])('%s session: 401 for every operation', async (_label, overrides) => {
    const db = pool(world(overrides))
    for (const target of [here, toSlot, toB])
      await expect(
        spoolMoves(post(target), farmA, '7', 'move'),
      ).rejects.toMatchObject({ status: 401 })
    await expect(
      spoolMoves(get(), farmA, '7', 'history'),
    ).rejects.toMatchObject({ status: 401 })
    expect(db.writes()).toEqual([])
    expect(db.statements.join()).not.toContain('farm.spools')
  })

  const owner = { role: 'owner', revoked_at: null }
  const viewer = { role: 'viewer', revoked_at: null }
  const revoked = { role: 'owner', revoked_at: 1 }
  test.each<[string, World['memberships'], number]>([
    ['no membership in the source', { [farmB]: owner }, 404],
    ['no membership in the destination', { [farmA]: owner }, 404],
    [
      'a revoked destination membership',
      { [farmA]: owner, [farmB]: revoked },
      404,
    ],
    [
      'an unknown destination role',
      { [farmA]: owner, [farmB]: { role: 'guest', revoked_at: null } },
      404,
    ],
    ['a viewer source role', { [farmA]: viewer, [farmB]: owner }, 403],
    ['a viewer destination role', { [farmA]: owner, [farmB]: viewer }, 403],
    ['viewer here and nothing there', { [farmA]: viewer }, 404],
  ])('farm move with %s', async (_label, memberships, status) => {
    const db = pool(world({ memberships }))
    await expect(
      spoolMoves(post(toB), farmA, '7', 'move'),
    ).rejects.toMatchObject({ status })
    expect(db.writes()).toEqual([])
    expect(db.statements.join()).not.toContain('farm.spools')
  })

  test.each([
    ['the same farm as destination', farmA, '7', { to: 'farm', farmId: farmA }],
    [
      'the same farm in another case',
      farmA,
      '7',
      { to: 'farm', farmId: farmA.toUpperCase() },
    ],
    // An uppercase source must not slip past the same-farm comparison.
    [
      'an uppercase source farm',
      farmA.toUpperCase(),
      '7',
      { to: 'farm', farmId: farmA },
    ],
    ['a source farm that is not a UUID', 'farm-a', '7', here],
    ['a spool ID past safe integers', farmA, '9007199254740993', here],
  ])('%s is a 400 with no transaction', async (_label, farm, spool, target) => {
    const db = pool(world())
    await expect(
      spoolMoves(post(target), farm, spool, 'move'),
    ).rejects.toMatchObject({ status: 400 })
    expect(db.begin).not.toHaveBeenCalled()
    expect(db.statements).toEqual([])
  })

  test.each<[string, Partial<World>, unknown, number]>([
    ['a spool outside the farm', { spool: null }, here, 404],
    ['an archived spool', { spool: { archived: true } }, toB, 409],
    ['a printer outside the farm', { printer: false }, toSlot, 404],
    ['a NUL location', {}, { to: 'location', location: 'a\0b' }, 400],
    ['a NUL location in another farm', {}, { ...toB, location: '\0' }, 400],
  ])('%s', async (_label, overrides, target, status) => {
    const db = pool(world(overrides))
    await expect(
      spoolMoves(post(target), farmA, '7', 'move'),
    ).rejects.toMatchObject({ status })
    expect(db.writes()).toEqual([])
  })
})
