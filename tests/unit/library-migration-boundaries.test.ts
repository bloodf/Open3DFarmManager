import { describe, expect, test, vi } from 'vitest'
import {
  migrateLibrary,
  type LibraryTransferPort,
} from '../../packages/connector/src/runtime/library-migration.ts'
import {
  LibraryStoreError,
  type LibraryStore,
} from '../../packages/connector/src/runtime/library-store.ts'
import {
  LibraryMigrationOutcome,
  MAX_LIBRARY_LIST_ENTRIES,
  type LibraryFileEntryValue,
  type LibraryMigrationVersionValue,
} from '../../packages/farm-protocol/src/library-storage.ts'

/** Pure in-memory doubles: no disk, no network, no real migration. */
const A = 'a'.repeat(64)
const B = 'b'.repeat(64)

const version = (
  id: string,
  sha256: string,
  location: 'server' | 'connector',
): LibraryMigrationVersionValue => ({
  version_id: id,
  item_id: `item-${id}`,
  version_number: 1,
  sha256,
  size_bytes: 4,
  name: `${id}.gcode`,
  kind: 'gcode',
  created_at: 1,
  location,
  purged: false,
  pinned: false,
})

/** A source that records whether the migration closed it. */
function source() {
  const destroy = vi.fn()
  const stream = {
    destroy,
    async *[Symbol.asyncIterator]() {
      yield new Uint8Array(4)
    },
  }
  return { destroy, stream }
}

/** The listing row the store holds for a version the farm knows. */
function rowOf(v: LibraryMigrationVersionValue): LibraryFileEntryValue {
  return {
    version_id: v.version_id,
    item_id: v.item_id,
    version_number: v.version_number,
    sha256: v.sha256,
    size_bytes: v.size_bytes,
    name: v.name,
    kind: v.kind,
    created_at: v.created_at,
    pinned: v.pinned,
    state: 'stored',
  }
}

/** What the store holds for these versions: their file and their listing row. */
function holding(versions: readonly LibraryMigrationVersionValue[]) {
  return {
    present: new Set(versions.map((v) => v.sha256)),
    rows: versions.map(rowOf),
  }
}

/**
 * A fake Connector store: the files it holds, the listing rows of the versions
 * that use them and the cleanup it performed. The listing is the real one:
 * the rows it knows, newest first, capped like the store's own answer.
 */
function memoryStore(
  overrides: Partial<LibraryStore> = {},
  present = new Set<string>(),
  rows: readonly LibraryFileEntryValue[] = [],
) {
  const linked: string[] = []
  const released: string[] = []
  const held = new Map(rows.map((row) => [row.version_id, row]))
  const list = vi.fn(async (): Promise<LibraryFileEntryValue[]> => {
    const ordered = [...held.values()].sort(
      (a, b) =>
        b.created_at - a.created_at || a.version_id.localeCompare(b.version_id),
    )
    return ordered.slice(0, MAX_LIBRARY_LIST_ENTRIES).map((row) => ({
      ...row,
      state: present.has(row.sha256)
        ? ('stored' as const)
        : ('missing' as const),
    }))
  })
  const double: Partial<LibraryStore> = {
    async put(_bytes, options) {
      const sha256 = options?.expectedSha256 as string
      present.add(sha256)
      return {
        sha256,
        size: 4,
        created: true,
        deduplicated: false,
        repaired: false,
        evicted: [],
      }
    },
    async has(sha256) {
      return present.has(sha256)
    },
    async link(sha256, meta, pinned) {
      linked.push(meta.version_id)
      held.set(meta.version_id, {
        version_id: meta.version_id,
        item_id: meta.item_id,
        version_number: meta.version_number,
        sha256,
        size_bytes: 4,
        name: meta.name,
        kind: meta.kind,
        created_at: meta.created_at ?? 1,
        pinned: pinned ?? false,
        state: 'stored',
      })
    },
    list,
    async release(shas) {
      // A released hash drops its file and every row that names it.
      const unique = [...new Set(shas)]
      released.push(...unique)
      for (const sha256 of unique) {
        present.delete(sha256)
        for (const [version_id, row] of held)
          if (row.sha256 === sha256) held.delete(version_id)
      }
      return unique
    },
    ...overrides,
  }
  return {
    store: double as LibraryStore,
    linked,
    released,
    present,
    list,
    held,
  }
}

const noTransfer: LibraryTransferPort = {
  async pull() {
    throw new Error('unexpected pull')
  },
  async push() {
    throw new Error('unexpected push')
  },
}

describe('missing or failed copy', () => {
  test('every version of a missing file is reported once, others still move, no retry', async () => {
    const versions = [
      version('v1', A, 'server'),
      version('v2', B, 'server'),
      version('v3', A, 'server'),
    ]
    const pull = vi.fn(async (sha256: string) => {
      if (sha256 === A) throw new LibraryStoreError('not-found')
      return source().stream
    })
    const memory = memoryStore()

    const outcomes = await migrateLibrary({
      direction: 'server-to-connector',
      versions,
      store: memory.store,
      transfer: { ...noTransfer, pull },
    })

    expect(pull.mock.calls.map(([sha256]) => sha256)).toEqual([A, B])
    expect(memory.linked).toEqual(['v2'])
    expect(memory.released).toEqual([])
    expect(outcomes).toEqual([
      {
        version_id: 'v1',
        sha256: A,
        location: 'server',
        outcome: 'stays',
        reason: 'not-found',
      },
      {
        version_id: 'v3',
        sha256: A,
        location: 'server',
        outcome: 'stays',
        reason: 'not-found',
      },
      { version_id: 'v2', sha256: B, location: 'connector', outcome: 'moved' },
    ])
    for (const outcome of outcomes) LibraryMigrationOutcome.parse(outcome)
  })

  test('a Connector copy missing at read time is never sent or released', async () => {
    const push = vi.fn()
    const memory = memoryStore({
      async readVerified() {
        throw new LibraryStoreError('not-found')
      },
    })

    const outcomes = await migrateLibrary({
      direction: 'connector-to-server',
      versions: [version('v1', A, 'connector')],
      store: memory.store,
      transfer: { ...noTransfer, push },
    })

    expect(push).not.toHaveBeenCalled()
    expect(memory.released).toEqual([])
    // Nothing was confirmed, so no listing decided any cleanup.
    expect(memory.list).not.toHaveBeenCalled()
    expect(outcomes[0]).toMatchObject({
      location: 'connector',
      reason: 'not-found',
    })
  })

  test('only the confirmed hash is released; the unconfirmed source is kept and closed', async () => {
    const sources = new Map([
      [A, source()],
      [B, source()],
    ])
    const push = vi.fn(async (sha256: string) => {
      if (sha256 === A) throw new Error('connection dropped')
    })
    const versions = [
      version('v1', A, 'connector'),
      version('v2', B, 'connector'),
    ]
    const { present, rows } = holding(versions)
    const memory = memoryStore(
      {
        async readVerified(sha256) {
          return { size: 4, stream: sources.get(sha256)!.stream }
        },
      },
      present,
      rows,
    )

    const outcomes = await migrateLibrary({
      direction: 'connector-to-server',
      versions,
      store: memory.store,
      transfer: { ...noTransfer, push },
    })

    expect(push.mock.calls.map(([sha256]) => sha256)).toEqual([A, B])
    expect(memory.released).toEqual([B])
    expect(outcomes).toEqual([
      {
        version_id: 'v1',
        sha256: A,
        location: 'connector',
        outcome: 'stays',
        reason: 'transfer-uncertain',
      },
      { version_id: 'v2', sha256: B, location: 'server', outcome: 'moved' },
    ])
    expect(sources.get(A)!.destroy).toHaveBeenCalled()
    expect(sources.get(B)!.destroy).toHaveBeenCalled()
    // Only the confirmed move is listed: the unconfirmed one is not cleaned up.
    expect(memory.list).toHaveBeenCalledTimes(1)
    // The unconfirmed copy stays in the store; the confirmed one is gone.
    expect(memory.present.has(A)).toBe(true)
    expect(memory.present.has(B)).toBe(false)
    expect(
      (await memory.store.list()).map((row) => [
        row.version_id,
        row.sha256,
        row.state,
      ]),
    ).toEqual([['v1', A, 'stored']])
  })

  test('a download the store refuses before reading it is closed', async () => {
    const download = source()
    const memory = memoryStore({
      async put() {
        throw new LibraryStoreError('disk-full')
      },
    })

    const outcomes = await migrateLibrary({
      direction: 'server-to-connector',
      versions: [version('v1', A, 'server')],
      store: memory.store,
      transfer: { ...noTransfer, pull: async () => download.stream },
    })

    expect(download.destroy).toHaveBeenCalled()
    expect(outcomes[0]).toMatchObject({
      location: 'server',
      reason: 'disk-full',
    })
  })
})

describe('the evidence a release needs', () => {
  /** A Connector store holding one file that a confirmed move wants to drop. */
  function connectorStore(...versions: LibraryMigrationVersionValue[]) {
    const { present, rows } = holding(versions)
    return memoryStore(
      {
        async readVerified() {
          return { size: 4, stream: source().stream }
        },
      },
      present,
      rows,
    )
  }

  test('a row of the same hash outside the move keeps the file and every row', async () => {
    const moving = version('v1', A, 'connector')
    const outsider = version('v9', A, 'connector')
    const memory = connectorStore(moving, outsider)
    const push = vi.fn()

    const outcomes = await migrateLibrary({
      direction: 'connector-to-server',
      versions: [moving],
      store: memory.store,
      transfer: { ...noTransfer, push },
    })

    expect(push).toHaveBeenCalledTimes(1)
    expect(memory.released).toEqual([])
    expect(outcomes).toEqual([
      { version_id: 'v1', sha256: A, location: 'server', outcome: 'moved' },
    ])
    // The file is still shared with a version that did not move: nothing drops it.
    expect(memory.present.has(A)).toBe(true)
    expect(
      (await memory.store.list()).map((row) => row.version_id).sort(),
    ).toEqual(['v1', 'v9'])
  })

  test('a store that cannot list keeps the confirmed copy and never resends', async () => {
    const moving = version('v1', A, 'connector')
    const memory = connectorStore(moving)
    // A store without the listing cannot prove that the rows belong to the move.
    const blind = { ...memory.store } as Partial<LibraryStore>
    delete blind.list
    const push = vi.fn()

    const outcomes = await migrateLibrary({
      direction: 'connector-to-server',
      versions: [moving],
      store: blind as LibraryStore,
      transfer: { ...noTransfer, push },
    })

    expect(push).toHaveBeenCalledTimes(1)
    expect(memory.released).toEqual([])
    expect(outcomes).toEqual([
      { version_id: 'v1', sha256: A, location: 'server', outcome: 'moved' },
    ])
    // The copy stays: without evidence it is kept, and nothing is resent.
    expect(memory.present.has(A)).toBe(true)
    expect((await memory.store.list()).map((row) => row.version_id)).toEqual([
      'v1',
    ])
  })

  test('a listing that fails keeps the confirmed copy and never resends', async () => {
    const moving = version('v1', A, 'connector')
    const memory = connectorStore(moving)
    const list = vi.fn(async () => {
      throw new LibraryStoreError('index-unreadable')
    })
    const failing = { ...memory.store, list } as LibraryStore
    const push = vi.fn()

    const outcomes = await migrateLibrary({
      direction: 'connector-to-server',
      versions: [moving],
      store: failing,
      transfer: { ...noTransfer, push },
    })

    expect(push).toHaveBeenCalledTimes(1)
    expect(list).toHaveBeenCalledTimes(1)
    expect(memory.released).toEqual([])
    expect(outcomes).toEqual([
      { version_id: 'v1', sha256: A, location: 'server', outcome: 'moved' },
    ])
    // The copy stays: an unreadable listing is not evidence, and nothing is resent.
    expect(memory.present.has(A)).toBe(true)
    expect((await memory.store.list()).map((row) => row.version_id)).toEqual([
      'v1',
    ])
  })
})

describe('per-version listing failure', () => {
  const versions = () => [
    version('v1', A, 'server'),
    version('v2', A, 'server'),
    version('v3', A, 'server'),
  ]
  const run = (store: LibraryStore) =>
    migrateLibrary({
      direction: 'server-to-connector',
      versions: versions(),
      store,
      transfer: { ...noTransfer, pull: async () => source().stream },
    })

  test('versions already listed are reported moved; the rest stay, without retry', async () => {
    const link = vi.fn<LibraryStore['link']>(async (_sha256, meta) => {
      if (meta.version_id === 'v2') throw new LibraryStoreError('disk-full')
    })

    const outcomes = await run(memoryStore({ link }).store)

    expect(link.mock.calls.map(([, meta]) => meta.version_id)).toEqual([
      'v1',
      'v2',
    ])
    expect(outcomes).toEqual([
      { version_id: 'v1', sha256: A, location: 'connector', outcome: 'moved' },
      {
        version_id: 'v2',
        sha256: A,
        location: 'server',
        outcome: 'stays',
        reason: 'disk-full',
      },
      {
        version_id: 'v3',
        sha256: A,
        location: 'server',
        outcome: 'stays',
        reason: 'disk-full',
      },
    ])
  })

  test('nothing is reported moved when the stored file is gone', async () => {
    const present = new Set<string>()
    const memory = memoryStore(
      {
        async link(_sha256, meta) {
          if (meta.version_id !== 'v2') return
          present.delete(A)
          throw new LibraryStoreError('not-found')
        },
      },
      present,
    )

    const outcomes = await run(memory.store)

    expect(outcomes.map((o) => [o.version_id, o.location, o.reason])).toEqual([
      ['v1', 'server', 'not-found'],
      ['v2', 'server', 'not-found'],
      ['v3', 'server', 'not-found'],
    ])
  })
})
