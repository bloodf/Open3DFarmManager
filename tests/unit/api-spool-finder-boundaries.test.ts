// Every spool, farm and failure below is invented; stores and fetch are fakes.
import { describe, expect, test } from 'vitest'
import {
  normalizeLocation,
  parseSpoolLabel,
  scanForAuthority,
  scanSpoolLabel,
  spoolmanFinderStore,
} from '../../apps/farm/server/utils/spool-library/finder.ts'
import type {
  FinderSpool,
  FinderStoreResult,
  SpoolFinderStore,
} from '../../apps/farm/server/utils/spool-library/finder.ts'
import type {
  SpoolLibraryFailureReason,
  SpoolLibraryRepository,
  SpoolLibraryStorage,
} from '../../apps/farm/server/utils/spool-library/scope.ts'

const FARM = '33333333-3333-4333-8333-333333333333'
const MAX_ID = 2_147_483_647
const labelUrl = (id: number) =>
  `https://farm.example.invalid/api/farms/${FARM}/spool-library/labels/spool/${id}`

const authority = {
  kind: 'session',
  sessionRecordId: 's',
  policy: { idleTimeoutMs: 1 },
  farmId: FARM,
} as const

/**
 * A storage whose transaction runs the work and then fails, as a lost commit
 * acknowledgement or a rejected post-work session check would.
 */
function failingAfterWork(
  reason: SpoolLibraryFailureReason,
  spool: { location: string | null; archived?: boolean },
  updateFailure?: SpoolLibraryFailureReason,
) {
  let writes = 0
  const record = () => ({ id: 1, archived: false, ...spool })
  const repository = {
    farmId: FARM,
    access: 'write',
    spools: {
      get: async () => ({ ok: true, value: record() }),
      update: async (_id: number, patch: { location: string }) => {
        writes++
        return updateFailure
          ? { ok: false, reason: updateFailure }
          : { ok: true, value: { ...record(), ...patch } }
      },
    },
  } as unknown as SpoolLibraryRepository
  const storage: Pick<SpoolLibraryStorage, 'withScope'> = {
    async withScope(_authority, work) {
      await work(repository)
      return { ok: false, reason }
    },
  }
  return { storage, writes: () => writes }
}

describe('a transaction that fails after the scan ran', () => {
  const input = { label: '#1', location: 'B2' }

  test('is uncertain once the new location was written', async () => {
    const fake = failingAfterWork('storage-unavailable', { location: 'A1' })
    const result = await scanForAuthority(fake.storage, authority, input)
    expect(result).toMatchObject({ ok: false, reason: 'uncertain' })
    if (!result.ok) expect(result.message).not.toMatch(/Nada foi alterado/)
    expect(fake.writes()).toBe(1)
  })

  test('keeps an unconfirmed write uncertain', async () => {
    const fake = failingAfterWork(
      'storage-unavailable',
      { location: 'A1' },
      'storage-unavailable',
    )
    expect(
      await scanForAuthority(fake.storage, authority, input),
    ).toMatchObject({ ok: false, reason: 'uncertain' })
    expect(fake.writes()).toBe(1)
  })

  test.each([
    ['unchanged', { location: 'B2' }],
    ['archived', { location: 'A1', archived: true }],
  ])('stays unavailable when nothing was written (%s)', async (_, spool) => {
    const fake = failingAfterWork('storage-unavailable', spool)
    expect(
      await scanForAuthority(fake.storage, authority, input),
    ).toMatchObject({ ok: false, reason: 'unavailable' })
    expect(fake.writes()).toBe(0)
  })

  // These two are returned by the session check, which rolls the write back.
  test.each(['unauthorized', 'forbidden'] as const)(
    'stays denied when the scope answers %s',
    async (reason) => {
      const fake = failingAfterWork(reason, { location: 'A1' })
      expect(
        await scanForAuthority(fake.storage, authority, input),
      ).toMatchObject({ ok: false, reason: 'denied' })
    },
  )
})

test.each([
  ['unauthorized', 'denied'],
  ['forbidden', 'denied'],
  ['storage-unavailable', 'unavailable'],
  ['invalid-input', 'unavailable'],
] as const)(
  'a scope refused as %s before any work is %s',
  async (reason, expected) => {
    const storage: Pick<SpoolLibraryStorage, 'withScope'> = {
      withScope: async () => ({ ok: false, reason }),
    }
    expect(
      await scanForAuthority(storage, authority, {
        label: '#1',
        location: 'B2',
      }),
    ).toMatchObject({ ok: false, reason: expected })
  },
)

/** Records every call; answers that the spool does not exist. */
function absentStore() {
  const reads: number[] = []
  const store: SpoolFinderStore = {
    scope: 'fake:absent',
    async get(id): Promise<FinderStoreResult<FinderSpool>> {
      reads.push(id)
      return { ok: false, reason: 'not-found' }
    },
    async setLocation() {
      throw new Error('must not write')
    },
  }
  return { store, reads }
}

describe('spool identifier bounds', () => {
  test.each([`#${MAX_ID}`, labelUrl(MAX_ID)])(
    'the largest id %s is valid, and absent only after a read',
    async (label) => {
      expect(parseSpoolLabel(label)).toMatchObject({
        ok: true,
        spoolId: MAX_ID,
      })
      const { store, reads } = absentStore()
      expect(
        await scanSpoolLabel(store, { label, location: 'B2' }),
      ).toMatchObject({ ok: false, reason: 'unknown-label' })
      expect(reads).toEqual([MAX_ID])
    },
  )

  test.each([`#${MAX_ID + 1}`, labelUrl(MAX_ID + 1), '#0', labelUrl(0)])(
    'an out-of-range id %s never reaches the store',
    async (label) => {
      expect(parseSpoolLabel(label)).toEqual({ ok: false })
      const { store, reads } = absentStore()
      expect(
        await scanSpoolLabel(store, { label, location: 'B2' }),
      ).toMatchObject({ ok: false, reason: 'unknown-label' })
      expect(reads).toEqual([])
    },
  )
})

describe('location bounds', () => {
  test('accepts 64 characters, counted after trimming and collapsing', () => {
    expect(normalizeLocation('a'.repeat(64))).toBe('a'.repeat(64))
    expect(
      normalizeLocation(`  ${'a'.repeat(31)}    ${'b'.repeat(32)}  `),
    ).toBe(`${'a'.repeat(31)} ${'b'.repeat(32)}`)
  })

  test.each(['A\tB', 'A1\n', 'A\u007fB', 'A\u0085B', 'A\u009fB'])(
    'refuses the control character in %j',
    (location) => {
      expect(normalizeLocation(location)).toBeNull()
    },
  )
})

describe('Spoolman answers to the one write', () => {
  const current = { id: 1, location: 'A1', archived: false }

  test.each([
    ['a 404', () => new Response(null, { status: 404 }), 'unknown-label'],
    ['a 401', () => new Response(null, { status: 401 }), 'denied'],
    ['a 403', () => new Response(null, { status: 403 }), 'denied'],
    ['a 500', () => new Response(null, { status: 500 }), 'uncertain'],
    ['an unreadable 200', () => new Response('<html>'), 'uncertain'],
    ['a 200 without an id', () => Response.json({}), 'uncertain'],
    [
      'a 200 with a non-text location',
      () => Response.json({ id: 1, location: 7 }),
      'uncertain',
    ],
  ])('%s is reported without a retry', async (_, answer, reason) => {
    const methods: string[] = []
    const store = spoolmanFinderStore({
      origin: 'http://spoolman.example.invalid',
      fetch: async (_input, init) => {
        methods.push(init?.method ?? '')
        return init?.method === 'PATCH' ? answer() : Response.json(current)
      },
    })
    expect(
      await scanSpoolLabel(store, { label: '#1', location: 'B2' }),
    ).toMatchObject({ ok: false, reason })
    expect(methods).toEqual(['GET', 'PATCH'])
  })
})
