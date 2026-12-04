import { describe, expect, test, vi } from 'vitest'
import {
  migrateLibrary,
  type LibraryTransferPort,
} from '../../packages/connector/src/runtime/library-migration.ts'
import { type LibraryStore } from '../../packages/connector/src/runtime/library-store.ts'
import {
  LibraryMigrationOutcome,
  MIGRATION_STAY_REASONS,
  planMigration,
  summarizeMigration,
  type LibraryMigrationDirectionValue,
  type LibraryMigrationVersionValue,
} from '../../packages/farm-protocol/src/library-storage.ts'

/**
 * A migration request that contradicts itself (#576/#668): two versions of
 * one hash with different sizes, or the same version listed twice. The hash
 * is refused whole, because the runner frees the source copy by hash and a
 * version left behind would lose its bytes. Pure planning and in-process
 * doubles only: no store, no disk, no network, no printer.
 */
const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const C = 'c'.repeat(64)

const version = (
  id: string,
  sha256: string,
  location: 'server' | 'connector',
  over: Partial<LibraryMigrationVersionValue> = {},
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
  ...over,
})

const directions: [
  LibraryMigrationDirectionValue,
  'server' | 'connector',
  'server' | 'connector',
][] = [
  ['server-to-connector', 'server', 'connector'],
  ['connector-to-server', 'connector', 'server'],
]

const refusedLine = (
  id: string,
  sha256: string,
  location: 'server' | 'connector',
) => ({
  version_id: id,
  sha256,
  location,
  outcome: 'stays',
  reason: 'refused',
})

describe.each(directions)('%s', (direction, source, destination) => {
  test('source versions of one hash with different sizes refuse the whole hash, in both orders', () => {
    const small = version('v1', A, source, { size_bytes: 4 })
    const big = version('v2', A, source, { size_bytes: 9 })
    const orders = [
      [small, big],
      [big, small],
    ]

    for (const versions of orders) {
      const plan = planMigration(direction, versions)

      // Nothing travels for a hash the request contradicts.
      expect(plan.moves).toEqual([])
      expect(plan.moves.map((move) => move.sha256)).not.toContain(A)
      // Every version of that hash stays, in the order the request listed it.
      expect(plan.settled).toEqual(
        versions.map((v) => refusedLine(v.version_id, A, source)),
      )
      for (const outcome of plan.settled) {
        LibraryMigrationOutcome.parse(outcome)
        // No byte was checked: this is never a hash mismatch.
        expect(outcome.reason).not.toBe('hash-mismatch')
        expect(MIGRATION_STAY_REASONS).toContain(outcome.reason)
      }
    }
  })

  test('the same version listed twice refuses the hash even when both records agree', () => {
    const plan = planMigration(direction, [
      version('v1', A, source),
      version('v1', A, source),
    ])

    expect(plan.moves).toEqual([])
    // One line for the version, not one per record.
    expect(plan.settled).toEqual([refusedLine('v1', A, source)])
  })

  test('a repeated version id refuses every hash it appears in and is reported once', () => {
    const plan = planMigration(direction, [
      version('v1', A, source),
      version('v1', B, source),
      version('v2', B, source),
    ])

    expect(plan.moves).toEqual([])
    // v1 is one version: reported once, at the place the request first said.
    expect(plan.settled).toEqual([
      refusedLine('v1', A, source),
      refusedLine('v2', B, source),
    ])
  })

  test('a valid hash next to a refused one still moves', () => {
    const plan = planMigration(direction, [
      version('bad-1', A, source, { size_bytes: 4 }),
      version('bad-2', A, source, { size_bytes: 9 }),
      version('good-1', B, source),
      version('good-2', B, source),
    ])

    expect(
      plan.moves.map((move) => [
        move.sha256,
        move.sizeBytes,
        move.versions.map((v) => v.version_id),
      ]),
    ).toEqual([[B, 4, ['good-1', 'good-2']]])
    expect(plan.settled).toEqual([
      refusedLine('bad-1', A, source),
      refusedLine('bad-2', A, source),
    ])
  })

  test('the target and source sides keep their own grouping while a hash is refused', () => {
    const plan = planMigration(direction, [
      version('there', B, destination),
      version('bad-1', A, source, { size_bytes: 4 }),
      version('bad-2', A, source, { size_bytes: 9 }),
      version('good', C, source),
    ])

    // A version already at the destination needs no transfer and keeps its own
    // line; the source side still moves what it may.
    expect(
      plan.moves.map((move) => [
        move.sha256,
        move.versions.map((v) => v.version_id),
      ]),
    ).toEqual([[C, ['good']]])
    expect(plan.settled).toEqual([
      {
        version_id: 'there',
        sha256: B,
        location: destination,
        outcome: 'already-there',
      },
      refusedLine('bad-1', A, source),
      refusedLine('bad-2', A, source),
    ])
  })

  test('the refused versions are listed for the reader, where they stay and why', () => {
    const plan = planMigration(direction, [
      version('v1', A, source, { size_bytes: 4 }),
      version('v2', A, source, { size_bytes: 9 }),
    ])

    const summary = summarizeMigration(plan.settled)
    expect(summary).toMatchObject({ moved: 0, alreadyThere: 0, stays: 2 })
    expect(summary.messages).toEqual([
      `Versão v1 permanece ${source === 'server' ? 'no servidor' : 'no computador do Conector'}: o destino recusou o arquivo.`,
      `Versão v2 permanece ${source === 'server' ? 'no servidor' : 'no computador do Conector'}: o destino recusou o arquivo.`,
    ])
  })
})

/** In-memory store double: records what the runner touches, touches nothing real. */
function memoryStore() {
  const linked: string[] = []
  const released: string[] = []
  const read: string[] = []
  const double: Partial<LibraryStore> = {
    async put(_bytes, options) {
      return {
        sha256: options?.expectedSha256 as string,
        size: 4,
        created: true,
        deduplicated: false,
        repaired: false,
        evicted: [],
      }
    },
    async has() {
      return false
    },
    async link(_sha256, meta) {
      linked.push(meta.version_id)
    },
    async release(shas) {
      released.push(...shas)
      return [...shas]
    },
    async readVerified(sha256) {
      read.push(sha256)
      return { size: 4, stream: source().stream }
    },
  }
  return { store: double as LibraryStore, linked, released, read }
}

/** A source the migration closes behind it. */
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

describe('the runner', () => {
  test('a refused hash is never pulled nor listed; a valid hash still moves', async () => {
    const pull = vi.fn(
      async (_sha256: string, _sizeBytes: number) => source().stream,
    )
    const push = vi.fn(
      async (
        _sha256: string,
        _sizeBytes: number,
        _source: AsyncIterable<Uint8Array>,
      ) => undefined,
    )
    const memory = memoryStore()

    const outcomes = await migrateLibrary({
      direction: 'server-to-connector',
      versions: [
        version('bad-1', A, 'server', { size_bytes: 4 }),
        version('bad-2', A, 'server', { size_bytes: 9 }),
        version('good', B, 'server'),
      ],
      store: memory.store,
      transfer: { pull, push } as LibraryTransferPort,
    })

    // The contradicted hash never reaches the transport.
    expect(pull.mock.calls.map(([sha256]) => sha256)).toEqual([B])
    expect(push).not.toHaveBeenCalled()
    expect(memory.linked).toEqual(['good'])
    expect(memory.released).toEqual([])
    expect(outcomes).toEqual([
      refusedLine('bad-1', A, 'server'),
      refusedLine('bad-2', A, 'server'),
      {
        version_id: 'good',
        sha256: B,
        location: 'connector',
        outcome: 'moved',
      },
    ])
    for (const outcome of outcomes) LibraryMigrationOutcome.parse(outcome)
  })

  test('a refused hash is never read nor released: the source copy stays for its versions', async () => {
    const pull = vi.fn(
      async (_sha256: string, _sizeBytes: number) => source().stream,
    )
    const push = vi.fn(
      async (
        _sha256: string,
        _sizeBytes: number,
        _source: AsyncIterable<Uint8Array>,
      ) => undefined,
    )
    const memory = memoryStore()

    const outcomes = await migrateLibrary({
      direction: 'connector-to-server',
      versions: [
        version('bad-1', A, 'connector', { size_bytes: 4 }),
        version('bad-2', A, 'connector', { size_bytes: 9 }),
        version('good', B, 'connector'),
      ],
      store: memory.store,
      transfer: { pull, push } as LibraryTransferPort,
    })

    // The release is by hash: a contradicted hash must not be freed, or the
    // bytes its versions still need would go with it.
    expect(memory.read).toEqual([B])
    expect(push.mock.calls.map(([sha256]) => sha256)).toEqual([B])
    expect(memory.released).toEqual([B])
    expect(outcomes).toEqual([
      refusedLine('bad-1', A, 'connector'),
      refusedLine('bad-2', A, 'connector'),
      { version_id: 'good', sha256: B, location: 'server', outcome: 'moved' },
    ])
    for (const outcome of outcomes) LibraryMigrationOutcome.parse(outcome)
  })
})
