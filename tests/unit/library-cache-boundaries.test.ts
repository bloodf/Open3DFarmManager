import { createHash, randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, test } from 'vitest'
import {
  createLibraryCache,
  type LibraryCacheError,
  type LibraryDownloader,
} from '../../packages/connector/src/runtime/library-cache.ts'
import { MAX_FILE_SIZE } from '../../packages/farm-protocol/src/file-transfer.ts'

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const signal = new AbortController().signal

const owned: string[] = []
afterEach(async () => {
  for (const path of owned.splice(0))
    await rm(path, { recursive: true, force: true })
})
async function directory() {
  const path = await mkdtemp(join(tmpdir(), 'library-cache-boundaries-'))
  owned.push(path)
  return path
}

const stored = async (dir: string) =>
  (await readdir(dir)).filter((name) => name !== '.tmp').sort()
const partials = (dir: string) => readdir(join(dir, '.tmp'))
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: LibraryCacheError) => error.code,
  )
const serve =
  (body: Buffer): LibraryDownloader =>
  async () => ({
    stream: (async function* () {
      yield body
    })(),
  })
const offline: LibraryDownloader = async () => {
  throw new Error('offline')
}

describe('library cache: invalid input', () => {
  test('a malformed hash never reaches the downloader or the disk', async () => {
    const dir = await directory()
    const cache = await createLibraryCache({ directory: dir, maxBytes: 100 })
    const hash = sha(Buffer.from('x'))
    const calls: string[] = []
    const download: LibraryDownloader = async (value) => {
      calls.push(value)
      throw new Error('unexpected')
    }
    for (const bad of [
      '',
      hash.toUpperCase(),
      hash.slice(1),
      `${hash}0`,
      `${hash}\n`,
      `../${hash}`,
      `${'g'.repeat(64)}`,
      '.tmp',
    ])
      expect(await code(cache.acquire(bad, download, signal))).toBe(
        'download-failed',
      )
    expect(calls).toEqual([])
    expect(await stored(dir)).toEqual([])
  })

  test('refuses a cache limit that is not a positive safe integer', async () => {
    const dir = await directory()
    for (const maxBytes of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ])
      await expect(
        createLibraryCache({ directory: dir, maxBytes }),
      ).rejects.toThrow('Invalid library cache size')
  })
})

describe('library cache: byte limits', () => {
  test('accepts a file of exactly the limit and refuses one byte more', async () => {
    const dir = await directory()
    const cache = await createLibraryCache({ directory: dir, maxBytes: 8 })
    const exact = Buffer.from('12345678')
    const over = Buffer.from('123456789')
    const held = await cache.acquire(sha(exact), serve(exact), signal)
    expect(held.size).toBe(8)
    held.release()
    expect(await code(cache.acquire(sha(over), serve(over), signal))).toBe(
      'cache-full',
    )
    // The refused download evicted nothing and left no partial file.
    expect(await stored(dir)).toEqual([sha(exact)])
    expect(await partials(dir)).toEqual([])
  })

  test('closes the download it refuses for its announced size', async () => {
    for (const [maxBytes, size] of [
      [8, 9],
      [Number.MAX_SAFE_INTEGER, MAX_FILE_SIZE + 1],
    ] as const) {
      const dir = await directory()
      const cache = await createLibraryCache({ directory: dir, maxBytes })
      let reads = 0
      const stream = new Readable({
        read() {
          reads += 1
        },
      })
      expect(
        await code(
          cache.acquire(
            sha(Buffer.from('big')),
            async () => ({ size, stream }),
            signal,
          ),
        ),
      ).toBe('cache-full')
      // An unread HTTP response would otherwise hold its socket open.
      expect(stream.destroyed).toBe(true)
      expect(reads).toBe(0)
      expect(await stored(dir)).toEqual([])
      expect(await partials(dir)).toEqual([])
    }
  })
})

describe('library cache: failed downloads', () => {
  const body = Buffer.from('G28\nG1 X10\n')

  test('a stream that breaks part way leaves nothing behind', async () => {
    const dir = await directory()
    const cache = await createLibraryCache({ directory: dir, maxBytes: 100 })
    const broken: LibraryDownloader = async () => ({
      stream: (async function* () {
        yield body.subarray(0, 3)
        throw new Error('reset')
      })(),
    })
    expect(await code(cache.acquire(sha(body), broken, signal))).toBe(
      'download-failed',
    )
    expect(await stored(dir)).toEqual([])
    expect(await partials(dir)).toEqual([])
    // The failure does not block the next request.
    const next = await cache.acquire(sha(body), serve(body), signal)
    expect(next.reused).toBe(false)
    next.release()
  })

  test('an aborted download leaves nothing behind', async () => {
    const dir = await directory()
    const cache = await createLibraryCache({ directory: dir, maxBytes: 100 })
    const controller = new AbortController()
    const stream = new Readable({ read() {} })
    stream.push(body.subarray(0, 3))
    const pending = code(
      cache.acquire(
        sha(body),
        async () => {
          setImmediate(() => controller.abort())
          return { stream }
        },
        controller.signal,
      ),
    )
    expect(await pending).toBe('download-failed')
    expect(stream.destroyed).toBe(true)
    expect(await stored(dir)).toEqual([])
    expect(await partials(dir)).toEqual([])
  })

  test('removes partial downloads a stopped process left, and only those', async () => {
    const dir = await directory()
    const hash = sha(body)
    await mkdir(join(dir, '.tmp'))
    await writeFile(join(dir, hash), body)
    await writeFile(join(dir, '.tmp', randomUUID()), 'partial')
    await writeFile(join(dir, '.tmp', randomUUID()), 'partial')
    // Not names this cache writes: they are not its to delete.
    await writeFile(join(dir, '.tmp', 'notes.txt'), 'keep')
    await mkdir(join(dir, '.tmp', 'folder'))
    await writeFile(join(dir, 'other.txt'), 'keep')

    const cache = await createLibraryCache({ directory: dir, maxBytes: 100 })

    expect((await partials(dir)).sort()).toEqual(['folder', 'notes.txt'])
    expect(await stored(dir)).toEqual([hash, 'other.txt'].sort())
    const held = await cache.acquire(hash, offline, signal)
    expect(held.reused).toBe(true)
    held.release()
  })
})

describe('library cache: reuse and eviction', () => {
  const body = Buffer.from('a'.repeat(60))
  const other = Buffer.from('b'.repeat(60))

  test('an altered copy is never handed out, even when no fresh one can be had', async () => {
    const dir = await directory()
    const cache = await createLibraryCache({ directory: dir, maxBytes: 100 })
    const hash = sha(body)
    ;(await cache.acquire(hash, serve(body), signal)).release()
    // Same length as the original: only the digest can tell them apart.
    await writeFile(join(dir, hash), other)

    expect(await code(cache.acquire(hash, offline, signal))).toBe(
      'download-failed',
    )
    expect(await stored(dir)).toEqual([])
    expect(await code(cache.acquire(hash, serve(other), signal))).toBe(
      'checksum-mismatch',
    )
    expect(await stored(dir)).toEqual([])
    expect(await partials(dir)).toEqual([])

    const fresh = await cache.acquire(hash, serve(body), signal)
    expect(fresh.reused).toBe(false)
    expect(await readFile(fresh.path)).toEqual(body)
    fresh.release()
  })

  test('a file stays until every holder releases it, and one release counts once', async () => {
    const dir = await directory()
    const cache = await createLibraryCache({ directory: dir, maxBytes: 100 })
    const first = await cache.acquire(sha(body), serve(body), signal)
    const second = await cache.acquire(sha(body), offline, signal)
    const wantOther = () =>
      code(cache.acquire(sha(other), serve(other), signal))

    first.release()
    first.release()
    expect(await wantOther()).toBe('cache-full')
    expect(await readFile(second.path)).toEqual(body)
    expect(await partials(dir)).toEqual([])

    second.release()
    expect(await wantOther()).toBe('ok')
    expect(await stored(dir)).toEqual([sha(other)])
  })
})
