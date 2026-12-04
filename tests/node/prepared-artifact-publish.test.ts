import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  lstat,
  mkdtemp,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PreparedArtifactPublishError,
  publishPreparedArtifact,
} from '../../apps/farm/server/utils/library/prepared-artifact-publish.ts'

// #1127: publishing a prepared artifact must never replace an existing
// destination, must leave the temporary source intact, and must remove only a
// partial destination this invocation created. Every case uses real files.

/** Larger than one copy chunk, so a failed copy leaves partial bytes. */
const PAYLOAD = Buffer.alloc(200_000, 0x61)
const OTHER = Buffer.from('already published bytes')

const workspace = async (t: TestContext): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'prepared-artifact-publish-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const codeOf = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null || !('code' in error))
    return undefined
  const { code } = error
  return typeof code === 'string' ? code : undefined
}

const isExistsRefusal = (error: unknown): boolean =>
  error instanceof PreparedArtifactPublishError && error.code === 'exists'

/** Forces the copy fallback: hard links are unavailable on the target. */
const noHardLinks = async (): Promise<void> => {
  throw Object.assign(new Error('hard links unsupported'), { code: 'EPERM' })
}

const absent = async (path: string): Promise<boolean> =>
  (await lstat(path).catch(() => null)) === null

test('hard-links the temporary source into a new destination', async (t) => {
  const dir = await workspace(t)
  const source = join(dir, 'prepared.tmp')
  const destination = join(dir, 'export.3mf')
  await writeFile(source, PAYLOAD)

  const published = await publishPreparedArtifact({ source, destination })

  assert.deepEqual(published, { method: 'hard-link', bytes: 0 })
  assert.deepEqual(await readFile(destination), PAYLOAD)
  assert.deepEqual(await readFile(source), PAYLOAD)
  const [from, to] = [await stat(source), await stat(destination)]
  assert.equal(to.ino, from.ino)
  assert.equal(to.nlink, 2)
})

test('refuses to replace an existing destination file', async (t) => {
  const dir = await workspace(t)
  const source = join(dir, 'prepared.tmp')
  const destination = join(dir, 'export.3mf')
  await writeFile(source, PAYLOAD)
  await writeFile(destination, OTHER)

  await assert.rejects(
    publishPreparedArtifact({ source, destination }),
    isExistsRefusal,
  )

  assert.deepEqual(await readFile(destination), OTHER)
  assert.deepEqual(await readFile(source), PAYLOAD)
})

test('refuses to replace an existing symlink and keeps link and target', async (t) => {
  const dir = await workspace(t)
  const source = join(dir, 'prepared.tmp')
  const target = join(dir, 'target.3mf')
  const destination = join(dir, 'export.3mf')
  const dangling = join(dir, 'dangling.3mf')
  const missing = join(dir, 'missing.3mf')
  await writeFile(source, PAYLOAD)
  await writeFile(target, OTHER)
  await symlink(target, destination)
  await symlink(missing, dangling)

  await assert.rejects(
    publishPreparedArtifact({ source, destination }),
    isExistsRefusal,
  )
  await assert.rejects(
    publishPreparedArtifact({ source, destination: dangling }),
    isExistsRefusal,
  )

  assert.equal((await lstat(destination)).isSymbolicLink(), true)
  assert.equal(await readlink(destination), target)
  assert.deepEqual(await readFile(target), OTHER)
  assert.equal((await lstat(dangling)).isSymbolicLink(), true)
  assert.equal(await readlink(dangling), missing)
  assert.equal(await absent(missing), true)
  assert.deepEqual(await readFile(source), PAYLOAD)
})

test('copies through the exclusive create when hard links are unavailable', async (t) => {
  const dir = await workspace(t)
  const source = join(dir, 'prepared.tmp')
  const destination = join(dir, 'export.3mf')
  await writeFile(source, PAYLOAD)

  const published = await publishPreparedArtifact(
    { source, destination },
    { link: noHardLinks },
  )

  assert.deepEqual(published, { method: 'copy', bytes: PAYLOAD.length })
  assert.deepEqual(await readFile(destination), PAYLOAD)
  assert.deepEqual(await readFile(source), PAYLOAD)
  const [from, to] = [await stat(source), await stat(destination)]
  assert.notEqual(to.ino, from.ino)
  assert.equal(to.nlink, 1)
})

test('the copy fallback never overwrites an existing destination', async (t) => {
  const dir = await workspace(t)
  const source = join(dir, 'prepared.tmp')
  const destination = join(dir, 'export.3mf')
  await writeFile(source, PAYLOAD)
  await writeFile(destination, OTHER)

  await assert.rejects(
    publishPreparedArtifact({ source, destination }, { link: noHardLinks }),
    isExistsRefusal,
  )

  assert.deepEqual(await readFile(destination), OTHER)
  assert.deepEqual(await readFile(source), PAYLOAD)
})

test('removes only the partial destination it created when the copy fails', async (t) => {
  const dir = await workspace(t)
  const source = join(dir, 'prepared.tmp')
  const destination = join(dir, 'export.3mf')
  const sibling = join(dir, 'sibling.3mf')
  await writeFile(source, PAYLOAD)
  await writeFile(sibling, OTHER)
  let partialBytes = 0

  await assert.rejects(
    publishPreparedArtifact(
      { source, destination },
      {
        link: noHardLinks,
        async beforeWrite(bytesWritten) {
          if (bytesWritten === 0) return
          partialBytes = (await readFile(destination)).length
          throw new Error('copy failed')
        },
      },
    ),
    /copy failed/,
  )

  assert.ok(partialBytes > 0 && partialBytes < PAYLOAD.length)
  assert.equal(await absent(destination), true)
  assert.deepEqual(await readFile(sibling), OTHER)
  assert.deepEqual(await readFile(source), PAYLOAD)
})

test('removes its own destination when the source cannot be read', async (t) => {
  const dir = await workspace(t)
  const source = join(dir, 'missing.tmp')
  const destination = join(dir, 'export.3mf')

  await assert.rejects(
    publishPreparedArtifact({ source, destination }, { link: noHardLinks }),
    (error: unknown) => codeOf(error) === 'ENOENT',
  )

  assert.equal(await absent(destination), true)
})

test('refuses path pairs that are not distinct absolute paths', async (t) => {
  const dir = await workspace(t)
  const source = join(dir, 'prepared.tmp')
  await writeFile(source, PAYLOAD)
  const invalidPath = (error: unknown): boolean =>
    error instanceof PreparedArtifactPublishError &&
    error.code === 'invalid-path'

  await assert.rejects(
    publishPreparedArtifact({ source, destination: 'export.3mf' }),
    invalidPath,
  )
  await assert.rejects(
    publishPreparedArtifact({ source, destination: source }),
    invalidPath,
  )
  assert.deepEqual(await readFile(source), PAYLOAD)
})
