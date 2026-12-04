import { createHash } from 'node:crypto'
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { createLibraryStore } from '../../packages/connector/src/runtime/library-store.ts'
import { LibraryRelayResult } from '../../packages/farm-protocol/src/library-relay.ts'
import { LIBRARY_ORPHAN_GRACE_MS } from '../../packages/farm-protocol/src/library-storage.ts'

const NOW = 1_800_000_000_000
const STALE = NOW - LIBRARY_ORPHAN_GRACE_MS - 60_000
const IN_GRACE = NOW - LIBRARY_ORPHAN_GRACE_MS + 60_000

let directory: string | undefined
afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true })
  directory = undefined
})

const stamp = (path: string, ms: number) => utimes(path, ms / 1000, ms / 1000)
const bytes = (text: string): AsyncIterable<Uint8Array> =>
  (async function* () {
    yield Buffer.from(text)
  })()
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const blobs = async (root: string) =>
  (await readdir(root)).filter((name) => /^[0-9a-f]{64}$/.test(name)).sort()

test('one sweep removes no more than its acknowledgement can report; the next removes the rest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'library-sweep-cap-'))
  directory = root
  const store = await createLibraryStore({
    directory: root,
    clock: () => NOW,
    freeBytes: async () => 1e12,
  })

  const meta = (id: string) => ({
    version_id: id,
    item_id: id,
    version_number: 1,
    name: `${id}.gcode`,
    kind: 'gcode' as const,
  })
  const pinned = sha('pinned')
  await store.put(bytes('pinned'), { meta: meta('pinned'), pinned: true })
  await stamp(join(root, pinned), STALE)
  const listed = sha('listed')
  await store.put(bytes('listed'), { meta: meta('listed') })
  await stamp(join(root, listed), STALE)

  // The protected hashes sort first: they must not use up places in a batch.
  const referenced = `${'0'.repeat(63)}a`
  const young = `${'0'.repeat(63)}b`
  const filler = Array.from(
    { length: 10_000 },
    (_, i) => `ffffffff${i.toString(16).padStart(56, '0')}`,
  )
  expect(listed < filler[0]!).toBe(true)
  const seeds = [
    [referenced, STALE] as const,
    [young, IN_GRACE] as const,
    // Written last-to-first, so creation order cannot pass for hash order.
    ...filler.toReversed().map((name) => [name, STALE] as const),
  ]
  for (let i = 0; i < seeds.length; i += 200)
    await Promise.all(
      seeds.slice(i, i + 200).map(async ([name, mtime]) => {
        await writeFile(join(root, name), '')
        await stamp(join(root, name), mtime)
      }),
    )
  const kept = [pinned, referenced, young]
  const removedAt = async () =>
    Object.fromEntries(
      (
        JSON.parse(await readFile(join(root, 'index.json'), 'utf8')) as {
          versions: { version_id: string; removed_at: number | null }[]
        }
      ).versions.map((v) => [v.version_id, v.removed_at]),
    )

  // 10001 files are eligible: `listed` and the 10000 fillers.
  const first = await store.sweep([referenced])
  expect(first).toHaveLength(10_000)
  expect(first).toEqual([listed, ...filler.slice(0, -1)])
  expect(
    LibraryRelayResult.safeParse({ ok: true, type: 'sweep', removed: first })
      .success,
  ).toBe(true)
  // What was not reported is still on disk.
  expect(await blobs(root)).toEqual([...kept, filler.at(-1)!].sort())
  expect(await removedAt()).toEqual({ pinned: null, listed: NOW })

  expect(await store.sweep([referenced])).toEqual([filler.at(-1)])
  expect(await blobs(root)).toEqual([...kept].sort())
  expect(await store.sweep([referenced])).toEqual([])
  expect(await blobs(root)).toEqual([...kept].sort())
  expect(await removedAt()).toEqual({ pinned: null, listed: NOW })
}, 180_000)
