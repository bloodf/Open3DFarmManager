import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

type FsPromises = typeof import('node:fs/promises')

// Passthrough mock: real fs by default, with lstat/unlink overridable per test.
const hooks = vi.hoisted(() => ({
  lstat: null as null | ((path: string) => Promise<unknown>),
  unlink: null as null | ((path: string) => Promise<void>),
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<FsPromises>()
  return {
    ...actual,
    lstat: ((path: string, ...rest: unknown[]) =>
      hooks.lstat
        ? hooks.lstat(path)
        : (actual.lstat as (...a: unknown[]) => unknown)(
            path,
            ...rest,
          )) as FsPromises['lstat'],
    unlink: ((path: string) =>
      hooks.unlink
        ? hooks.unlink(path)
        : actual.unlink(path)) as FsPromises['unlink'],
  }
})

const fs = await vi.importActual<FsPromises>('node:fs/promises')
const { createBlobStore } =
  await import('../../apps/farm/server/utils/library/blob-store.ts')

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const errno = (code: string, path: string) =>
  Object.assign(new Error(`${code}: operation failed, '${path}'`), {
    code,
    path,
  })
async function* bytes(text: string) {
  yield new TextEncoder().encode(text)
}

let dir: string

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'openfarm-blob-errors-'))
  hooks.lstat = null
  hooks.unlink = null
})

afterEach(async () => {
  hooks.lstat = null
  hooks.unlink = null
  await fs.rm(dir, { recursive: true, force: true })
})

describe('blob store remove', () => {
  test('removes a stored regular file and reports true', async () => {
    const store = await createBlobStore(dir)
    const { sha256 } = await store.put(bytes('model'))
    expect(await store.remove(sha256)).toBe(true)
    expect(await store.has(sha256)).toBe(false)
    await expect(fs.lstat(join(dir, sha256))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  test('reports false when the blob is already absent', async () => {
    const store = await createBlobStore(dir)
    expect(await store.remove(sha('missing'))).toBe(false)
  })

  test.each(['EACCES', 'EIO', 'EPERM'])(
    'lstat %s throws a fixed error without path or cause',
    async (code) => {
      const store = await createBlobStore(dir)
      const { sha256 } = await store.put(bytes('keep'))
      const unlink = vi.fn(async () => {})
      hooks.lstat = async (path) => {
        throw errno(code, path)
      }
      hooks.unlink = unlink
      const error = await store.remove(sha256).then(
        (value) => ({ resolved: value }),
        (caught: unknown) => caught,
      )
      expect(error).toBeInstanceOf(Error)
      const err = error as Error & { code?: unknown; path?: unknown }
      expect(err.constructor).toBe(Error)
      expect(err.message).toBe('Library blob could not be inspected')
      expect(err.message).not.toContain(dir)
      expect(err.message).not.toContain(sha256)
      expect(err.message).not.toContain(code)
      expect(err.cause).toBeUndefined()
      expect(err.code).toBeUndefined()
      expect(err.path).toBeUndefined()
      expect(unlink).not.toHaveBeenCalled()
      hooks.lstat = null
      expect(await store.has(sha256)).toBe(true)
    },
  )

  test.each(['EACCES', 'EIO', 'EBUSY'])(
    'unlink %s throws a fixed error without path or cause',
    async (code) => {
      const store = await createBlobStore(dir)
      const { sha256 } = await store.put(bytes('stuck'))
      hooks.unlink = async (path) => {
        throw errno(code, path)
      }
      const error = await store.remove(sha256).then(
        (value) => ({ resolved: value }),
        (caught: unknown) => caught,
      )
      expect(error).toBeInstanceOf(Error)
      const err = error as Error & { code?: unknown; path?: unknown }
      expect(err.constructor).toBe(Error)
      expect(err.message).toBe('Library blob could not be removed')
      expect(err.message).not.toContain(dir)
      expect(err.message).not.toContain(sha256)
      expect(err.message).not.toContain(code)
      expect(err.cause).toBeUndefined()
      expect(err.code).toBeUndefined()
      expect(err.path).toBeUndefined()
      hooks.unlink = null
      expect(await store.has(sha256)).toBe(true)
    },
  )

  test('unlink ENOENT race reports false', async () => {
    const store = await createBlobStore(dir)
    const { sha256 } = await store.put(bytes('race'))
    hooks.unlink = async (path) => {
      await fs.unlink(path)
      throw errno('ENOENT', path)
    }
    expect(await store.remove(sha256)).toBe(false)
    hooks.unlink = null
    expect(await store.has(sha256)).toBe(false)
  })

  test('never unlinks a directory at the blob path', async () => {
    const store = await createBlobStore(dir)
    const name = sha('directory')
    await fs.mkdir(join(dir, name))
    await fs.writeFile(join(dir, name, 'inner'), 'keep')
    const unlink = vi.fn(async () => {})
    hooks.unlink = unlink
    expect(await store.remove(name)).toBe(false)
    expect(unlink).not.toHaveBeenCalled()
    expect((await fs.lstat(join(dir, name))).isDirectory()).toBe(true)
    expect(await fs.readFile(join(dir, name, 'inner'), 'utf8')).toBe('keep')
  })

  test('never unlinks a symlink or its target', async () => {
    const store = await createBlobStore(dir)
    const outside = await fs.mkdtemp(join(tmpdir(), 'openfarm-blob-target-'))
    try {
      const target = join(outside, 'target')
      await fs.writeFile(target, 'secret')
      const name = sha('symlink')
      await fs.symlink(target, join(dir, name))
      const unlink = vi.fn(async () => {})
      hooks.unlink = unlink
      expect(await store.remove(name)).toBe(false)
      expect(unlink).not.toHaveBeenCalled()
      expect((await fs.lstat(join(dir, name))).isSymbolicLink()).toBe(true)
      expect(await fs.readFile(target, 'utf8')).toBe('secret')
    } finally {
      await fs.rm(outside, { recursive: true, force: true })
    }
  })

  test('still rejects invalid hashes before touching the filesystem', async () => {
    const store = await createBlobStore(dir)
    const lstat = vi.fn(async () => ({}))
    hooks.lstat = lstat
    await expect(store.remove('../escape')).rejects.toMatchObject({
      code: 'invalid-hash',
    })
    expect(lstat).not.toHaveBeenCalled()
  })
})

describe('blob store sweepTemp', () => {
  const OLD = 10 * 86_400_000

  async function seedTemp(names: string[]): Promise<string[]> {
    const tmp = join(dir, '.tmp')
    const paths = names.map((name) => join(tmp, name))
    const past = new Date(Date.now() - OLD * 2)
    for (const path of paths) {
      await fs.writeFile(path, 'partial')
      await fs.utimes(path, past, past)
    }
    return paths
  }

  test('counts only successful unlinks and continues past failures', async () => {
    const store = await createBlobStore(dir)
    const [a, b, c, d] = await seedTemp(['a', 'b', 'c', 'd'])
    const attempted: string[] = []
    hooks.unlink = async (path) => {
      attempted.push(path)
      if (path === b) throw errno('EACCES', path)
      if (path === c) {
        await fs.unlink(path)
        throw errno('ENOENT', path)
      }
      await fs.unlink(path)
    }
    expect(await store.sweepTemp(OLD)).toBe(2)
    expect(attempted.sort()).toEqual([a, b, c, d].sort())
    await expect(fs.lstat(a!)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.lstat(d!)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await fs.lstat(b!)).isFile()).toBe(true)
  })

  test('resolves zero when every unlink fails', async () => {
    const store = await createBlobStore(dir)
    await seedTemp(['x', 'y'])
    hooks.unlink = async (path) => {
      throw errno('EIO', path)
    }
    expect(await store.sweepTemp(OLD)).toBe(0)
  })

  test('removes old temp files and keeps fresh ones', async () => {
    const store = await createBlobStore(dir)
    const [old] = await seedTemp(['old'])
    const fresh = join(dir, '.tmp', 'fresh')
    await fs.writeFile(fresh, 'partial')
    expect(await store.sweepTemp(OLD)).toBe(1)
    await expect(fs.lstat(old!)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await fs.lstat(fresh)).isFile()).toBe(true)
  })
})
