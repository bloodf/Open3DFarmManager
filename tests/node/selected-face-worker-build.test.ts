// Packaged selected-face worker: builds the actual entry into an isolated
// temporary `server/workers` layout, resolves it through a fake trusted
// `server/index.mjs`, relocates the whole output and runs the real worker
// there. No Nitro, HTTP server or browser is started.
import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { after, before, test } from 'node:test'
import { resolvePackagedSelectedFaceWorker } from '../../apps/farm/server/utils/library/selected-face-executor.ts'

const repositoryRoot = resolve(import.meta.dirname, '../..')

interface WorkerBuildScript {
  buildSelectedFaceWorker(options: { outputDirectory: string }): Promise<URL>
  SELECTED_FACE_WORKER_NOTICES: readonly (readonly [string, string])[]
}
const { buildSelectedFaceWorker, SELECTED_FACE_WORKER_NOTICES } = (await import(
  new URL('../../scripts/build-selected-face-worker.mjs', import.meta.url).href
)) as WorkerBuildScript
let root = ''

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'selected-face-worker-build-'))
})

after(async () => {
  // Only this test's own mkdtemp directory.
  await rm(root, { recursive: true })
})

const SELECTION = {
  sourceSHA: 'a'.repeat(64),
  versionId: 'version-42',
  plate: 1,
  instanceKey: {
    root: { buildIndex: 0, objectId: '5', occurrence: 0 },
    rootPartKey: '3d/3dmodel.model',
    component: { kind: 'direct' },
  },
  triangleIndex: 0,
}

function runWorker(url: URL): Promise<{ reply: unknown; exitCode: number }> {
  return new Promise((done, fail) => {
    const worker = new Worker(url, { execArgv: [], env: {} })
    let reply: unknown = null
    worker.once('message', (value) => {
      reply = value
    })
    worker.once('error', fail)
    worker.once('exit', (exitCode) => done({ reply, exitCode }))
    const positions = new Float64Array([0, 0, 0, 3, 0, 0, 0, 3, 0])
    const indices = new Uint32Array([0, 1, 2])
    worker.postMessage(
      {
        protocol: 'selected-face-v1',
        jobId: '1',
        contextGeneration: 3,
        selection: SELECTION,
        kind: 'execute',
        positions,
        indices,
      },
      [positions.buffer, indices.buffer],
    )
    assert.equal(positions.length, 0)
  })
}

test('bundle, trusted-entry resolution, relocation and notices', async () => {
  const output = join(root, 'first/.output')
  const workers = join(output, 'server/workers')
  const built = await buildSelectedFaceWorker({ outputDirectory: workers })
  assert.equal(fileURLToPath(built), join(workers, 'selected-face.worker.mjs'))

  // Only Node built-ins remain as imports; no workspace or TypeScript source.
  const bundle = await readFile(built, 'utf8')
  const specifiers = [
    ...bundle.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g),
  ].map((match) => match[1])
  assert.deepEqual(specifiers, ['node:worker_threads'])
  // Source paths survive only as esbuild's module comments, never as imports.
  assert.doesNotMatch(bundle, /["'][^"'\n]*\.ts["']|\brequire\(|import\.meta/)
  assert.match(bundle, /GPL-3\.0-only/)

  // Required notices are byte copies next to the worker.
  for (const [from, to] of SELECTED_FACE_WORKER_NOTICES) {
    assert.deepEqual(
      await readFile(join(workers, to)),
      await readFile(join(repositoryRoot, from)),
      to,
    )
  }
  assert.match(
    await readFile(join(workers, 'LICENSE'), 'utf8'),
    /GNU AFFERO GENERAL PUBLIC LICENSE/,
  )
  assert.match(
    await readFile(join(workers, 'THIRD_PARTY_NOTICES.md'), 'utf8'),
    /MIT/,
  )
  for (const port of ['face-centre', 'surface-tilt', 'embedder-frames']) {
    assert.match(
      await readFile(join(workers, `notices/${port}/LICENSE`), 'utf8'),
      /GNU GENERAL PUBLIC LICENSE\s+Version 3/,
    )
    assert.match(
      await readFile(join(workers, `notices/${port}/NOTICE`), 'utf8'),
      /bloodf\/embedder@cd06ce1b4120f8e991b632108892edbef760eaee/,
    )
  }

  // Trusted entry: canonical server/index.mjs, worker beside it.
  await writeFile(join(output, 'server/index.mjs'), '// packaged entry\n')
  assert.equal(
    resolvePackagedSelectedFaceWorker(join(output, 'server/index.mjs'))?.href,
    built.href,
  )

  // Relocated output keeps the relative layout and still runs.
  const moved = join(root, 'elsewhere/renamed-output')
  await mkdir(join(root, 'elsewhere'))
  await rename(output, moved)
  assert.equal(
    resolvePackagedSelectedFaceWorker(join(output, 'server/index.mjs')),
    null,
  )
  const relocated = resolvePackagedSelectedFaceWorker(
    join(moved, 'server/index.mjs'),
  )
  assert.equal(
    relocated?.href,
    pathToFileURL(join(moved, 'server/workers/selected-face.worker.mjs')).href,
  )
  const { reply, exitCode } = await runWorker(relocated!)
  assert.equal(exitCode, 0)
  assert.deepEqual(reply, {
    protocol: 'selected-face-v1',
    jobId: '1',
    contextGeneration: 3,
    selection: SELECTION,
    kind: 'ok',
    normal: [0, 0, 1],
    tilt: 'flat',
    centre: [1, 1, 0],
  })
})

test('unsupported launch layouts resolve to no worker', async () => {
  const base = join(root, 'layouts')
  await mkdir(join(base, 'bare/server'), { recursive: true })
  await writeFile(join(base, 'bare/server/index.mjs'), '')
  await mkdir(join(base, 'dir/server/workers/selected-face.worker.mjs'), {
    recursive: true,
  })
  await writeFile(join(base, 'dir/server/index.mjs'), '')
  await mkdir(join(base, 'escape/server/workers'), { recursive: true })
  await writeFile(join(base, 'escape/server/index.mjs'), '')
  await writeFile(join(base, 'outside.mjs'), '')
  await symlink(
    join(base, 'outside.mjs'),
    join(base, 'escape/server/workers/selected-face.worker.mjs'),
  )
  await mkdir(join(base, 'named/other'), { recursive: true })
  await writeFile(join(base, 'named/other/index.mjs'), '')
  for (const entry of [
    undefined,
    '',
    join(base, 'missing/server/index.mjs'),
    join(base, 'bare/server/index.mjs'), // no packaged asset
    join(base, 'dir/server/index.mjs'), // asset is a directory
    join(base, 'escape/server/index.mjs'), // asset resolves outside server/
    join(base, 'named/other/index.mjs'), // not a server/ layout
    join(repositoryRoot, 'apps/farm/server/workers/selected-face.worker.ts'),
    join(repositoryRoot, 'node_modules/.bin/nuxt'), // dev launcher
  ])
    assert.equal(resolvePackagedSelectedFaceWorker(entry), null, String(entry))
})

test('farm build bundles the worker after nuxt build and before notices', async () => {
  const manifest = JSON.parse(
    await readFile(join(repositoryRoot, 'apps/farm/package.json'), 'utf8'),
  ) as { scripts: { build: string } }
  assert.equal(
    manifest.scripts.build,
    'nuxt build && node ../../scripts/build-selected-face-worker.mjs && cp ../../LICENSE ../../THIRD_PARTY.md .output/',
  )
})
