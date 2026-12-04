import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  createLibraryStore,
  type LibraryStoreOptions,
  type VersionMeta,
} from '../../packages/connector/src/runtime/library-store.ts'

/** Real filesystem with injectable faults, only for the cases that need one. */
const fault = vi.hoisted(() => ({
  indexRename: false,
  shortWrite: false,
  indexWrites: [] as unknown[],
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    async rename(from: string, to: string) {
      if (fault.indexRename && to.endsWith('index.json'))
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
      return real.rename(from, to)
    },
    async writeFile(...args: Parameters<typeof real.writeFile>) {
      if (String(args[1]).startsWith('{"version":1'))
        fault.indexWrites.push(args[2])
      return real.writeFile(...args)
    },
    async open(...args: Parameters<typeof real.open>) {
      const handle = await real.open(...args)
      if (fault.shortWrite && args[1] === 'wx') {
        const write = handle.write.bind(handle)
        // A legal short write: only the first byte of the buffer is taken.
        handle.write = ((chunk: Uint8Array) =>
          write(chunk.subarray(0, 1))) as typeof handle.write
      }
      return handle
    },
  }
})

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const bytes = (text: string): AsyncIterable<Uint8Array> =>
  (async function* () {
    yield Buffer.from(text)
  })()
const meta = (
  version_id: string,
  over: Partial<VersionMeta> = {},
): VersionMeta => ({
  version_id,
  item_id: 'part',
  version_number: 1,
  name: `${version_id}.gcode`,
  kind: 'gcode',
  ...over,
})

const directories: string[] = []
afterEach(async () => {
  fault.indexRename = false
  fault.shortWrite = false
  fault.indexWrites.length = 0
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

async function open(options: Partial<LibraryStoreOptions> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'library-boundaries-'))
  directories.push(directory)
  const config = {
    directory,
    clock: () => 1_800_000_000_000,
    freeBytes: async () => 1e12,
    ...options,
  }
  const store = await createLibraryStore(config)
  return { store, directory, reopen: () => createLibraryStore(config) }
}
const blobs = async (directory: string) =>
  (await readdir(directory))
    .filter((name) => /^[0-9a-f]{64}$/.test(name))
    .sort()
const temps = (directory: string) => readdir(join(directory, '.tmp'))
const index = (directory: string) =>
  readFile(join(directory, 'index.json'), 'utf8')

const MALFORMED = [
  '',
  '../index.json',
  'a'.repeat(63),
  'a'.repeat(65),
  'A'.repeat(64),
  `${'a'.repeat(64)}\n`,
  `../${'a'.repeat(64)}`,
]

describe('path and hash validation', () => {
  test('every entry point that takes a hash refuses a malformed one', async () => {
    const { store } = await open()
    for (const hash of MALFORMED) {
      const refused = { code: 'invalid-hash' }
      await expect(store.has(hash)).rejects.toMatchObject(refused)
      await expect(store.verify(hash)).rejects.toMatchObject(refused)
      await expect(store.openForPrint(hash)).rejects.toMatchObject(refused)
      await expect(store.readVerified(hash)).rejects.toMatchObject(refused)
      await expect(store.readRange(hash, 0, 1)).rejects.toMatchObject(refused)
      await expect(store.link(hash, meta('v1'))).rejects.toMatchObject(refused)
      await expect(
        store.put(bytes('x'), { expectedSha256: hash }),
      ).rejects.toMatchObject(refused)
      await expect(store.purge([hash])).rejects.toMatchObject(refused)
      await expect(store.release([hash])).rejects.toMatchObject(refused)
    }
  })

  test.each(['purge', 'release'] as const)(
    '%s with one malformed hash in the batch removes nothing',
    async (method) => {
      const { store, directory } = await open()
      const { sha256 } = await store.put(bytes('keep me'), {
        meta: meta('v1'),
      })
      const before = await index(directory)
      await expect(
        store[method]([sha256, '../index.json']),
      ).rejects.toMatchObject({ code: 'invalid-hash' })
      expect(await blobs(directory)).toEqual([sha256])
      expect(await index(directory)).toBe(before)
      expect((await store.list())[0]?.state).toBe('stored')
    },
  )

  test('a symlink named like a blob is never read as library content', async () => {
    const { store, directory } = await open()
    const outside = join(directory, 'outside')
    await writeFile(outside, 'outside bytes')
    await symlink(outside, join(directory, sha('outside bytes')))
    expect(await store.has(sha('outside bytes'))).toBe(false)
    await expect(
      store.openForPrint(sha('outside bytes')),
    ).rejects.toMatchObject({ code: 'not-found' })
    await expect(
      store.readRange(sha('outside bytes'), 0, 4),
    ).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('immutable versions', () => {
  test('a registered version is never pointed at other bytes by put', async () => {
    const { store, directory } = await open({ quotaBytes: 10 })
    await store.put(bytes('first'), { meta: meta('v1') })
    const before = await index(directory)
    // Quota would force an eviction: the conflict is refused before it.
    await expect(
      store.put(bytes('second'), { meta: meta('v1'), evictToFit: true }),
    ).rejects.toMatchObject({ code: 'hash-mismatch' })
    expect(await blobs(directory)).toEqual([sha('first')])
    expect(await temps(directory)).toEqual([])
    expect(await index(directory)).toBe(before)
  })

  test('link refuses the same conflict and still accepts the same bytes again', async () => {
    const { store } = await open()
    await store.put(bytes('first'), { meta: meta('v1') })
    await store.put(bytes('second'))
    await expect(store.link(sha('second'), meta('v1'))).rejects.toMatchObject({
      code: 'hash-mismatch',
    })
    await store.link(sha('first'), meta('v1'), true)
    expect(await store.list()).toMatchObject([
      { version_id: 'v1', sha256: sha('first'), pinned: true },
    ])
  })
})

describe('malformed manifest', () => {
  test.each([
    ['truncated JSON', '{"version":1,"versions":['],
    ['unknown format version', '{"version":2,"versions":[]}'],
    ['unknown field', '{"version":1,"versions":[],"extra":true}'],
    ['incomplete record', '{"version":1,"versions":[{"version_id":"v1"}]}'],
  ])('%s is refused and left untouched', async (_label, raw) => {
    const { directory, reopen } = await open()
    await writeFile(join(directory, 'index.json'), raw)
    await expect(reopen()).rejects.toMatchObject({ code: 'index-unreadable' })
    expect(await index(directory)).toBe(raw)
  })

  test('an index path that cannot be read is refused, not treated as empty', async () => {
    const { directory, reopen } = await open()
    await mkdir(join(directory, 'index.json'))
    await expect(reopen()).rejects.toMatchObject({ code: 'index-unreadable' })
  })

  test.each([
    ['version id', { version_id: '../v' }],
    ['version number', { version_number: 0 }],
    ['name with a path', { name: 'a/b.gcode' }],
    ['kind', { kind: 'stl' as never }],
    ['creation time', { created_at: 1.5 }],
    ['unknown field', { location: 'server' } as Partial<VersionMeta>],
  ])(
    'metadata with an invalid %s is refused before it reaches the index',
    async (_label, over) => {
      const { store, directory, reopen } = await open()
      await store.put(bytes('good'), { meta: meta('good') })
      const before = await index(directory)
      await expect(
        store.put(bytes('bad'), { meta: meta('bad', over) }),
      ).rejects.toThrow()
      await expect(store.link(sha('good'), meta('bad', over))).rejects.toThrow()
      expect(await blobs(directory)).toEqual([sha('good')])
      expect(await temps(directory)).toEqual([])
      expect(await index(directory)).toBe(before)
      expect(await (await reopen()).list()).toHaveLength(1)
    },
  )

  test('a thumbnail the index cannot hold does not make the library unreadable', async () => {
    const { store, reopen } = await open()
    await store.put(bytes('thumb'), {
      meta: meta('v1', { thumbnail: 'cG5n' }),
    })
    const [entry] = await (await reopen()).list()
    expect(entry).toMatchObject({ version_id: 'v1', state: 'stored' })
    expect(entry).not.toHaveProperty('thumbnail')
  })
})

describe('failed writes', () => {
  test('a short write never stores a truncated file under the full hash', async () => {
    const { store } = await open()
    fault.shortWrite = true
    const result = await store.put(bytes('G28\nG1 X10\n'))
    fault.shortWrite = false
    expect((await store.openForPrint(result.sha256)).size).toBe(result.size)
  })

  test('the index is flushed to disk before it replaces the previous one', async () => {
    const { store } = await open()
    await store.put(bytes('flush'), { meta: meta('v1') })
    expect(fault.indexWrites).toEqual([{ mode: 0o600, flush: true }])
  })

  test('a failed unpin keeps the pin, so eviction cannot delete the file', async () => {
    const { store, directory } = await open({ quotaBytes: 4 })
    await store.put(bytes('1111'), { meta: meta('v1'), pinned: true })
    fault.indexRename = true
    await expect(store.setPinned('v1', false)).rejects.toMatchObject({
      code: 'disk-full',
    })
    fault.indexRename = false
    await expect(
      store.put(bytes('2222'), { evictToFit: true }),
    ).rejects.toMatchObject({ code: 'quota-exceeded' })
    expect(await blobs(directory)).toEqual([sha('1111')])
    expect(await temps(directory)).toEqual([])
  })

  test('a failed soft delete, link, upload or trim leaves the listing as on disk', async () => {
    const { store, directory, reopen } = await open({ keepVersions: 1 })
    await store.put(bytes('one'), { meta: meta('v1') })
    await store.put(bytes('two'), { meta: meta('v2', { version_number: 2 }) })
    const before = await store.list()
    fault.indexRename = true
    const full = { code: 'disk-full' }
    await expect(store.softDelete('v1')).rejects.toMatchObject(full)
    await expect(store.link(sha('one'), meta('v3'))).rejects.toMatchObject(full)
    await expect(
      store.put(bytes('three'), { meta: meta('v4') }),
    ).rejects.toMatchObject(full)
    await expect(store.applyRetention()).rejects.toMatchObject(full)
    expect(await store.list()).toEqual(before)
    expect(await (await reopen()).list()).toEqual(before)
    expect(await temps(directory)).toEqual([])
    fault.indexRename = false
    // The caller can retry: nothing was half applied.
    expect(await store.softDelete('v1')).toBe(true)
  })
})

describe('frozen version snapshots', () => {
  const png = (tail: string) =>
    Buffer.from(`\x89PNG\r\n\x1a\n${tail}`, 'latin1').toString('base64')
  const rows = async (directory: string) =>
    (JSON.parse(await index(directory)) as { versions: unknown[] }).versions
  const original = meta('v1', {
    item_id: 'part',
    version_number: 3,
    name: 'original.gcode',
    created_at: 1_700_000_000_000,
    thumbnail: png('original'),
  })
  const rewrite = meta('v1', {
    item_id: 'other-part',
    version_number: 9,
    name: 'rewritten.gcode',
    created_at: 1_700_000_999_000,
    thumbnail: png('rewrite'),
  })

  test.each(['link', 'put'] as const)(
    '%s with the same version and bytes keeps the snapshot and its soft delete',
    async (method) => {
      const { store, directory, reopen } = await open()
      await store.put(bytes('frozen'), { meta: original })
      expect(await store.softDelete('v1')).toBe(true)
      const before = await index(directory)
      if (method === 'link') await store.link(sha('frozen'), rewrite)
      else await store.put(bytes('frozen'), { meta: rewrite })
      expect(await index(directory)).toBe(before)
      expect(await rows(directory)).toEqual([
        expect.objectContaining({
          version_id: 'v1',
          item_id: 'part',
          version_number: 3,
          name: 'original.gcode',
          kind: 'gcode',
          created_at: 1_700_000_000_000,
          size_bytes: 6,
          thumbnail: png('original'),
          pinned: false,
          deleted_at: 1_800_000_000_000,
          removed_at: null,
        }),
      ])
      // Still soft deleted after a restart: nothing was resurrected.
      expect(await (await reopen()).softDelete('v1')).toBe(false)
    },
  )

  test.each(['link', 'put'] as const)(
    '%s with an explicit pin updates only the pin; an omitted pin keeps it',
    async (method) => {
      const { store, directory } = await open()
      await store.put(bytes('pin me'), { meta: original })
      await store.softDelete('v1')
      const again = (pinned?: boolean) =>
        method === 'link'
          ? store.link(sha('pin me'), rewrite, pinned)
          : store.put(bytes('pin me'), {
              meta: rewrite,
              ...(pinned === undefined ? {} : { pinned }),
            })
      const expected = (pinned: boolean) => [
        expect.objectContaining({
          name: 'original.gcode',
          version_number: 3,
          created_at: 1_700_000_000_000,
          deleted_at: 1_800_000_000_000,
          pinned,
        }),
      ]
      await again(true)
      expect(await rows(directory)).toEqual(expected(true))
      await again()
      expect(await rows(directory)).toEqual(expected(true))
      await again(false)
      expect(await rows(directory)).toEqual(expected(false))
    },
  )

  test('a re-upload restores a version retention removed without rewriting its snapshot', async () => {
    let now = 1_800_000_000_000
    const { store, directory } = await open({
      clock: () => now,
      retentionDays: 30,
    })
    await store.put(bytes('restore'), { meta: original })
    await store.softDelete('v1')
    now += 31 * 86_400_000
    const { removed } = await store.applyRetention()
    expect(removed.map((r) => r.sha256)).toEqual([sha('restore')])
    expect(await blobs(directory)).toEqual([])
    await store.put(bytes('restore'), { meta: rewrite })
    expect(await blobs(directory)).toEqual([sha('restore')])
    expect(await rows(directory)).toEqual([
      expect.objectContaining({
        item_id: 'part',
        version_number: 3,
        name: 'original.gcode',
        created_at: 1_700_000_000_000,
        thumbnail: png('original'),
        pinned: false,
        deleted_at: null,
        removed_at: null,
      }),
    ])
    expect((await store.list())[0]).toMatchObject({
      name: 'original.gcode',
      state: 'stored',
    })
  })
})
