// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict'
import test from 'node:test'
import type { SlotAssignment } from '../../apps/farm/app/utils/spool-features-types.ts'
import {
  loadedSpoolSlots,
  rankSlots,
  rankSlotsForJob,
  type LoadedSlot,
} from '../../apps/farm/app/utils/spool-job-match.ts'
import type { SpoolItem } from '../../apps/farm/app/utils/spool-library-types.ts'

const spool = (id: unknown, extra: Partial<SpoolItem> = {}): SpoolItem => ({
  id: id as number,
  registered: '2026-01-01T00:00:00Z',
  filament: {
    id: 1,
    registered: '2026-01-01T00:00:00Z',
    material: 'PLA',
    color_hex: 'FF0000',
    density: 1.24,
    diameter: 1.75,
    extra: {},
  },
  remaining_weight: 500,
  used_weight: 0,
  used_length: 0,
  archived: false,
  extra: {},
  ...extra,
})

const binding = (
  spoolId: unknown,
  extra: Partial<SlotAssignment> = {},
): SlotAssignment => ({
  id: 'assignment',
  spoolId: spoolId as number,
  printerId: 'printer-a',
  slotKind: 'ams',
  slotIndex: 0,
  assignedAt: 1,
  unassignedAt: null,
  ...extra,
})

const matches = (
  assignments: readonly SlotAssignment[],
  spools: readonly SpoolItem[],
) =>
  loadedSpoolSlots(assignments, spools).map((entry) => [
    entry.key,
    entry.printerId,
    entry.spool.id,
  ])

test('exact identifiers match their own spool and printer', () => {
  const assignments = [
    binding(1),
    binding(2, { printerId: 'printer-b' }),
    binding(3, { slotKind: 'toolhead' }),
    binding(4, { slotIndex: 1 }),
  ]
  const spools = [spool(4), spool(3), spool(2), spool(1)]
  assert.deepEqual(matches(assignments, spools), [
    ['printer-a:ams:0', 'printer-a', 1],
    ['printer-b:ams:0', 'printer-b', 2],
    ['printer-a:toolhead:0', 'printer-a', 3],
    ['printer-a:ams:1', 'printer-a', 4],
  ])
})

test('a decimal string identifier still matches the same number', () => {
  assert.deepEqual(matches([binding('12')], [spool(12)]), [
    ['printer-a:ams:0', 'printer-a', 12],
  ])
  assert.deepEqual(matches([binding(12)], [spool('12')]), [
    ['printer-a:ams:0', 'printer-a', '12'],
  ])
})

test('a missing or malformed spool identifier matches nothing', () => {
  const invalid = [
    undefined,
    null,
    '',
    ' ',
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    'abc',
  ]
  for (const left of invalid)
    for (const right of invalid)
      assert.deepEqual(
        matches([binding(left)], [spool(right)]),
        [],
        `binding ${String(left)} must not match spool ${String(right)}`,
      )
})

test('loose numeric coercion cannot turn another value into an identifier', () => {
  for (const value of [true, [1], '1e0', '0x1', ' 1 ', '01', '1.0']) {
    assert.deepEqual(matches([binding(value)], [spool(1)]), [], String(value))
    assert.deepEqual(matches([binding(1)], [spool(value)]), [], String(value))
  }
})

test('a binding without a printer identifier is left out', () => {
  for (const printerId of [undefined, null, '', '   '])
    assert.deepEqual(
      matches(
        [binding(1, { printerId: printerId as unknown as string })],
        [spool(1)],
      ),
      [],
      String(printerId),
    )
})

test('two different records under one spool identifier are ambiguous', () => {
  const first = spool(1, { remaining_weight: 900 })
  const second = spool(1, { remaining_weight: 5 })
  const other = spool(2)
  const assignments = [binding(1), binding(2, { slotIndex: 1 })]
  const expected = [['printer-a:ams:1', 'printer-a', 2]]
  assert.deepEqual(matches(assignments, [first, second, other]), expected)
  assert.deepEqual(matches(assignments, [second, other, first]), expected)
  assert.deepEqual(
    matches(assignments, [first, spool(1, { archived: true }), other]),
    expected,
  )
  assert.deepEqual(
    matches(assignments, [first, spool('1'), first, other]),
    expected,
  )
})

test('the very same record listed twice is not ambiguous', () => {
  const only = spool(1)
  assert.deepEqual(matches([binding(1)], [only, only]), [
    ['printer-a:ams:0', 'printer-a', 1],
  ])
})

test('a slot claimed by different spools matches none of them', () => {
  const other = binding(3, { slotIndex: 1 })
  const expected = [['printer-a:ams:1', 'printer-a', 3]]
  const spools = [spool(1), spool(2), spool(3)]
  assert.deepEqual(
    matches([binding(1), binding(2), other], spools),
    expected,
    'two live spools',
  )
  for (const unresolved of [99, undefined])
    assert.deepEqual(
      matches([binding(1), binding(unresolved), other], spools),
      expected,
      `conflict with ${String(unresolved)}`,
    )
})

test('a spool claimed by different slots or printers matches neither', () => {
  for (const elsewhere of [
    { printerId: 'printer-b' },
    { slotIndex: 1 },
    { slotKind: 'toolhead' as const },
  ])
    assert.deepEqual(
      matches(
        [
          binding(1),
          binding('1', elsewhere),
          binding(2, { printerId: 'printer-c' }),
        ],
        [spool(1), spool(2)],
      ),
      [['printer-c:ams:0', 'printer-c', 2]],
      JSON.stringify(elsewhere),
    )
})

test('a repeated binding of one spool to one slot is listed once', () => {
  assert.deepEqual(
    matches([binding(1), binding(1, { id: 'again' })], [spool(1)]),
    [['printer-a:ams:0', 'printer-a', 1]],
  )
})

test('closed bindings do not make the open one ambiguous', () => {
  assert.deepEqual(
    matches(
      [
        binding(1, { printerId: 'printer-b', unassignedAt: 2 }),
        binding(2, { unassignedAt: 0 }),
        binding(1),
      ],
      [spool(1), spool(2)],
    ),
    [['printer-a:ams:0', 'printer-a', 1]],
  )
})

// The module has no job or printer identifiers to compare when ranking: a job
// is only its filament requirements, ranked against every slot it is given.
test('ranking keeps each slot as given and never matches by identifier', () => {
  const slots: LoadedSlot[] = [
    { key: '1', label: 'Slot 1', materialType: 'PETG', colorHex: 'FF0000' },
    { key: '2', label: 'Slot 2', materialType: 'PLA', colorHex: 'FF0000' },
  ]
  const [ranking] = rankSlotsForJob([{ type: 'PLA', colour: '#FF0000' }], slots)
  assert.deepEqual(
    ranking!.candidates.map((entry) => [entry.slot.key, entry.match.kind]),
    [
      ['2', 'match'],
      ['1', 'material-differs'],
    ],
  )
  assert.equal(ranking!.candidates[0]!.slot, slots[1])
  assert.deepEqual(rankSlotsForJob([], slots), [])
})

test('missing requirement data is never reported as a match', () => {
  const slots: LoadedSlot[] = [
    { key: 'a', label: 'Slot 1', remainingGrams: 500 },
    { key: 'b', label: 'Slot 2', materialType: '', colorHex: '' },
  ]
  for (const entry of rankSlots({}, slots)) {
    assert.equal(entry.match.kind, 'material-unknown')
    assert.equal(entry.match.tone, 'unknown')
  }
})
