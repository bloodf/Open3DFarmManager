// SPDX-License-Identifier: AGPL-3.0-or-later
// Bundles the selected-face worker into a self-contained Node ESM file with
// the existing esbuild API and copies the notices it needs next to it.
// `node scripts/build-selected-face-worker.mjs` writes into the packaged farm
// output (apps/farm/.output/server/workers), resolved from this script's
// location; it never clears .output.
import { copyFile, mkdir, realpath } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const entry = join(
  repositoryRoot,
  'apps/farm/server/workers/selected-face.worker.ts',
)
export const SELECTED_FACE_WORKER_FILE = 'selected-face.worker.mjs'
export const PACKAGED_WORKER_DIRECTORY = join(
  repositoryRoot,
  'apps/farm/.output/server/workers',
)

/** Source files the bundle may contain; anything else fails the build. */
const allowedSources = [
  'apps/farm/server/workers/selected-face.worker.ts',
  'apps/farm/server/utils/library/selected-face-protocol.ts',
  'packages/shared/src/orca-embedder/face-centre.ts',
  'packages/shared/src/orca-embedder/surface-tilt.ts',
  'packages/shared/src/orca-embedder/embedder-frames.ts',
]

/** [source relative to the repository, destination relative to the output]. */
export const SELECTED_FACE_WORKER_NOTICES = [
  ['LICENSE', 'LICENSE'],
  ['THIRD_PARTY.md', 'THIRD_PARTY.md'],
  ['THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.md'],
  ...['face-centre', 'surface-tilt', 'embedder-frames'].flatMap((port) => [
    [`third_party/orca-ports/${port}/LICENSE`, `notices/${port}/LICENSE`],
    [`third_party/orca-ports/${port}/NOTICE`, `notices/${port}/NOTICE`],
  ]),
]

const builtins = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
])

/** Node built-ins stay external; any other bare import fails the build. */
const nodeOnly = {
  name: 'selected-face-node-only',
  setup(build) {
    build.onResolve({ filter: /^[^./]/ }, (args) => {
      if (builtins.has(args.path)) return { path: args.path, external: true }
      return {
        errors: [{ text: `Import not allowed in the worker: ${args.path}` }],
      }
    })
  },
}

/**
 * Builds the worker into `outputDirectory` and returns the file URL of the
 * emitted `selected-face.worker.mjs`. Rejects on any bundling failure.
 */
export async function buildSelectedFaceWorker({ outputDirectory }) {
  if (typeof outputDirectory !== 'string' || outputDirectory === '')
    throw new TypeError('outputDirectory is required')
  const out = resolve(outputDirectory)
  await mkdir(out, { recursive: true })
  const outfile = join(out, SELECTED_FACE_WORKER_FILE)
  const result = await esbuild.build({
    absWorkingDir: repositoryRoot,
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    splitting: false,
    legalComments: 'external',
    banner: {
      js: '// Selected-face worker bundle (AGPL-3.0-or-later) including GPL-3.0-only\n// ports from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee.\n// See LICENSE, THIRD_PARTY.md, THIRD_PARTY_NOTICES.md and notices/.',
    },
    plugins: [nodeOnly],
    metafile: true,
    logLevel: 'warning',
  })
  const inputs = Object.keys(result.metafile.inputs).map((path) =>
    relative(repositoryRoot, resolve(repositoryRoot, path))
      .split(sep)
      .join('/'),
  )
  const unexpected = inputs.filter((path) => !allowedSources.includes(path))
  if (unexpected.length > 0)
    throw new Error(`Unexpected worker inputs: ${unexpected.join(', ')}`)
  for (const [from, to] of SELECTED_FACE_WORKER_NOTICES) {
    const target = join(out, to)
    await mkdir(dirname(target), { recursive: true })
    await copyFile(join(repositoryRoot, from), target)
  }
  return pathToFileURL(await realpath(outfile))
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  const url = await buildSelectedFaceWorker({
    outputDirectory: PACKAGED_WORKER_DIRECTORY,
  })
  process.stdout.write(`selected-face worker: ${fileURLToPath(url)}\n`)
}
