import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openFilamentRunJournal } from '../../packages/connector/src/control/filament-run-journal.ts'
import {
  createFilamentRunAccounting,
  type ActiveSpoolRef,
  type RunCompletion,
} from '../../packages/connector/src/spoolman/filament-run.ts'

const NONFINITE = [Number.NaN, Infinity, -Infinity]
/** What a counter reset can leave behind: nothing, or less than nothing. */
const RESET = [0, -0, -12.5]

/** A journal on a temporary disk and an in-process Spoolman that only records. */
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'spool-run-bounds-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const uses: { path: string; body: unknown }[] = []
  /** A fresh journal and accounting over the same file, as after a restart. */
  const open = () => {
    const journal = openFilamentRunJournal({
      path: join(dir, 'filament-runs.json'),
    })
    const accounting = createFilamentRunAccounting({
      journal,
      origin: 'http://127.0.0.1:9',
      fetch: async (url, init) => {
        uses.push({
          path: new URL(String(url)).pathname,
          body: JSON.parse(String(init?.body)) as unknown,
        })
        return new Response(null, { status: 200 })
      },
    })
    return { journal, accounting }
  }
  return { uses, open, ...open() }
}

const spools = (
  source: ActiveSpoolRef['source'] = 'assignment',
): ActiveSpoolRef[] => [
  { tool: 'T0', spoolId: 7, source },
  { tool: 'T1', spoolId: 8, source },
]
const run = (over: Partial<RunCompletion> = {}): RunCompletion => ({
  printerKey: 'printer-1',
  endedAt: 1_000,
  outcome: 'completed',
  usage: [{ tool: 'T0', grams: 12.5 }],
  spoolsAtStart: spools(),
  spoolsAtEnd: spools(),
  ...over,
})

test('a reset or nonfinite counter records unknown and never debits', async (t) => {
  const { accounting, journal, uses } = setup(t)
  let endedAt = 0
  for (const value of [...RESET, ...NONFINITE])
    for (const quantity of ['grams', 'millimetres'] as const) {
      const outcomes = await accounting.completeRun(
        run({
          endedAt: ++endedAt,
          usage: [{ tool: 'T0', [quantity]: value }],
        }),
      )
      assert.partialDeepStrictEqual(
        outcomes,
        [{ status: 'unknown', reason: 'usage-missing', duplicate: false }],
        `${quantity}=${value}`,
      )
    }
  assert.deepEqual(uses, [])
  for (const entry of journal.list())
    assert.deepEqual([entry.grams, entry.millimetres], [null, null])
})

test('an unusable weight falls back to the measured length only', async (t) => {
  const { accounting, uses } = setup(t)
  let endedAt = 0
  for (const grams of [...RESET, ...NONFINITE]) {
    const outcomes = await accounting.completeRun(
      run({
        endedAt: ++endedAt,
        usage: [{ tool: 'T0', grams, millimetres: 400 }],
      }),
    )
    assert.equal(outcomes[0]?.status, 'applied', `grams=${grams}`)
  }
  assert.deepEqual(
    uses.map((use) => use.body),
    Array.from({ length: endedAt }, () => ({ use_length: 400 })),
  )
})

test('one nonfinite tool does not stop the other tools of the same run', async (t) => {
  const { accounting, uses } = setup(t)
  const outcomes = await accounting.completeRun(
    run({
      usage: [
        { tool: 'T0', grams: Infinity },
        { tool: 'T1', grams: 4 },
      ],
    }),
  )
  assert.partialDeepStrictEqual(outcomes, [
    { tool: 'T0', status: 'unknown', reason: 'usage-missing' },
    { tool: 'T1', status: 'applied' },
  ])
  assert.deepEqual(uses, [
    { path: '/api/v1/spool/8/use', body: { use_weight: 4 } },
  ])
})

test('a nonfinite quantity on a record-only run is not stored or debited', async (t) => {
  const { accounting, journal, uses } = setup(t)
  const outcomes = await accounting.completeRun(
    run({
      usage: [{ tool: 'T0', millimetres: Infinity }],
      spoolsAtStart: spools('moonraker'),
      spoolsAtEnd: spools('moonraker'),
    }),
  )
  assert.partialDeepStrictEqual(outcomes, [
    { status: 'unknown', reason: 'usage-missing' },
  ])
  assert.equal(journal.list()[0]?.millimetres, null)
  assert.deepEqual(uses, [])
})

test('a measured value after an unusable one debits exactly once', async (t) => {
  const { accounting, uses } = setup(t)
  await accounting.completeRun(
    run({ usage: [{ tool: 'T0', grams: Infinity }] }),
  )
  assert.partialDeepStrictEqual(await accounting.completeRun(run()), [
    { status: 'applied', duplicate: false },
  ])
  assert.partialDeepStrictEqual(await accounting.completeRun(run()), [
    { status: 'applied', duplicate: true },
  ])
  assert.deepEqual(
    uses.map((use) => use.body),
    [{ use_weight: 12.5 }],
  )
})

test('a repeat with a reset, nonfinite or changed counter leaves the applied debit alone, also after restart', async (t) => {
  const { accounting, journal, uses, open } = setup(t)
  await accounting.completeRun(run())
  const applied = journal.list()
  const repeats = [...RESET, ...NONFINITE, 3, 12.5, 40]
  for (const current of [accounting, open().accounting])
    for (const grams of repeats)
      assert.partialDeepStrictEqual(
        await current.completeRun(run({ usage: [{ tool: 'T0', grams }] })),
        [{ status: 'applied', duplicate: true }],
        `grams=${grams}`,
      )
  assert.deepEqual(
    uses.map((use) => use.body),
    [{ use_weight: 12.5 }],
  )
  assert.deepEqual(open().journal.list(), applied)
})

test('a tool listed twice or observed concurrently is debited once', async (t) => {
  const { accounting, uses } = setup(t)
  const twice = run({
    usage: [
      { tool: 'T0', grams: 5 },
      { tool: 'T0', grams: 5 },
    ],
  })
  const outcomes = (
    await Promise.all([
      accounting.completeRun(twice),
      accounting.completeRun(twice),
    ])
  ).flat()
  assert.equal(outcomes.filter((outcome) => !outcome.duplicate).length, 1)
  assert.deepEqual(uses, [
    { path: '/api/v1/spool/7/use', body: { use_weight: 5 } },
  ])
})
