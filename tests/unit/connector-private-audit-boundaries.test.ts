import { constants } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  appendPrivateAudit,
  PRIVATE_AUDIT_MAX_BYTES,
} from '../../packages/connector/src/control/private-audit.ts'
import { recordAuthorityStale } from '../../packages/connector/src/runtime/pause-authority-audit.ts'

/** In-memory sink: no file system access happens in this file. */
const sink = vi.hoisted(() => {
  type Entry = {
    directory: boolean
    regular: boolean
    mode: number
    uid: number
    nlink: number
    data: Buffer
  }
  const uid = process.getuid?.() ?? 0
  const entries = new Map<string, Entry>()
  const descriptors = new Map<number, string>()
  const events: string[] = []
  const opens: { path: string; flags: unknown; mode: unknown }[] = []
  const faults: {
    /** Largest byte count one write call accepts. */
    writeLimit: number
    /** Write calls that succeed before the sink reports a full disk. */
    writeCalls: number
    fsync: ((path: string) => boolean) | undefined
  } = { writeLimit: Infinity, writeCalls: Infinity, fsync: undefined }
  let nextFd = 100

  const entry = (over: Partial<Entry> = {}): Entry => ({
    directory: false,
    regular: true,
    mode: 0o600,
    uid,
    nlink: 1,
    data: Buffer.alloc(0),
    ...over,
  })
  const entryAt = (path: string) => {
    const found = entries.get(path)
    if (!found) throw new Error('ENOENT')
    return found
  }
  const stat = (path: string) => {
    const found = entryAt(path)
    return {
      mode: found.mode,
      uid: found.uid,
      nlink: found.nlink,
      size: found.data.length,
      isDirectory: () => found.directory,
      isFile: () => !found.directory && found.regular,
    }
  }
  const pathOf = (fd: number) => {
    const path = descriptors.get(fd)
    if (path === undefined) throw new Error('EBADF')
    return path
  }

  return {
    uid,
    entries,
    descriptors,
    events,
    opens,
    faults,
    entry,
    reset() {
      entries.clear()
      descriptors.clear()
      events.length = 0
      opens.length = 0
      faults.writeLimit = Infinity
      faults.writeCalls = Infinity
      faults.fsync = undefined
    },
    fs: {
      mkdirSync(path: string, options: { mode: number }) {
        if (!entries.has(path))
          entries.set(
            path,
            entry({ directory: true, regular: false, mode: options.mode }),
          )
      },
      lstatSync: stat,
      fstatSync: (fd: number) => stat(pathOf(fd)),
      openSync(path: string, flags: unknown, mode?: number) {
        opens.push({ path, flags, mode })
        if (!entries.has(path)) entries.set(path, entry({ mode: mode! }))
        const fd = nextFd++
        descriptors.set(fd, path)
        events.push(`open ${path}`)
        return fd
      },
      closeSync(fd: number) {
        events.push(`close ${pathOf(fd)}`)
        descriptors.delete(fd)
      },
      renameSync(from: string, to: string) {
        entries.set(to, entryAt(from))
        entries.delete(from)
        events.push(`rename ${from} ${to}`)
      },
      writeSync(
        fd: number,
        value: string | Buffer,
        offset?: number,
        length?: number,
      ) {
        const path = pathOf(fd)
        if (faults.writeCalls-- <= 0) throw new Error('ENOSPC')
        const bytes =
          typeof value === 'string'
            ? Buffer.from(value)
            : value.subarray(
                offset ?? 0,
                length === undefined ? undefined : (offset ?? 0) + length,
              )
        const accepted = bytes.subarray(0, faults.writeLimit)
        const file = entryAt(path)
        file.data = Buffer.concat([file.data, accepted])
        events.push(`write ${path}`)
        return accepted.length
      },
      fsyncSync(fd: number) {
        const path = pathOf(fd)
        if (faults.fsync?.(path)) throw new Error('EIO /secret/path')
        events.push(`fsync ${path}`)
      },
    },
  }
})

vi.mock('node:fs', async (importOriginal) => ({
  constants: (await importOriginal<typeof import('node:fs')>()).constants,
  ...sink.fs,
}))

const directory = join('/fake', 'audit')
const path = join(directory, 'audit.jsonl')
const append = (line: string) =>
  appendPrivateAudit(directory, 'audit.jsonl', line)
const content = (file = path) => sink.entries.get(file)?.data.toString('utf8')
const seed = (file: string, data: string | Buffer) =>
  sink.entries.set(file, sink.entry({ data: Buffer.from(data) }))

beforeEach(() => sink.reset())

describe('appendPrivateAudit', () => {
  it('appends the line byte for byte to a private file and makes it durable', () => {
    seed(path, 'first\n')
    append('{"role":"operação"}\n')

    expect(content()).toBe('first\n{"role":"operação"}\n')
    expect(sink.entries.get(directory)?.mode).toBe(0o700)
    expect(sink.opens).toEqual([
      {
        path,
        flags:
          constants.O_WRONLY |
          constants.O_APPEND |
          constants.O_CREAT |
          constants.O_NOFOLLOW,
        mode: 0o600,
      },
    ])
    expect(sink.events).toEqual([
      `open ${path}`,
      `write ${path}`,
      `fsync ${path}`,
      `close ${path}`,
    ])
  })

  it('writes the whole line when the sink accepts only part of each write', () => {
    sink.faults.writeLimit = 3
    const line = '{"event":"hold-cleared","role":"operação"}\n'

    append(line)

    expect(content()).toBe(line)
    expect(sink.events.at(-2)).toBe(`fsync ${path}`)
    expect(sink.descriptors.size).toBe(0)
  })

  it('throws instead of reporting success when a write makes no progress', () => {
    sink.faults.writeLimit = 0

    expect(() => append('line\n')).toThrow('Audit unavailable')
    expect(sink.events).not.toContain(`fsync ${path}`)
    expect(sink.descriptors.size).toBe(0)
  })

  it('throws when the disk fills after a partial write', () => {
    sink.faults.writeLimit = 3
    sink.faults.writeCalls = 1

    expect(() => append('line\n')).toThrow('ENOSPC')
    expect(sink.events).not.toContain(`fsync ${path}`)
    expect(sink.descriptors.size).toBe(0)
  })

  it('throws and closes the file when it cannot be synced', () => {
    sink.faults.fsync = () => true

    expect(() => append('line\n')).toThrow('EIO')
    expect(sink.descriptors.size).toBe(0)
  })

  it.each([
    ['is readable by others', { mode: 0o750 }],
    ['belongs to another user', { uid: sink.uid + 1 }],
    ['is not a real directory', { directory: false }],
  ])('writes nothing when the directory %s', (_, over) => {
    sink.entries.set(
      directory,
      sink.entry({ directory: true, mode: 0o700, ...over }),
    )

    expect(() => append('line\n')).toThrow('Audit directory is not private')
    expect(sink.opens).toEqual([])
    expect(sink.entries.has(path)).toBe(false)
  })

  it.each([
    ['is readable by others', { mode: 0o644 }],
    ['belongs to another user', { uid: sink.uid + 1 }],
    ['has a second link', { nlink: 2 }],
    ['is not a regular file', { regular: false }],
  ])('neither writes nor rotates when the file %s', (_, over) => {
    const data = Buffer.alloc(PRIVATE_AUDIT_MAX_BYTES, 'a')
    sink.entries.set(path, sink.entry({ data, ...over }))

    expect(() => append('line\n')).toThrow('Audit unavailable')
    expect(sink.entries.get(path)?.data).toEqual(data)
    expect(sink.entries.has(path + '.1')).toBe(false)
    expect(sink.descriptors.size).toBe(0)
  })

  it('fills the file up to the bound without rotating', () => {
    seed(path, Buffer.alloc(PRIVATE_AUDIT_MAX_BYTES - 3, 'a'))

    append('é\n')

    expect(sink.entries.get(path)?.data.length).toBe(PRIVATE_AUDIT_MAX_BYTES)
    expect(sink.entries.has(path + '.1')).toBe(false)
  })

  it('counts bytes, replaces the older file and persists the rename first', () => {
    const full = Buffer.alloc(PRIVATE_AUDIT_MAX_BYTES - 2, 'a')
    seed(path, full)
    seed(path + '.1', 'older\n')

    append('é\n')

    expect(sink.entries.get(path + '.1')?.data).toEqual(full)
    expect(content()).toBe('é\n')
    expect(sink.events).toEqual([
      `open ${path}`,
      `close ${path}`,
      `rename ${path} ${path}.1`,
      `open ${directory}`,
      `fsync ${directory}`,
      `close ${directory}`,
      `open ${path}`,
      `write ${path}`,
      `fsync ${path}`,
      `close ${path}`,
    ])
  })

  it('writes nothing when the rotation cannot be persisted', () => {
    seed(path, Buffer.alloc(PRIVATE_AUDIT_MAX_BYTES, 'a'))
    sink.faults.fsync = (synced) => synced === directory

    expect(() => append('line\n')).toThrow('EIO')
    expect(sink.entries.has(path)).toBe(false)
    expect(sink.entries.get(path + '.1')?.data.length).toBe(
      PRIVATE_AUDIT_MAX_BYTES,
    )
    expect(sink.descriptors.size).toBe(0)
  })
})

describe('offline authority audit record', () => {
  const data = join('/fake', 'data')
  const audit = join(data, 'pause-journal', 'authority-audit.jsonl')

  it.each([
    [1_700_000_000_000, 1_700_000_000_000],
    [Number.NaN, null],
    [Number.POSITIVE_INFINITY, null],
    [Number.NEGATIVE_INFINITY, null],
  ])(
    'records only time %s, event and reason as one JSON line',
    (now, stored) => {
      const diagnostic = vi.fn()

      recordAuthorityStale(data, 'revoked', diagnostic, now)

      expect(content(audit)).toBe(
        `{"at":${stored},"event":"stale","reason":"revoked"}\n`,
      )
      expect(diagnostic).not.toHaveBeenCalled()
    },
  )

  it('reports a failed record without error text, path or data', () => {
    sink.faults.fsync = () => true
    const diagnostic = vi.fn()

    recordAuthorityStale(data, 'expired', diagnostic, 1)

    expect(diagnostic.mock.calls).toEqual([[{ kind: 'pause-audit-failed' }]])
  })

  it('reports a line the sink could not take in full', () => {
    sink.faults.writeLimit = 0
    const diagnostic = vi.fn()

    recordAuthorityStale(data, 'expired', diagnostic, 1)

    expect(diagnostic.mock.calls).toEqual([[{ kind: 'pause-audit-failed' }]])
  })
})
