// Owned temporary files only: no printer, simulator, database or network.
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openQueueCollectionJournal } from '../../packages/connector/src/control/queue-collection-journal.ts'

type Stage = 'write' | 'file-sync' | 'rename' | 'directory-sync'

const disk = vi.hoisted(() => ({
  fail: undefined as string | undefined,
  syncs: 0,
  opens: 0,
}))

// The real filesystem, with one injectable interruption per save stage.
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const interrupt = (stage: string) => {
    if (disk.fail === stage) throw new Error(`interrupted at ${stage}`)
  }
  return {
    ...real,
    openSync(...args: Parameters<typeof real.openSync>) {
      disk.opens++
      return real.openSync(...args)
    },
    writeFileSync(...args: Parameters<typeof real.writeFileSync>) {
      if (typeof args[0] === 'number') interrupt('write')
      return real.writeFileSync(...args)
    },
    fsyncSync(fd: number) {
      // A save syncs the temporary file first, then its directory.
      interrupt(++disk.syncs % 2 === 1 ? 'file-sync' : 'directory-sync')
      return real.fsyncSync(fd)
    },
    renameSync(...args: Parameters<typeof real.renameSync>) {
      interrupt('rename')
      return real.renameSync(...args)
    },
  }
})

const dirs: string[] = []
afterEach(() => {
  disk.fail = undefined
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})
function journalPath() {
  const dir = mkdtempSync(join(tmpdir(), 'collection-journal-boundaries-'))
  dirs.push(dir)
  return { dir, path: join(dir, 'queue-collection.json') }
}
function interruptAt(stage: Stage) {
  disk.syncs = 0
  disk.fail = stage
}

const beforeRename: Stage[] = ['write', 'file-sync', 'rename']

describe('collection journal interrupted saves', () => {
  it.each(beforeRename)(
    'keeps the durable hold when a confirmation is interrupted at %s',
    (stage) => {
      const { dir, path } = journalPath()
      const released = vi.fn()
      const journal = openQueueCollectionJournal(path, released)
      journal.complete('printer', '5000')

      interruptAt(stage)
      expect(() => journal.confirmThrough('printer', 5000)).toThrow(
        `interrupted at ${stage}`,
      )
      expect(released).not.toHaveBeenCalled()
      expect(readdirSync(dir)).toEqual(['queue-collection.json'])

      // The disk recovers, but this instance never writes again.
      disk.fail = undefined
      const opens = disk.opens
      for (const use of [
        () => journal.read('printer'),
        () => journal.blocked('printer'),
        () => journal.awaiting('printer'),
        () => journal.confirm('printer', '5000'),
        () => journal.confirmThrough('printer', 5000),
        () => journal.confirmInitial('other'),
        () => journal.dispatched('other', 1),
      ])
        expect(use).toThrow('Collection journal unavailable')
      expect(disk.opens).toBe(opens)
      expect(released).not.toHaveBeenCalled()

      const restarted = openQueueCollectionJournal(path)
      expect(restarted.awaiting('printer')).toEqual(['5000'])
    },
  )

  it.each(beforeRename)(
    'records no initial plate clearance when interrupted at %s',
    (stage) => {
      const { path } = journalPath()
      const released = vi.fn()
      const journal = openQueueCollectionJournal(path, released)
      interruptAt(stage)
      expect(() => journal.confirmInitial('printer')).toThrow()
      expect(released).not.toHaveBeenCalled()
      disk.fail = undefined
      expect(openQueueCollectionJournal(path).read('printer')).toEqual({
        attempts: [],
      })
    },
  )

  it('reports a failed directory sync without releasing, and keeps a renamed start marker', () => {
    const { path } = journalPath()
    const released = vi.fn()
    const journal = openQueueCollectionJournal(path, released)
    interruptAt('directory-sync')
    expect(() => journal.dispatched('printer', 1000)).toThrow()
    expect(() => journal.blocked('printer')).toThrow()
    disk.fail = undefined
    expect(openQueueCollectionJournal(path).blocked('printer')).toBe(true)
    expect(released).not.toHaveBeenCalled()
  })

  it('never adopts a temporary file left by a crashed save', () => {
    const { path } = journalPath()
    openQueueCollectionJournal(path).complete('printer', '5000')
    writeFileSync(
      `${path}.1.crashed.tmp`,
      JSON.stringify({
        version: 1,
        printers: {
          printer: { attempts: [{ id: '5000', status: 'collected' }] },
        },
      }),
    )
    expect(openQueueCollectionJournal(path).awaiting('printer')).toEqual([
      '5000',
    ])
  })
})

describe('collection journal confirmation identity', () => {
  it('confirms one printer only and keeps its unresolved start marker', () => {
    const { path } = journalPath()
    const journal = openQueueCollectionJournal(path)
    journal.complete('printer-a', '5000')
    journal.complete('printer-b', '5000')
    journal.dispatched('printer-a', 6000)
    expect(journal.confirmThrough('printer-a', 9000)).toBe(1)
    expect(() => journal.confirmInitial('printer-a')).toThrow()

    const restarted = openQueueCollectionJournal(path)
    expect(restarted.read('printer-a').dispatchedAt).toBe(6000)
    expect(restarted.blocked('printer-a')).toBe(true)
    expect(restarted.awaiting('printer-b')).toEqual(['5000'])
  })

  it('refuses initial clearance while the first start is unresolved', () => {
    const { path } = journalPath()
    const released = vi.fn()
    const journal = openQueueCollectionJournal(path, released)
    journal.dispatched('printer', 1000)
    expect(() => journal.confirmInitial('printer')).toThrow()
    expect(released).not.toHaveBeenCalled()
    expect(openQueueCollectionJournal(path).blocked('printer')).toBe(true)
  })

  it('hands out copies that cannot clear the stored hold', () => {
    const { path } = journalPath()
    const journal = openQueueCollectionJournal(path)
    journal.complete('printer', '5000')
    const copy = journal.read('printer') as unknown as {
      attempts: { status: string }[]
    }
    copy.attempts[0]!.status = 'collected'
    expect(journal.awaiting('printer')).toEqual(['5000'])
  })
})

describe('collection journal that cannot hold state', () => {
  it('refuses to open an unreadable journal instead of starting empty', () => {
    const { path } = journalPath()
    // A self-referencing link: the entry exists but reading it fails (ELOOP).
    symlinkSync(path, path)
    expect(() => openQueueCollectionJournal(path)).toThrow('ELOOP')
  })

  it('refuses a printer key the document cannot store', () => {
    const { path } = journalPath()
    const released = vi.fn()
    const journal = openQueueCollectionJournal(path, released)
    for (const use of [
      () => journal.dispatched('__proto__', 1000),
      () => journal.complete('__proto__', '5000'),
      () => journal.confirmInitial('__proto__'),
      () => journal.blocked('__proto__'),
    ])
      expect(use).toThrow()
    expect(released).not.toHaveBeenCalled()
    // Other printers are unaffected.
    journal.complete('constructor', '5000')
    expect(openQueueCollectionJournal(path).blocked('constructor')).toBe(true)
  })
})
