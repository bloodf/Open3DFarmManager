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

function memoryStore(
  overrides: Partial<LibraryStore> = {},
  present = new Set<string>(),
) {
  const linked: string[] = []
  const released: string[] = []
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
    async link(_sha256, meta) {
      linked.push(meta.version_id)
    },
    async release(shas) {
      released.push(...shas)
      return [...shas]
    },
    ...overrides,
  }
  return { store: double as LibraryStore, linked, released, present }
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
    const memory = memoryStore({
      async readVerified(sha256) {
        return { size: 4, stream: sources.get(sha256)!.stream }
      },
    })

    const outcomes = await migrateLibrary({
      direction: 'connector-to-server',
      versions: [version('v1', A, 'connector'), version('v2', B, 'connector')],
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
