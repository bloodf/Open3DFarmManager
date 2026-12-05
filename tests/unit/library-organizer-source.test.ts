import { createHash } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

type FsPromises = typeof import('node:fs/promises')

// Passthrough fs mock: real files, with every opened handle recorded and an
// optional per-test wrapper (partial writes, failures, read-size probes).
const hooks = vi.hoisted(() => ({
  handles: [] as FileHandle[],
  failUnlink: false,
  wrap: null as null | ((handle: FileHandle, flags: string) => void),
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<FsPromises>()
  return {
    ...actual,
    unlink: (async (...args: Parameters<FsPromises['unlink']>) => {
      if (hooks.failUnlink)
        throw Object.assign(new Error('busy snapshot'), { code: 'EBUSY' })
      return actual.unlink(...args)
    }) as FsPromises['unlink'],
    open: (async (...args: Parameters<FsPromises['open']>) => {
      const handle = await actual.open(...args)
      hooks.handles.push(handle)
      hooks.wrap?.(handle, String(args[1] ?? 'r'))
      return handle
    }) as FsPromises['open'],
  }
})

const fs = await vi.importActual<FsPromises>('node:fs/promises')
const { createBlobStore } =
  await import('../../apps/farm/server/utils/library/blob-store.ts')
const {
  ORGANIZER_SOURCE_CHUNK_BYTES,
  ORGANIZER_SOURCE_MAX_BYTES,
  disposeVerifiedSource,
  retryOrganizerSourceCleanup,
  ORGANIZER_SOURCE_MAX_OWNED_SNAPSHOTS,
  openVerifiedLibrarySource,
  readVerifiedRange,
  rehashVerifiedSource,
  verifiedSourceFacts,
} = await import('../../apps/farm/server/utils/library/organizer-source.ts')
type VerifiedSource =
  import('../../apps/farm/server/utils/library/organizer-source.ts').VerifiedSource
type LiveServerVersion =
  import('../../apps/farm/server/utils/library/organizer-source.ts').LiveServerVersion

// SHA-256("abc"), FIPS 180-2 example; SHA-256("abd") for a same-size impostor.
const ABC_SHA =
  'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
const ABD_SHA =
  'a52d159f262b2c6ddb724a61840befc36eb30c88877a4030b65cbe86298449c9'
const sha = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')

let originalTmp: string | undefined
let root = ''
let snapshotRoot = ''

beforeEach(async () => {
  hooks.handles.length = 0
  hooks.wrap = null
  hooks.failUnlink = false
  root = await fs.mkdtemp(join(tmpdir(), 'organizer-source-test-'))
  snapshotRoot = join(root, 'snapshots')
  await fs.mkdir(snapshotRoot)
  originalTmp = process.env.TMPDIR
  // os.tmpdir() reads TMPDIR on each call, so snapshots land in this test dir.
  process.env.TMPDIR = snapshotRoot
})

afterEach(async () => {
  process.env.TMPDIR = originalTmp
  if (originalTmp === undefined) delete process.env.TMPDIR
  vi.restoreAllMocks()
  hooks.failUnlink = false
  expect(await retryOrganizerSourceCleanup()).toEqual({ pending: 0 })
  // Remove only the known task-owned layout; never a broad recursive delete.
  for (const name of await fs.readdir(snapshotRoot).catch(() => [])) {
    await fs.unlink(join(snapshotRoot, name, 'snapshot')).catch(() => {})
    await fs.rmdir(join(snapshotRoot, name)).catch(() => {})
  }
  await fs.rmdir(snapshotRoot).catch(() => {})
  const library = join(root, 'library')
  for (const name of await fs.readdir(join(library, '.tmp')).catch(() => []))
    await fs.unlink(join(library, '.tmp', name)).catch(() => {})
  await fs.rmdir(join(library, '.tmp')).catch(() => {})
  for (const name of await fs.readdir(library).catch(() => []))
    await fs.unlink(join(library, name)).catch(() => {})
  await fs.rmdir(library).catch(() => {})
  await fs.rmdir(root)
})

const version = (
  sha256: string,
  sizeBytes: number,
  extra: Partial<LiveServerVersion> = {},
): LiveServerVersion => ({
  id: 'version-1',
  sha256,
  sizeBytes,
  storageLocation: 'server',
  kind: '3mf',
  deletedAt: null,
  purgedAt: null,
  ...extra,
})

/** Synthetic store: streams the given chunks as the stored original. */
const streamStore = (
  chunks: Uint8Array[],
  declaredSize = chunks.reduce((n, c) => n + c.byteLength, 0),
) => {
  const calls: string[] = []
  let stream: Readable | null = null
  return {
    calls,
    stream: () => stream,
    read: vi.fn(async (hash: string) => {
      calls.push(hash)
      stream = Readable.from(chunks, { objectMode: true })
      return { size: declaredSize, range: null, stream: stream as never }
    }),
  }
}

const patterned = (size: number, seed = 7) => {
  const bytes = new Uint8Array(size)
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + seed) & 0xff
  return bytes
}

const split = (bytes: Uint8Array, size = ORGANIZER_SOURCE_CHUNK_BYTES) => {
  const chunks: Uint8Array[] = []
  for (let i = 0; i < bytes.byteLength; i += size)
    chunks.push(Buffer.from(bytes.subarray(i, i + size)))
  return chunks
}

const ownedEntries = () => fs.readdir(snapshotRoot)
const allHandlesClosed = () => hooks.handles.every((h) => h.fd === -1)

const open = async (
  blobs: Parameters<typeof openVerifiedLibrarySource>[0],
  v: LiveServerVersion,
  request = v.sha256,
  options?: Parameters<typeof openVerifiedLibrarySource>[3],
) => openVerifiedLibrarySource(blobs, v, request, options)

const mustOpen = async (...args: Parameters<typeof open>) => {
  const result = await open(...args)
  if (!result.ok) throw new Error(`refused: ${result.code}`)
  return result.source
}

describe('openVerifiedLibrarySource', () => {
  test('exact bytes with the literal known digest issue authority', async () => {
    const blobs = streamStore([Buffer.from('abc')])
    const source = await mustOpen(blobs, version(ABC_SHA, 3))

    expect(blobs.calls).toEqual([ABC_SHA])
    expect(verifiedSourceFacts(source)).toEqual({
      versionId: 'version-1',
      sha256: ABC_SHA,
      size: 3,
    })
    expect(Buffer.from(await readVerifiedRange(source, 0, 3))).toEqual(
      Buffer.from('abc'),
    )
    expect(await rehashVerifiedSource(source)).toEqual({ ok: true })
    // The pathname is dropped once the read-only handle is held.
    expect(await ownedEntries()).toEqual([])

    await disposeVerifiedSource(source)
    expect(allHandlesClosed()).toBe(true)
  })

  test('multi-chunk original copies through bounded writes and reads', async () => {
    const bytes = patterned(5 * ORGANIZER_SOURCE_CHUNK_BYTES + 123)
    const writes: number[] = []
    const reads: number[] = []
    hooks.wrap = (handle, flags) => {
      const write = handle.write.bind(handle) as (...a: unknown[]) => unknown
      const read = handle.read.bind(handle) as (...a: unknown[]) => unknown
      if (flags.includes('w'))
        handle.write = ((...a: unknown[]) => {
          writes.push(a[2] as number)
          return write(...a)
        }) as never
      handle.read = ((...a: unknown[]) => {
        reads.push(a[2] as number)
        return read(...a)
      }) as never
    }
    const concat = vi.spyOn(Buffer, 'concat')
    const source = await mustOpen(
      streamStore(split(bytes)),
      version(sha(bytes), bytes.byteLength),
    )
    expect(await rehashVerifiedSource(source)).toEqual({ ok: true })
    const mid = await readVerifiedRange(source, 70_000, 200_000)
    expect(Buffer.from(mid)).toEqual(
      Buffer.from(bytes.subarray(70_000, 270_000)),
    )

    expect(writes.length).toBeGreaterThan(5)
    expect(Math.max(...writes)).toBeLessThanOrEqual(
      ORGANIZER_SOURCE_CHUNK_BYTES,
    )
    expect(Math.max(...reads)).toBeLessThanOrEqual(ORGANIZER_SOURCE_CHUNK_BYTES)
    expect(concat).not.toHaveBeenCalled()
    await disposeVerifiedSource(source)
  })

  test('partial writes still preserve every original byte', async () => {
    const bytes = patterned(3 * ORGANIZER_SOURCE_CHUNK_BYTES + 17, 3)
    let partial = 0
    hooks.wrap = (handle, flags) => {
      if (!flags.includes('w')) return
      const write = handle.write.bind(handle) as (...a: unknown[]) => unknown
      handle.write = ((
        buffer: Uint8Array,
        offset: number,
        length: number,
        position: number,
      ) => {
        if (length > 1000) partial++
        return write(buffer, offset, Math.min(length, 1000), position)
      }) as never
    }
    const source = await mustOpen(
      streamStore(split(bytes)),
      version(sha(bytes), bytes.byteLength),
    )
    expect(partial).toBeGreaterThan(0)
    expect(await rehashVerifiedSource(source)).toEqual({ ok: true })
    const all = new Uint8Array(bytes.byteLength)
    for (let at = 0; at < bytes.byteLength; at += 100_000) {
      const n = Math.min(100_000, bytes.byteLength - at)
      all.set(await readVerifiedRange(source, at, n), at)
    }
    expect(Buffer.from(all).equals(Buffer.from(bytes))).toBe(true)
    await disposeVerifiedSource(source)
  })

  test.each([
    ['same-size different bytes', 'abd', 3, 3],
    ['truncated stream', 'ab', 3, 3],
    ['extra byte', 'abcd', 3, 3],
    ['declared size disagrees', 'abc', 3, 4],
  ])('%s never issues authority', async (_name, text, declared, size) => {
    const result = await open(
      streamStore([Buffer.from(text)], declared),
      version(ABC_SHA, size),
    )
    expect(result).toMatchObject({ ok: false, code: 'source-changed' })
    expect(await ownedEntries()).toEqual([])
    expect(allHandlesClosed()).toBe(true)
  })

  test('a stream longer than declared stops before writing the excess', async () => {
    const bytes = patterned(ORGANIZER_SOURCE_CHUNK_BYTES * 2)
    const written: number[] = []
    hooks.wrap = (handle, flags) => {
      if (!flags.includes('w')) return
      const write = handle.write.bind(handle) as (...a: unknown[]) => unknown
      handle.write = ((b: Uint8Array, o: number, l: number, p: number) => {
        written.push(p + l)
        return write(b, o, l, p)
      }) as never
    }
    const result = await open(
      streamStore(split(bytes), ORGANIZER_SOURCE_CHUNK_BYTES),
      version(sha(bytes), ORGANIZER_SOURCE_CHUNK_BYTES),
    )
    expect(result).toMatchObject({ ok: false, code: 'source-changed' })
    expect(Math.max(...written)).toBe(ORGANIZER_SOURCE_CHUNK_BYTES)
    expect(await ownedEntries()).toEqual([])
  })

  test('wrong expected digest refuses without opening storage', async () => {
    const blobs = streamStore([Buffer.from('abd')])
    for (const request of [ABD_SHA, ABC_SHA.toUpperCase(), 'abc', '']) {
      const result = await open(blobs, version(ABC_SHA, 3), request)
      expect(result).toMatchObject({ ok: false, code: 'source-changed' })
    }
    // Matching a wrong version digest still needs bytes that hash to it.
    const forged = await open(blobs, version(ABD_SHA, 3), ABD_SHA)
    expect(forged.ok).toBe(true)
    if (forged.ok) await disposeVerifiedSource(forged.source)
    const impostor = await open(
      streamStore([Buffer.from('abc')]),
      version(ABD_SHA, 3),
    )
    expect(impostor).toMatchObject({ ok: false, code: 'source-changed' })
    expect(blobs.calls).toEqual([ABD_SHA])
  })

  test('oversized originals and invalid sizes refuse before storage', async () => {
    const blobs = streamStore([Buffer.from('abc')])
    const cases: [LiveServerVersion, number | undefined][] = [
      [version(ABC_SHA, ORGANIZER_SOURCE_MAX_BYTES + 1), undefined],
      [version(ABC_SHA, 3), 2],
      [version(ABC_SHA, 0), undefined],
      [version(ABC_SHA, 2.5), undefined],
      [version(ABC_SHA, Number.NaN), undefined],
      [version(ABC_SHA, 3, { kind: 'gcode' }), undefined],
      [version(ABC_SHA, 3, { storageLocation: 'connector' }), undefined],
    ]
    for (const [v, maxBytes] of cases) {
      const result = await open(
        blobs,
        v,
        v.sha256,
        maxBytes === undefined ? {} : { maxBytes },
      )
      expect(result).toMatchObject({
        ok: false,
        code: 'unsupported-for-apply',
      })
    }
    for (const extra of [{ deletedAt: 1 }, { purgedAt: 1 }]) {
      const result = await open(blobs, version(ABC_SHA, 3, extra))
      expect(result).toMatchObject({ ok: false, code: 'source-changed' })
    }
    expect(blobs.calls).toEqual([])
  })

  test('options may only lower the production ceiling', async () => {
    const blobs = streamStore([Buffer.from('abc')])
    for (const maxBytes of [ORGANIZER_SOURCE_MAX_BYTES + 1, 0, -1, 1.5])
      await expect(
        open(blobs, version(ABC_SHA, 3), ABC_SHA, { maxBytes }),
      ).rejects.toThrow(RangeError)
    expect(blobs.calls).toEqual([])
  })

  test('an oversized supplied chunk is refused rather than retained', async () => {
    const bytes = patterned(ORGANIZER_SOURCE_CHUNK_BYTES + 1)
    const result = await open(
      streamStore([Buffer.from(bytes)]),
      version(sha(bytes), bytes.byteLength),
    )
    expect(result).toMatchObject({ ok: false, code: 'storage-unavailable' })
    expect(await ownedEntries()).toEqual([])
  })
})

describe('snapshot ownership', () => {
  test('mutating caller chunk buffers cannot change snapshot reads', async () => {
    const chunk = Buffer.from('abc')
    const source = await mustOpen(streamStore([chunk]), version(ABC_SHA, 3))
    chunk.fill(0x7a)
    const first = await readVerifiedRange(source, 0, 3)
    first.fill(0)
    expect(Buffer.from(await readVerifiedRange(source, 0, 3)).toString()).toBe(
      'abc',
    )
    expect(await rehashVerifiedSource(source)).toEqual({ ok: true })
    await disposeVerifiedSource(source)
  })

  test('replacing the original storage path after verification changes nothing', async () => {
    const library = join(root, 'library')
    const store = await createBlobStore(library)
    const bytes = patterned(2 * ORGANIZER_SOURCE_CHUNK_BYTES + 9, 11)
    const put = await store.put(Readable.from([Buffer.from(bytes)]))
    const source = await mustOpen(store, version(put.sha256, put.size))

    const path = join(library, put.sha256)
    await fs.unlink(path)
    await fs.writeFile(path, patterned(bytes.byteLength, 99))
    const read = vi.spyOn(store, 'read')

    expect(await rehashVerifiedSource(source)).toEqual({ ok: true })
    expect(
      Buffer.from(await readVerifiedRange(source, 0, bytes.byteLength)).equals(
        Buffer.from(bytes),
      ),
    ).toBe(true)
    expect(read).not.toHaveBeenCalled()
    await disposeVerifiedSource(source)
    expect(await ownedEntries()).toEqual([])
  })

  test('fabricated, copied and closed tokens refuse', async () => {
    const source = await mustOpen(
      streamStore([Buffer.from('abc')]),
      version(ABC_SHA, 3),
    )
    const fakes = [
      {} as VerifiedSource,
      { ...source } as VerifiedSource,
      Object.create(source) as VerifiedSource,
      JSON.parse(JSON.stringify(source)) as VerifiedSource,
      null as unknown as VerifiedSource,
    ]
    for (const fake of fakes) {
      await expect(readVerifiedRange(fake, 0, 1)).rejects.toMatchObject({
        code: 'unsupported-for-apply',
      })
      expect(await rehashVerifiedSource(fake)).toMatchObject({ ok: false })
      expect(() => verifiedSourceFacts(fake)).toThrow()
      await disposeVerifiedSource(fake)
    }
    // Disposing fakes touched nothing that the real token owns.
    expect(Buffer.from(await readVerifiedRange(source, 0, 3)).toString()).toBe(
      'abc',
    )
    await disposeVerifiedSource(source)
    await expect(readVerifiedRange(source, 0, 1)).rejects.toMatchObject({
      code: 'cancelled',
    })
    expect(await rehashVerifiedSource(source)).toMatchObject({
      ok: false,
      code: 'cancelled',
    })
    expect(() => verifiedSourceFacts(source)).toThrow()
  })

  test('reads outside the verified range are rejected', async () => {
    const source = await mustOpen(
      streamStore([Buffer.from('abc')]),
      version(ABC_SHA, 3),
    )
    for (const [offset, length] of <[number, number][]>[
      [2, 2],
      [-1, 1],
      [0, 1.5],
      [3, 1],
    ])
      await expect(readVerifiedRange(source, offset, length)).rejects.toThrow(
        RangeError,
      )
    expect((await readVerifiedRange(source, 3, 0)).byteLength).toBe(0)
    await disposeVerifiedSource(source)
  })
})

describe('cancellation, failure and disposal', () => {
  test('abort before start refuses without storage I/O', async () => {
    const blobs = streamStore([Buffer.from('abc')])
    const controller = new AbortController()
    controller.abort()
    const result = await open(blobs, version(ABC_SHA, 3), ABC_SHA, {
      signal: controller.signal,
    })
    expect(result).toMatchObject({ ok: false, code: 'cancelled' })
    expect(blobs.calls).toEqual([])
    expect(hooks.handles).toEqual([])
  })

  test('abort mid-stream destroys the input and removes the partial snapshot', async () => {
    const controller = new AbortController()
    let input: Readable | null = null
    const blobs = {
      read: async () => {
        input = new Readable({ read() {} })
        // One chunk arrives, then the stream stalls until the abort ends it.
        input.push(Buffer.alloc(ORGANIZER_SOURCE_CHUNK_BYTES, 1))
        setTimeout(() => controller.abort(), 20)
        return {
          size: 4 * ORGANIZER_SOURCE_CHUNK_BYTES,
          range: null,
          stream: input as never,
        }
      },
    }
    const result = await open(
      blobs,
      version(ABC_SHA, 4 * ORGANIZER_SOURCE_CHUNK_BYTES),
      ABC_SHA,
      {
        signal: controller.signal,
      },
    )
    expect(result).toMatchObject({ ok: false, code: 'cancelled' })
    expect((input as Readable | null)?.destroyed).toBe(true)
    expect(await ownedEntries()).toEqual([])
    expect(allHandlesClosed()).toBe(true)
  })

  test('storage read failure mid-stream cleans up and refuses', async () => {
    let input: Readable | null = null
    const blobs = {
      read: async () => {
        let sent = false
        input = new Readable({
          read() {
            if (sent) this.destroy(new Error('disk failure'))
            else {
              sent = true
              this.push(Buffer.alloc(1024, 2))
            }
          },
        })
        return { size: 4096, range: null, stream: input as never }
      },
    }
    const result = await open(blobs, version(ABC_SHA, 4096))
    expect(result).toMatchObject({ ok: false, code: 'storage-unavailable' })
    expect(result.ok ? '' : result.reason).toMatch(/armazenamento/)
    expect(await ownedEntries()).toEqual([])
    expect(allHandlesClosed()).toBe(true)
  })

  test('snapshot write failure cleans up and refuses', async () => {
    hooks.wrap = (handle, flags) => {
      if (flags.includes('w'))
        handle.write = (async () => {
          throw new Error('ENOSPC')
        }) as never
    }
    const result = await open(
      streamStore([Buffer.from('abc')]),
      version(ABC_SHA, 3),
    )
    expect(result).toMatchObject({ ok: false, code: 'storage-unavailable' })
    expect(await ownedEntries()).toEqual([])
    expect(allHandlesClosed()).toBe(true)
  })

  test('aborted later reads refuse before exposing bytes', async () => {
    const source = await mustOpen(
      streamStore([Buffer.from('abc')]),
      version(ABC_SHA, 3),
    )
    const controller = new AbortController()
    controller.abort()
    await expect(
      readVerifiedRange(source, 0, 3, controller.signal),
    ).rejects.toMatchObject({ code: 'cancelled' })
    expect(await rehashVerifiedSource(source, controller.signal)).toMatchObject(
      { ok: false, code: 'cancelled' },
    )
    // A cancelled call does not invalidate the token for other operations.
    expect(await rehashVerifiedSource(source)).toEqual({ ok: true })
    await disposeVerifiedSource(source)
  })

  test('double disposal is idempotent and closes queued reads first', async () => {
    const bytes = patterned(3 * ORGANIZER_SOURCE_CHUNK_BYTES)
    const source = await mustOpen(
      streamStore(split(bytes)),
      version(sha(bytes), bytes.byteLength),
    )
    const pending = readVerifiedRange(source, 0, bytes.byteLength)
    const first = disposeVerifiedSource(source)
    const second = disposeVerifiedSource(source)
    expect(second).toBe(first)
    // Authority is closed immediately, before the disposal settles.
    await expect(readVerifiedRange(source, 0, 1)).rejects.toMatchObject({
      code: 'cancelled',
    })
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
    await Promise.all([first, second])
    await disposeVerifiedSource(source)
    expect(allHandlesClosed()).toBe(true)
    expect(await ownedEntries()).toEqual([])
  })
})

describe('retained snapshot cleanup', () => {
  test('disposal stays closed while failed unlink is retained and retried', async () => {
    hooks.failUnlink = true
    const blobs = streamStore([Buffer.from('abc')])
    const source = await mustOpen(blobs, version(ABC_SHA, 3))
    const [directory] = await ownedEntries()
    if (!directory) throw new Error('missing snapshot directory')
    const snapshot = join(snapshotRoot, directory, 'snapshot')
    await expect(disposeVerifiedSource(source)).rejects.toMatchObject({
      code: 'storage-unavailable',
    })
    expect(allHandlesClosed()).toBe(true)
    expect(await fs.readFile(snapshot, 'utf8')).toBe('abc')
    expect(await retryOrganizerSourceCleanup()).toEqual({ pending: 1 })
    await expect(disposeVerifiedSource(source)).rejects.toMatchObject({
      code: 'storage-unavailable',
    })
    await expect(readVerifiedRange(source, 0, 3)).rejects.toMatchObject({
      code: 'cancelled',
    })
    expect(() => verifiedSourceFacts(source)).toThrow(
      'A operação foi cancelada.',
    )
    expect(await rehashVerifiedSource(source)).toMatchObject({
      ok: false,
      code: 'cancelled',
    })
    expect(blobs.calls).toEqual([ABC_SHA])
    hooks.failUnlink = false
    await disposeVerifiedSource(source)
    expect(await ownedEntries()).toEqual([])
    expect(await retryOrganizerSourceCleanup()).toEqual({ pending: 0 })
    await disposeVerifiedSource(source)
    expect(allHandlesClosed()).toBe(true)
  })

  test('constructor refusal retains bounded cleanup until unlink recovers', async () => {
    hooks.failUnlink = true
    const blobs = streamStore([Buffer.from('abd')])
    for (let i = 0; i < ORGANIZER_SOURCE_MAX_OWNED_SNAPSHOTS; i++) {
      expect(await open(blobs, version(ABC_SHA, 3))).toMatchObject({
        ok: false,
        code: 'source-changed',
      })
    }
    expect(allHandlesClosed()).toBe(true)
    const directories = await ownedEntries()
    expect(directories).toHaveLength(ORGANIZER_SOURCE_MAX_OWNED_SNAPSHOTS)
    for (const directory of directories)
      expect(
        await fs.readFile(join(snapshotRoot, directory, 'snapshot'), 'utf8'),
      ).toBe('abd')
    expect(await retryOrganizerSourceCleanup()).toEqual({
      pending: ORGANIZER_SOURCE_MAX_OWNED_SNAPSHOTS,
    })
    const blocked = streamStore([Buffer.from('abc')])
    expect(await open(blocked, version(ABC_SHA, 3))).toMatchObject({
      ok: false,
      code: 'storage-unavailable',
    })
    expect(blocked.calls).toEqual([])
    expect(await ownedEntries()).toHaveLength(
      ORGANIZER_SOURCE_MAX_OWNED_SNAPSHOTS,
    )
    hooks.failUnlink = false
    expect(await retryOrganizerSourceCleanup()).toEqual({ pending: 0 })
    expect(await ownedEntries()).toEqual([])
    expect(allHandlesClosed()).toBe(true)
    const source = await mustOpen(blocked, version(ABC_SHA, 3))
    await disposeVerifiedSource(source)
    expect(allHandlesClosed()).toBe(true)
  })

  test('unknown directory contents stay retained and observable', async () => {
    hooks.failUnlink = true
    expect(
      await open(streamStore([Buffer.from('abd')]), version(ABC_SHA, 3)),
    ).toMatchObject({ ok: false })
    const [directory] = await ownedEntries()
    if (!directory) throw new Error('missing snapshot directory')
    const unknown = join(snapshotRoot, directory, 'unknown')
    await fs.writeFile(unknown, 'keep')
    hooks.failUnlink = false
    expect(await retryOrganizerSourceCleanup()).toEqual({ pending: 1 })
    expect(await fs.readFile(unknown, 'utf8')).toBe('keep')
    await fs.unlink(unknown)
    expect(await retryOrganizerSourceCleanup()).toEqual({ pending: 0 })
    expect(await ownedEntries()).toEqual([])
  })
})

test('replacement snapshot identity is retained until the owned file returns', async () => {
  hooks.failUnlink = true
  const source = await mustOpen(
    streamStore([Buffer.from('abc')]),
    version(ABC_SHA, 3),
  )
  await expect(disposeVerifiedSource(source)).rejects.toMatchObject({
    code: 'storage-unavailable',
  })
  const [directory] = await ownedEntries()
  if (!directory) throw new Error('missing snapshot directory')
  const snapshot = join(snapshotRoot, directory, 'snapshot')
  const saved = join(snapshotRoot, directory, 'saved')
  await fs.rename(snapshot, saved)
  await fs.writeFile(snapshot, 'unknown')
  hooks.failUnlink = false
  expect(await retryOrganizerSourceCleanup()).toEqual({ pending: 1 })
  expect(await fs.readFile(snapshot, 'utf8')).toBe('unknown')
  expect(await fs.readFile(saved, 'utf8')).toBe('abc')
  await fs.unlink(snapshot)
  await fs.rename(saved, snapshot)
  const first = retryOrganizerSourceCleanup()
  expect(retryOrganizerSourceCleanup()).toBe(first)
  expect(await first).toEqual({ pending: 0 })
  await disposeVerifiedSource(source)
  await expect(readVerifiedRange(source, 0, 3)).rejects.toMatchObject({
    code: 'cancelled',
  })
  expect(await ownedEntries()).toEqual([])
  expect(allHandlesClosed()).toBe(true)
})
