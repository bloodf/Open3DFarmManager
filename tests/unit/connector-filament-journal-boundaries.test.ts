// Persistence boundaries of the filament run journal: what a failing disk or a
// full journal does to the identity that keeps one debit per run attempt.
// Files live in an owned temporary directory; Spoolman is an in-process fake.
import { createHash } from 'node:crypto'
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  openFilamentRunJournal,
  type FilamentClaim,
  type FilamentRunEntry,
} from '../../packages/connector/src/control/filament-run-journal.ts'
import {
  createFilamentRunAccounting,
  type RunCompletion,
} from '../../packages/connector/src/spoolman/filament-run.ts'

/** Faults and observations of the disk calls; everything else is the real one. */
const disk = vi.hoisted(() => ({
  shortWrites: false,
  fail: undefined as 'file-sync' | 'rename' | 'directory-sync' | undefined,
  events: [] as string[],
}))

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const ioError = () => Object.assign(new Error('EIO'), { code: 'EIO' })
  return {
    ...real,
    // A write that accepts only part of the buffer, as a filling disk does.
    writeSync: (fd: number, data: string) =>
      real.writeSync(fd, disk.shortWrites ? data.slice(0, 16) : data),
    fsyncSync: (fd: number) => {
      const kind = real.fstatSync(fd).isDirectory() ? 'directory' : 'file'
      if (disk.fail === `${kind}-sync`) throw ioError()
      real.fsyncSync(fd)
      disk.events.push(`${kind}-sync`)
    },
    renameSync: (from: string, to: string) => {
      if (disk.fail === 'rename') throw ioError()
      real.renameSync(from, to)
      disk.events.push('rename')
    },
  }
})

let dir: string
let path: string
beforeEach(() => {
  disk.shortWrites = false
  disk.fail = undefined
  disk.events = []
  dir = mkdtempSync(join(tmpdir(), 'filament-journal-'))
  path = join(dir, 'filament-runs.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const keyOf = (seed: string) => createHash('sha256').update(seed).digest('hex')
const claim = (over: Partial<FilamentClaim> = {}): FilamentClaim => ({
  key: keyOf('run-1/T0'),
  printerKey: 'printer-1',
  tool: 'T0',
  spoolId: 7,
  status: 'pending',
  reason: null,
  grams: 12.5,
  millimetres: null,
  ...over,
})
const open = () => openFilamentRunJournal({ path, now: () => 5_000 })
const onDisk = () =>
  (JSON.parse(readFileSync(path, 'utf8')) as { entries: FilamentRunEntry[] })
    .entries

const run: RunCompletion = {
  printerKey: 'printer-1',
  runId: 'run-1',
  endedAt: 1_000,
  outcome: 'completed',
  usage: [{ tool: 'T0', grams: 12.5 }],
  spoolsAtStart: [{ tool: 'T0', spoolId: 7, source: 'assignment' }],
  spoolsAtEnd: [{ tool: 'T0', spoolId: 7, source: 'assignment' }],
}
/** Accounting over a freshly opened journal, as after a (re)start. */
function connector(debits: string[], whileInFlight?: () => void) {
  const journal = open()
  const accounting = createFilamentRunAccounting({
    journal,
    origin: 'http://127.0.0.1:9',
    fetch: async (_url, init) => {
      debits.push(String(init?.body))
      whileInFlight?.()
      return new Response(null, { status: 200 })
    },
  })
  return { journal, accounting }
}

test('a short write never replaces the journal with a truncated one', () => {
  const journal = open()
  journal.claim(claim())
  disk.shortWrites = true
  journal.finish(claim().key, 'applied')
  disk.shortWrites = false

  expect(onDisk()).toMatchObject([{ status: 'applied' }])
  expect(open().claim(claim()).claimed).toBe(false)
})

test.each(['file-sync', 'rename'] as const)(
  'a failed %s keeps the last durable journal and leaves no temporary copy',
  (fault) => {
    const journal = open()
    journal.claim(claim())
    const before = readFileSync(path, 'utf8')

    disk.fail = fault
    expect(() => journal.finish(claim().key, 'applied')).toThrow('EIO')

    expect(readFileSync(path, 'utf8')).toBe(before)
    expect(readdirSync(dir)).toEqual(['filament-runs.json'])
    expect(journal.get(claim().key)?.status).toBe('pending')
  },
)

test('a claim returns only after the file and then its directory are synced', () => {
  const journal = open()
  journal.claim(claim())
  expect(disk.events).toEqual(['file-sync', 'rename', 'directory-sync'])
})

test.each(['file-sync', 'rename', 'directory-sync'] as const)(
  'no debit is sent when the claim fails at %s, and recovery charges once',
  async (fault) => {
    const debits: string[] = []
    const { accounting } = connector(debits)
    disk.fail = fault
    await expect(accounting.completeRun(run)).rejects.toThrow('EIO')
    expect(debits).toEqual([])

    disk.fail = undefined
    await accounting.completeRun(run)
    await accounting.completeRun(run)
    await connector(debits).accounting.completeRun(run)
    expect(debits).toEqual(['{"use_weight":12.5}'])
  },
)

test.each(['file-sync', 'rename', 'directory-sync'] as const)(
  'a debit whose result fails at %s is never sent again, also after restart',
  async (fault) => {
    const debits: string[] = []
    const { accounting } = connector(debits, () => (disk.fail = fault))
    await expect(accounting.completeRun(run)).rejects.toThrow('EIO')
    disk.fail = undefined

    expect(await accounting.completeRun(run)).toMatchObject([
      { duplicate: true },
    ])
    const restarted = connector(debits)
    expect(await restarted.accounting.completeRun(run)).toMatchObject([
      { duplicate: true },
    ])
    expect(debits).toHaveLength(1)
  },
)

test('a restart that cannot record the in-flight entry refuses to open', () => {
  open().claim(claim())
  disk.fail = 'rename'
  expect(open).toThrow('EIO')
  expect(onDisk()).toMatchObject([{ status: 'pending' }])

  disk.fail = undefined
  expect(open().get(claim().key)).toMatchObject({
    status: 'uncertain',
    reason: 'restart-while-pending',
  })
})

const CAPACITY = 20_000
/** A full journal: settled entries, oldest first, plus the given ones. */
function fill(...extra: Partial<FilamentRunEntry>[]) {
  const entry = (over: Partial<FilamentRunEntry>, index: number) => ({
    ...claim({ key: keyOf(`old-${index}`), status: 'applied' }),
    createdAt: index,
    updatedAt: index,
    ...over,
  })
  const entries = Array.from({ length: CAPACITY }, (_, index) =>
    entry(extra[index - (CAPACITY - extra.length)] ?? {}, index),
  )
  writeFileSync(path, JSON.stringify({ version: 1, entries }))
}

test('superseding a placeholder in a full journal forgets no charged run', () => {
  const placeholder = keyOf('run-without-usage/T0')
  fill({ key: placeholder, status: 'unknown', reason: 'usage-missing' })
  const journal = open()

  expect(journal.claim(claim({ key: placeholder })).claimed).toBe(true)

  expect(journal.list()).toHaveLength(CAPACITY)
  expect(journal.claim(claim({ key: keyOf('old-0') })).claimed).toBe(false)
})

test('a new run in a full journal evicts old settled entries, never unresolved ones', () => {
  // The unresolved entry is older than every settled one.
  const unresolved = keyOf('lost-response/T0')
  fill({ key: unresolved, status: 'uncertain', updatedAt: 0, createdAt: 0 })
  const journal = open()

  expect(journal.claim(claim()).claimed).toBe(true)

  expect(journal.get(unresolved)?.status).toBe('uncertain')
  expect(journal.get(keyOf('old-0'))).toBeUndefined()
  expect(journal.list()).toHaveLength(CAPACITY - 1_000 + 1)
})
