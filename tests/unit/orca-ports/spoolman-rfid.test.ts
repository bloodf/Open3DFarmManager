// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
// Synthetic parity fixtures derived from netprinters.py; no hardware captures.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { SpoolmanSpool } from '../../../packages/connector/src/spoolman/read.ts'
import {
  matchSpoolIdentity,
  spoolTagIds,
} from '../../../packages/connector/src/spoolman/identity.ts'
import { resolveActiveSpools } from '../../../packages/connector/src/spoolman/resolve-active-spools.ts'
import { createActiveSpoolAssignmentStore } from '../../../packages/connector/src/spoolman/active-assignments.ts'

function spool(id: number, tag: string, archived = false) {
  return SpoolmanSpool.parse({
    id,
    archived,
    extra: { tag },
    filament: { id: 1, material: 'PLA' },
  })
}

test('normalizes JSON lists, chip objects, separators and zero sentinels', () => {
  expect([
    ...spoolTagIds([
      '["04:63:12:0e", "0483-89ef"]',
      { uid: 'aabbccdd' },
      '00000000',
      'bad',
      'aabbccdd;11223344',
    ]),
  ]).toEqual(['0463120E', '048389EF', 'AABBCCDD', '11223344'])
})

test('explicit identity wins; stale identity can use only a unique live RFID match', () => {
  const inventory = [
    spool(1, 'AABBCCDD'),
    spool(2, '11223344'),
    spool(3, 'DEADBEEF', true),
  ]
  expect(
    matchSpoolIdentity({ spoolId: 1, tag_uid: '11223344' }, inventory)?.id,
  ).toBe(1)
  expect(
    matchSpoolIdentity({ spoolId: 99, tray_uuid: '11223344' }, inventory)?.id,
  ).toBe(2)
  expect(matchSpoolIdentity({ tag_uid: 'DEADBEEF' }, inventory)).toBeUndefined()
  expect(matchSpoolIdentity({ tag_uid: '00000000' }, inventory)).toBeUndefined()
  expect(matchSpoolIdentity({ tag_uid: 'FFFFFFFF' }, inventory)).toBeUndefined()
  expect(
    matchSpoolIdentity({ tag_uid: 'AABBCCDD' }, [
      ...inventory,
      spool(4, 'AABBCCDD'),
    ]),
  ).toBeUndefined()
  expect(
    matchSpoolIdentity(
      { tag_uid: 'AABBCCDD', tray_uuid: '11223344' },
      inventory,
    ),
  ).toBeUndefined()
})

test('canonical extra.tag takes precedence over other extra values', () => {
  const item = spool(1, 'AABBCCDD')
  item.extra.other = '11223344'
  item.filament.extra.tag = 'DEADBEEF'
  expect(matchSpoolIdentity({ tag_uid: '11223344' }, [item])).toBeUndefined()
  expect(matchSpoolIdentity({ tag_uid: 'DEADBEEF' }, [item])).toBeUndefined()
  item.extra.tag = '00000000'
  expect(matchSpoolIdentity({ tag_uid: 'DEADBEEF' }, [item])?.id).toBe(1)
})

test('active resolution omits archived and unknown IDs without falling back to manual identity', () => {
  const assignments = [{ printerKey: 'printer', slot: 'T0', spoolId: 1 }]
  const inventory = [spool(1, 'AABBCCDD'), spool(2, '11223344', true)]
  expect(
    resolveActiveSpools({ moonrakerSpoolId: 2, assignments, inventory }),
  ).toEqual([])
  expect(
    resolveActiveSpools({ moonrakerSpoolId: 99, assignments, inventory }),
  ).toEqual([])
  expect(
    resolveActiveSpools({
      moonrakerSpoolId: null,
      assignments: [{ ...assignments[0]!, spoolId: 2 }],
      inventory,
    }),
  ).toEqual([])
  expect(
    resolveActiveSpools({ moonrakerSpoolId: null, assignments, inventory }).map(
      (row) => row.slot,
    ),
  ).toEqual(['T0'])
})

test('assignment relocation persists and preserves other printers and unrelated slots', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spoolman-rfid-'))
  try {
    const store = createActiveSpoolAssignmentStore(
      join(directory, 'assignments.json'),
    )
    await store.assign({ printerKey: 'a', slot: 'T0', spoolId: 1 })
    await store.assign({ printerKey: 'a', slot: 'T2', spoolId: 2 })
    await store.assign({ printerKey: 'b', slot: 'T0', spoolId: 1 })
    await store.assign({ printerKey: 'a', slot: 'T1', spoolId: 1 })
    store.forget()
    expect(await store.list()).toEqual([
      { printerKey: 'a', slot: 'T2', spoolId: 2 },
      { printerKey: 'b', slot: 'T0', spoolId: 1 },
      { printerKey: 'a', slot: 'T1', spoolId: 1 },
    ])
  } finally {
    await rm(directory, { recursive: true })
  }
})

test('last slot assignment wins before archived or missing identity is resolved', () => {
  const inventory = [spool(1, 'AABBCCDD'), spool(2, '11223344', true)]
  for (const spoolId of [2, 99]) {
    expect(
      resolveActiveSpools({
        moonrakerSpoolId: null,
        assignments: [
          { printerKey: 'a', slot: 'T0', spoolId: 1 },
          { printerKey: 'a', slot: 'T0', spoolId },
        ],
        inventory,
      }),
    ).toEqual([])
  }
  expect(
    resolveActiveSpools({
      moonrakerSpoolId: null,
      assignments: [
        { printerKey: 'a', slot: 'T0', spoolId: 99 },
        { printerKey: 'a', slot: 'T0', spoolId: 1 },
      ],
      inventory,
    }).map((row) => ({ slot: row.slot, spoolId: row.spoolId })),
  ).toEqual([{ slot: 'T0', spoolId: 1 }])
})
