import assert from 'node:assert/strict'
import fs, { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import {
  createActiveSpoolAssignmentStore,
  type ActiveSpoolAssignment,
  type ActiveSpoolAssignmentStore,
} from '../../packages/connector/src/spoolman/active-assignments.ts'

const target = { printerKey: 'printer-a', slot: 'ams:0:0', spoolId: 1 }
const otherTool = { printerKey: 'printer-a', slot: 'ams:0:1', spoolId: 2 }
const otherPrinter = { printerKey: 'printer-b', slot: 'ams:0:0', spoolId: 3 }
const seeded = [target, otherTool, otherPrinter]

async function assignmentsPath(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'spool-assignment-bounds-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return join(dir, 'assignments.json')
}

function documentOf(assignments: readonly unknown[]) {
  return `${JSON.stringify({ version: 1, assignments })}\n`
}

function sorted(rows: readonly ActiveSpoolAssignment[]) {
  return [...rows].sort((a, b) =>
    `${a.printerKey} ${a.slot}`.localeCompare(`${b.printerKey} ${b.slot}`),
  )
}

/** Both the live store and a restarted one must hold exactly these rows. */
async function assertRows(
  store: ActiveSpoolAssignmentStore,
  path: string,
  expected: readonly ActiveSpoolAssignment[],
) {
  assert.deepEqual(sorted(await store.list()), sorted(expected))
  assert.deepEqual(
    sorted(await createActiveSpoolAssignmentStore(path).list()),
    sorted(expected),
  )
}

async function seed(path: string) {
  const store = createActiveSpoolAssignmentStore(path)
  for (const row of seeded) await store.assign(row)
  return store
}

const control = ['\u0000', '\n', '\u001f', '\u007f']
const badPrinterKeys = [
  '',
  'p'.repeat(129),
  ...control.map((character) => `printer-a${character}`),
]
const badSlots = [
  '',
  's'.repeat(33),
  ...control.map((character) => `ams:0:0${character}`),
]

test('malformed updates are refused and leave every assignment as it was', async (t) => {
  const path = await assignmentsPath(t)
  const store = await seed(path)
  const before = await readFile(path, 'utf8')
  const malformed: unknown[] = [
    ...badPrinterKeys.map((printerKey) => ({ ...target, printerKey })),
    ...badSlots.map((slot) => ({ ...target, slot })),
    ...[0, -1, 1.5, Number.NaN, Infinity, 2 ** 53, '9', null, undefined].map(
      (spoolId) => ({ ...target, spoolId }),
    ),
    { ...target, printerKey: 7 },
    { ...target, slot: ['ams:0:0'] },
    { ...target, spoolId: 9, tool: 'ams:0:1' },
    { printerKey: target.printerKey, spoolId: 9 },
    null,
    [target],
  ]

  for (const input of malformed)
    await assert.rejects(
      store.assign(input as ActiveSpoolAssignment),
      JSON.stringify(input),
    )
  for (const printerKey of badPrinterKeys) {
    await assert.rejects(store.clear(printerKey, target.slot))
    await assert.rejects(store.listForPrinter(printerKey))
  }
  for (const slot of badSlots)
    await assert.rejects(store.clear(target.printerKey, slot))

  assert.equal(await readFile(path, 'utf8'), before)
  await assertRows(store, path, seeded)
})

test('keys at the length limits and look-alike keys stay independent', async (t) => {
  const path = await assignmentsPath(t)
  const store = createActiveSpoolAssignmentStore(path)
  const rows = [
    { printerKey: 'p'.repeat(128), slot: 's'.repeat(32), spoolId: 1 },
    { printerKey: 'a', slot: 'b:c', spoolId: 2 },
    { printerKey: 'a:b', slot: 'c', spoolId: 3 },
    { printerKey: 'a b', slot: 'c', spoolId: 4 },
    { printerKey: 'a', slot: 'b c', spoolId: 5 },
    { printerKey: 'A', slot: 'b:c', spoolId: Number.MAX_SAFE_INTEGER },
  ]
  for (const row of rows) await store.assign(row)
  await assertRows(store, path, rows)
  assert.deepEqual(await store.listForPrinter('a'), [rows[1], rows[4]])

  await store.clear('a', 'b:c')
  await assertRows(
    store,
    path,
    rows.filter((row) => row !== rows[1]),
  )
})

test('duplicate and repeated updates touch only their own printer and tool', async (t) => {
  const path = await assignmentsPath(t)
  const store = await seed(path)

  await Promise.all([
    store.assign({ ...target, spoolId: 10 }),
    store.assign({ ...target, spoolId: 10 }),
    store.assign({ ...target, spoolId: 11 }),
  ])
  await assertRows(store, path, [
    { ...target, spoolId: 11 },
    otherTool,
    otherPrinter,
  ])

  await Promise.all([
    store.clear(target.printerKey, target.slot),
    store.clear(target.printerKey, target.slot),
    store.clear('printer-c', target.slot),
  ])
  await assertRows(store, path, [otherTool, otherPrinter])
})

test('duplicate rows on disk collapse without disturbing other rows', async (t) => {
  const path = await assignmentsPath(t)
  await writeFile(
    path,
    documentOf([...seeded, { ...target, spoolId: 10 }, target]),
  )
  const store = createActiveSpoolAssignmentStore(path)
  await assertRows(store, path, seeded)

  await store.assign({ ...target, spoolId: 12 })
  await assertRows(store, path, [
    { ...target, spoolId: 12 },
    otherTool,
    otherPrinter,
  ])
})

test('a malformed file is never rewritten by an update', async (t) => {
  const path = await assignmentsPath(t)
  const files = [
    '',
    '{"version":1,"assignments":[',
    JSON.stringify({ version: 2, assignments: seeded }),
    JSON.stringify({ version: 1, assignments: seeded, extra: true }),
    documentOf([...seeded, { ...target, spoolId: 0 }]),
    documentOf([...seeded, { ...target, slot: 'ams\u00000' }]),
  ]
  for (const contents of files) {
    await writeFile(path, contents)
    const store = createActiveSpoolAssignmentStore(path)
    await assert.rejects(store.list(), contents)
    await assert.rejects(store.assign(otherPrinter), contents)
    await assert.rejects(store.clear('printer-a', 'ams:0:0'), contents)
    assert.equal(await readFile(path, 'utf8'), contents)
  }

  // Once the operator repairs the file the same store accepts updates again.
  await writeFile(path, 'not json')
  const store = createActiveSpoolAssignmentStore(path)
  await assert.rejects(store.assign(target))
  await writeFile(path, documentOf([otherTool]))
  await store.assign(target)
  await assertRows(store, path, [target, otherTool])
})

test('an update past the row limit is refused without evicting any row', async (t) => {
  const path = await assignmentsPath(t)
  const rows = Array.from({ length: 2048 }, (_, index) => ({
    printerKey: `printer-${index}`,
    slot: 'external',
    spoolId: index + 1,
  }))
  await writeFile(path, documentOf(rows))
  const store = createActiveSpoolAssignmentStore(path)
  const before = await readFile(path, 'utf8')

  await assert.rejects(store.assign(target))
  assert.equal(await readFile(path, 'utf8'), before)
  await assertRows(store, path, rows)

  const replaced = { ...rows[0]!, spoolId: 9000 }
  await store.assign(replaced)
  await assertRows(store, path, [replaced, ...rows.slice(1)])
})

test('a failed write is not cached and does not block later updates', async (t) => {
  const path = await assignmentsPath(t)
  const store = await seed(path)
  // A directory in place of the file makes the final rename fail.
  await rm(path)
  await mkdir(path)
  await assert.rejects(store.assign({ ...target, spoolId: 10 }))
  await assert.rejects(store.clear(otherTool.printerKey, otherTool.slot))
  assert.deepEqual(sorted(await store.list()), sorted(seeded))

  await rm(path, { recursive: true })
  await store.assign({ ...otherPrinter, spoolId: 30 })
  await assertRows(store, path, [
    target,
    otherTool,
    { ...otherPrinter, spoolId: 30 },
  ])
})

/**
 * Holds the result of the first file read until released, so a read started
 * before an update can finish after it.
 */
function delayFirstRead(t: TestContext) {
  const real = fs.readFile
  const gate = Promise.withResolvers<void>()
  const captured = Promise.withResolvers<void>()
  let first = true
  t.mock.method(fs, 'readFile', async (...args: Parameters<typeof real>) => {
    if (!first) return real(...args)
    first = false
    try {
      return await real(...args)
    } finally {
      captured.resolve()
      await gate.promise
    }
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  return { captured: captured.promise, release: () => gate.resolve() }
}

for (const initial of [[otherTool], undefined]) {
  const name = initial ? 'an older file' : 'a missing file'
  test(`a late read of ${name} cannot discard a committed assignment`, async (t) => {
    const path = await assignmentsPath(t)
    if (initial) await writeFile(path, documentOf(initial))
    const store = createActiveSpoolAssignmentStore(path)
    const read = delayFirstRead(t)

    const early = store.listForPrinter('printer-a')
    await read.captured
    await store.assign(otherPrinter)
    read.release()
    await early

    await store.assign(target)
    await assertRows(store, path, [...(initial ?? []), otherPrinter, target])
  })
}
