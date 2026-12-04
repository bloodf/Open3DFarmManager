import { describe, expect, test } from 'vitest'
import {
  LibraryMigrationOutcome,
  planMigration,
  summarizeMigration,
  type LibraryMigrationDirectionValue,
  type LibraryMigrationVersionValue,
} from '../../packages/farm-protocol/src/library-storage.ts'

/** Pure planning and summary checks: no store, transfer, disk or network. */
const A = 'a'.repeat(64)
const B = 'b'.repeat(64)

const version = (
  id: string,
  sha256: string,
  location: 'server' | 'connector',
  purged = false,
): LibraryMigrationVersionValue => ({
  version_id: id,
  item_id: `item-${id}`,
  version_number: 1,
  sha256,
  size_bytes: sha256 === A ? 4 : 9,
  name: `${id}.gcode`,
  kind: 'gcode',
  created_at: 1,
  location,
  purged,
  pinned: false,
})

const directions: [
  LibraryMigrationDirectionValue,
  'server' | 'connector',
  'server' | 'connector',
][] = [
  ['server-to-connector', 'server', 'connector'],
  ['connector-to-server', 'connector', 'server'],
]

describe.each(directions)('%s', (direction, source, destination) => {
  test('a purged version recorded at the destination is not reported as there', () => {
    const plan = planMigration(direction, [
      version('gone', A, destination, true),
    ])

    expect(plan.moves).toEqual([])
    expect(plan.settled).toEqual([
      {
        version_id: 'gone',
        sha256: A,
        location: destination,
        outcome: 'stays',
        reason: 'purged',
      },
    ])
    expect(summarizeMigration(plan.settled)).toMatchObject({
      moved: 0,
      alreadyThere: 0,
      stays: 1,
    })
  })

  test('each version is accounted for once, under its own identity', () => {
    const versions = [
      version('move-a1', A, source),
      version('there', A, destination),
      version('gone-source', A, source, true),
      version('gone-destination', B, destination, true),
      version('move-b', B, source),
      version('move-a2', A, source),
    ]
    const plan = planMigration(direction, versions)

    // One transfer per hash, sized from that hash; settled versions never ride along.
    expect(
      plan.moves.map((move) => [
        move.sha256,
        move.sizeBytes,
        move.versions.map((v) => v.version_id),
      ]),
    ).toEqual([
      [A, 4, ['move-a1', 'move-a2']],
      [B, 9, ['move-b']],
    ])
    expect(
      plan.settled.map((o) => [
        o.version_id,
        o.sha256,
        o.location,
        o.outcome,
        o.reason,
      ]),
    ).toEqual([
      ['there', A, destination, 'already-there', undefined],
      ['gone-source', A, source, 'stays', 'purged'],
      ['gone-destination', B, destination, 'stays', 'purged'],
    ])
    for (const outcome of plan.settled) LibraryMigrationOutcome.parse(outcome)
  })
})

test('a partial result names every version left behind, where it is and why', () => {
  const summary = summarizeMigration([
    { version_id: 'ok', sha256: A, location: 'connector', outcome: 'moved' },
    {
      version_id: 'left-server',
      sha256: B,
      location: 'server',
      outcome: 'stays',
      reason: 'hash-mismatch',
    },
    {
      version_id: 'left-connector',
      sha256: B,
      location: 'connector',
      outcome: 'stays',
    },
  ])

  expect(summary).toEqual({
    moved: 1,
    alreadyThere: 0,
    stays: 2,
    messages: [
      'Versão left-server permanece no servidor: o arquivo não confere com o SHA-256 e foi recusado.',
      'Versão left-connector permanece no computador do Conector: o destino recusou o arquivo.',
    ],
  })
})
