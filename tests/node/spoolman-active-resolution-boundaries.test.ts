import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveActiveSpools } from '../../packages/connector/src/spoolman/resolve-active-spools.ts'
import { SpoolmanSpool } from '../../packages/connector/src/spoolman/read.ts'

function spool(id: number) {
  return SpoolmanSpool.parse({
    id,
    filament: { id, name: `Filament ${id}` },
    archived: false,
  })
}

const inventory = [spool(1), spool(2), spool(3)]
const assignment = (slot: string, spoolId: number) => ({
  printerKey: 'printer-a',
  slot,
  spoolId,
})
const row = (slot: string, spoolId: number) => ({
  slot,
  spoolId,
  name: `Filament ${spoolId}`,
})
const manual = (assignments: ReturnType<typeof assignment>[]) =>
  resolveActiveSpools({ moonrakerSpoolId: null, assignments, inventory })

test('no assignments or an empty inventory resolve to no active spool', () => {
  assert.deepEqual(manual([]), [])
  assert.deepEqual(
    resolveActiveSpools({
      moonrakerSpoolId: null,
      assignments: [assignment('ams:0:0', 1)],
      inventory: [],
    }),
    [],
  )
  assert.deepEqual(
    resolveActiveSpools({
      moonrakerSpoolId: 1,
      assignments: [],
      inventory: [],
    }),
    [],
  )
})

test('a tool with a missing spool does not take another tool spool', () => {
  assert.deepEqual(
    manual([
      assignment('ams:0:0', 1),
      assignment('ams:0:1', 99),
      assignment('ams:0:2', 3),
    ]),
    [row('ams:0:0', 1), row('ams:0:2', 3)],
  )
})

test('each tool keeps its own spool whatever the inventory order', () => {
  const assignments = [assignment('tool1', 3), assignment('tool0', 1)]
  const expected = [row('tool1', 3), row('tool0', 1)]
  assert.deepEqual(manual(assignments), expected)
  assert.deepEqual(
    resolveActiveSpools({
      moonrakerSpoolId: null,
      assignments,
      inventory: [...inventory].reverse(),
    }),
    expected,
  )
})

test('one spool assigned to two tools is reported on exactly those tools', () => {
  assert.deepEqual(manual([assignment('tool0', 2), assignment('tool1', 2)]), [
    row('tool0', 2),
    row('tool1', 2),
  ])
})

test('a repeated slot resolves once, to its last assignment', () => {
  assert.deepEqual(
    manual([
      assignment('tool0', 1),
      assignment('tool1', 3),
      assignment('tool0', 2),
    ]),
    [row('tool0', 2), row('tool1', 3)],
  )
  assert.deepEqual(manual([assignment('tool0', 1), assignment('tool0', 1)]), [
    row('tool0', 1),
  ])
})

test('a replaced assignment does not return when its successor is missing', () => {
  assert.deepEqual(
    manual([
      assignment('tool0', 1),
      assignment('tool1', 3),
      assignment('tool0', 99),
    ]),
    [row('tool1', 3)],
  )
})

test('the Moonraker spool is reported alone, never merged with assignments', () => {
  assert.deepEqual(
    resolveActiveSpools({
      moonrakerSpoolId: 2,
      assignments: [assignment('external', 1), assignment('tool1', 3)],
      inventory,
    }),
    [row('external', 2)],
  )
})

test('an unknown Moonraker spool does not fall back to an assigned spool', () => {
  for (const moonrakerSpoolId of [99, 0])
    assert.deepEqual(
      resolveActiveSpools({
        moonrakerSpoolId,
        assignments: [assignment('external', 1), assignment('tool1', 3)],
        inventory,
      }),
      [],
    )
})

test('more than 17 resolved tools is refused, not truncated', () => {
  const tools = (count: number) =>
    Array.from({ length: count }, (_, index) => assignment(`tool${index}`, 1))
  assert.equal(manual(tools(17)).length, 17)
  assert.throws(() => manual(tools(18)), { name: 'ZodError' })
})
