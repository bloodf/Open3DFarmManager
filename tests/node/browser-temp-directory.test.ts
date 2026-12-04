import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import {
  BROWSER_SOCKET_SUFFIX,
  createBrowserTempDirectory,
} from '../../scripts/browser-temp-directory.ts'

const supported = process.platform === 'linux' || process.platform === 'darwin'
const skip = supported ? false : 'POSIX socket path contract'
const socketBytes = (directory: string) =>
  Buffer.byteLength(directory + BROWSER_SOCKET_SUFFIX)
// '/o3b-XXXXXX' plus the browser suffix, against the 107-byte Linux budget.
const LINUX_BASE_BYTES = 107 - 11 - BROWSER_SOCKET_SUFFIX.length

/** Owned scratch root, deliberately not derived from the caller's TMPDIR. */
async function scratch() {
  return mkdtemp(join(await realpath('/tmp'), 't-'))
}

/** A real directory under `root` whose path is exactly `bytes` long. */
async function sized(root: string, bytes: number, fill = '') {
  const room = bytes - Buffer.byteLength(root) - 1 - Buffer.byteLength(fill)
  assert.ok(room > 0, 'scratch root leaves room for padding')
  const path = join(root, fill + 'a'.repeat(room))
  await mkdir(path)
  assert.equal(Buffer.byteLength(path), bytes)
  return path
}

test(
  'a long TMPDIR does not reach the private unique browser directory',
  { skip },
  async () => {
    // The shape that overflowed: <tmpdir>/openfarm-rtc-farm-XXXXXX/<uuid>.
    const workDir =
      '/var/tmp/build/openfarm-rtc-farm-AbC123/00000000-0000-4000-8000-000000000000'
    assert.ok(socketBytes(workDir) > 107)
    const previous = process.env.TMPDIR
    const owned: string[] = []
    try {
      process.env.TMPDIR = workDir
      owned.push(await createBrowserTempDirectory())
      owned.push(await createBrowserTempDirectory())
      assert.equal(process.env.TMPDIR, workDir)
      assert.notEqual(owned[0], owned[1])
      for (const directory of owned) {
        assert.equal(dirname(directory), await realpath('/tmp'))
        assert.match(basename(directory), /^o3b-.{6}$/)
        assert.ok(socketBytes(directory) <= 103, 'fits Linux and macOS')
        const info = await stat(directory)
        assert.ok(info.isDirectory())
        assert.equal(info.mode & 0o777, 0o700)
        assert.equal(info.uid, process.getuid?.())
      }
      // A fixture nests its directory inside a runner's, and both still fit.
      const nested = await createBrowserTempDirectory(owned[0])
      assert.equal(dirname(nested), owned[0])
      assert.ok(socketBytes(nested) <= 103)
    } finally {
      if (previous === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = previous
      for (const directory of owned)
        await rm(directory, { recursive: true, force: true })
    }
  },
)

test(
  'the socket budget is exact, in encoded bytes, and allocates nothing past it',
  { skip },
  async () => {
    const root = await scratch()
    try {
      const fits = await sized(root, LINUX_BASE_BYTES)
      const directory = await createBrowserTempDirectory(fits, 'linux')
      assert.equal(socketBytes(directory), 107)
      // macOS has four bytes less.
      await assert.rejects(
        createBrowserTempDirectory(fits, 'darwin'),
        /need 107 bytes, over the darwin limit of 103/,
      )
      assert.deepEqual(await readdir(fits), [basename(directory)])

      const long = await sized(root, LINUX_BASE_BYTES + 1)
      // Fewer characters than the limit, but too many bytes.
      const wide = await sized(root, LINUX_BASE_BYTES + 1, 'é'.repeat(8))
      assert.ok(wide.length < LINUX_BASE_BYTES)
      for (const base of [long, wide]) {
        await assert.rejects(
          createBrowserTempDirectory(base, 'linux'),
          /need 108 bytes, over the linux limit of 107/,
        )
        assert.deepEqual(await readdir(base), [])
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

test('unsupported platforms and relative bases fail before allocating', async () => {
  await assert.rejects(
    createBrowserTempDirectory('/tmp', 'win32'),
    /unsupported on win32/,
  )
  for (const base of ['', 'relative/tmp'])
    await assert.rejects(
      createBrowserTempDirectory(base, 'linux'),
      /must be an absolute path/,
    )
})
