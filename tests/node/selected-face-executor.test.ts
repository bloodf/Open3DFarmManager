// Bounded selected-face executor: literal budget cases, real source/context
// binding and real Worker lifecycle. The real worker is built from source into
// a task-owned temporary directory; hostile behaviour uses tiny synthetic
// worker programs written there too. Expected values are worked out by hand,
// never produced by calling the helpers under test.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { getEventListeners } from 'node:events'
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'
import { after, before, describe, test } from 'node:test'
import * as esbuild from 'esbuild'
import { createBlobStore } from '../../apps/farm/server/utils/library/blob-store.ts'
import {
  disposeVerifiedSource,
  openVerifiedLibrarySource,
  retryOrganizerSourceCleanup,
  type VerifiedSource,
} from '../../apps/farm/server/utils/library/organizer-source.ts'
import type { BoundLibraryMesh } from '../../apps/farm/server/utils/library/organizer-mesh.ts'
import {
  createSelectedFaceExecutor,
  type SelectedFaceInput,
} from '../../apps/farm/server/utils/library/selected-face-executor.ts'
import {
  EdgeIncidenceBudget,
  LogicalLedger,
  countTriangleEdges,
  numbersBytes,
  type SelectedFaceSelection,
} from '../../apps/farm/server/utils/library/selected-face-protocol.ts'
import type { LibraryMeshInstanceKey } from '../../packages/shared/src/print-file/3mf-mesh-read-model.ts'

const repositoryRoot = resolve(import.meta.dirname, '../..')

interface WorkerBuildScript {
  buildSelectedFaceWorker(options: { outputDirectory: string }): Promise<URL>
}
const { buildSelectedFaceWorker } = (await import(
  new URL('../../scripts/build-selected-face-worker.mjs', import.meta.url).href
)) as WorkerBuildScript

// ---------------------------------------------------------------- 3MF fixture

function storedZip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [path, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    const body = deflateRawSync(data)
    const name = Buffer.from(path)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(8, 10)
    header.writeUInt32LE(crc32(data), 16)
    header.writeUInt32LE(body.length, 20)
    header.writeUInt32LE(data.length, 24)
    header.writeUInt16LE(name.length, 28)
    header.writeUInt32LE(offset, 42)
    central.push(header, name)
    parts.push(local, name, body)
    offset += 30 + name.length + body.length
  }
  const directory = Buffer.concat(central)
  const count = Object.keys(files).length
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(count, 8)
  eocd.writeUInt16LE(count, 10)
  eocd.writeUInt32LE(directory.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, directory, eocd])
}

const DECL = '<?xml version="1.0" encoding="UTF-8"?>\n'
const CORE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02'
const PROD = 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06'
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const MODEL_REL = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel'

/**
 * Root build 0 is direct mesh 5 translated by (50, 50, 0); root build 1 is
 * object 10, rotated 90° about z and moved by (10, 20, 0), placing mesh 7
 * twice through components 0 and 1 (each moved by (2, 0, 0)).
 */
const TINY = storedZip({
  '_rels/.rels': `${DECL}<Relationships xmlns="${RELS}"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="${MODEL_REL}"/></Relationships>`,
  '3D/3dmodel.model':
    `${DECL}<model unit="millimeter" xml:lang="en-US" xmlns="${CORE}" xmlns:p="${PROD}" requiredextensions="p"><resources>` +
    '<object id="5" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="3" y="0" z="0"/><vertex x="0" y="3" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>' +
    '<object id="7" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="3" y="0" z="0"/><vertex x="0" y="0" z="3"/><vertex x="0" y="3" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="0" v2="1" v3="3"/></triangles></mesh></object>' +
    '<object id="10" type="model"><components><component objectid="7" transform="1 0 0 0 1 0 0 0 1 2 0 0"/><component objectid="7" transform="1 0 0 0 1 0 0 0 1 2 0 0"/></components></object>' +
    '</resources><build><item objectid="5" transform="1 0 0 0 1 0 0 0 1 50 50 0"/><item objectid="10" transform="0 1 0 -1 0 0 0 0 1 10 20 0"/></build></model>',
  'Metadata/project_settings.config': JSON.stringify({
    printable_area: ['0x0', '100x0', '100x100', '0x100'],
    print_sequence: 'by layer',
    enable_prime_tower: '0',
  }),
})
const SINGLE = storedZip({
  '_rels/.rels': `${DECL}<Relationships xmlns="${RELS}"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="${MODEL_REL}"/></Relationships>`,
  '3D/3dmodel.model':
    `${DECL}<model unit="millimeter" xml:lang="en-US" xmlns="${CORE}"><resources>` +
    '<object id="5" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="3" y="0" z="0"/><vertex x="0" y="3" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>' +
    '</resources><build><item objectid="5"/></build></model>',
  'Metadata/project_settings.config': JSON.stringify({
    printable_area: ['0x0', '100x0', '100x100', '0x100'],
    print_sequence: 'by layer',
    enable_prime_tower: '0',
  }),
})
const TINY_SHA = createHash('sha256').update(TINY).digest('hex')
const VERSION = 'version-42'
const PART = '3d/3dmodel.model'

// ---------------------------------------------------------------- harness

let root = ''
let workerURL: URL
let originalTmp: string | undefined
let store: Awaited<ReturnType<typeof createBlobStore>>
let readVerifiedLibraryMesh: typeof import('../../apps/farm/server/utils/library/organizer-mesh.ts').readVerifiedLibraryMesh
const fixtures: Record<string, URL> = {}
const owned: VerifiedSource[] = []

/** Synthetic worker programs; `@MARK` is replaced with a heartbeat path. */
const FIXTURES: Record<string, string> = {
  marker: `import { writeFileSync } from 'node:fs'
writeFileSync(@MARK, 'launched')
import { parentPort } from 'node:worker_threads'
parentPort.once('message', () => { for (;;) {} })`,
  loop: `import { writeFileSync } from 'node:fs'
import { parentPort } from 'node:worker_threads'
parentPort.once('message', () => {
  let last = 0, n = 0
  for (;;) {
    const t = Date.now()
    if (t - last >= 5) { last = t; writeFileSync(@MARK, String(++n)) }
  }
})`,
  idle: `import { parentPort } from 'node:worker_threads'
parentPort.on('message', () => {})`,
  throws: `import { parentPort } from 'node:worker_threads'
parentPort.once('message', () => { throw new Error('private stack detail') })`,
  exit: `import { parentPort } from 'node:worker_threads'
parentPort.once('message', () => process.exit(0))`,
  wrongJob: `import { parentPort } from 'node:worker_threads'
parentPort.once('message', ({ positions, indices, kind, ...binding }) => {
  parentPort.postMessage({ ...binding, jobId: '999999', kind: 'ok', normal: [0, 0, 1], tilt: 'flat', centre: [1, 1, 0] })
})`,
  wrongGeneration: `import { parentPort } from 'node:worker_threads'
parentPort.once('message', ({ positions, indices, kind, ...binding }) => {
  parentPort.postMessage({ ...binding, contextGeneration: binding.contextGeneration + 1, kind: 'ok', normal: [0, 0, 1], tilt: 'flat', centre: [1, 1, 0] })
})`,
  extraField: `import { parentPort } from 'node:worker_threads'
parentPort.once('message', ({ positions, indices, kind, ...binding }) => {
  parentPort.postMessage({ ...binding, kind: 'ok', normal: [0, 0, 1], tilt: 'flat', centre: [1, 1, 0], path: '/private' })
})`,
  /** Correct reply after 200 ms; reports the transfer it received. */
  slowEcho: `import { writeFileSync } from 'node:fs'
import { parentPort } from 'node:worker_threads'
parentPort.once('message', ({ positions, indices, kind, ...binding }) => {
  writeFileSync(@MARK, JSON.stringify([positions instanceof Float64Array, positions.length, indices instanceof Uint32Array, indices.length]))
  setTimeout(() => parentPort.postMessage({ ...binding, kind: 'ok', normal: [0, 0, 1], tilt: 'flat', centre: [1, 1, 0] }), 200)
})`,
}

const markPath = (name: string): string => join(root, 'marks', name)

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'selected-face-executor-'))
  await mkdir(join(root, 'snapshots'))
  await mkdir(join(root, 'marks'))
  await mkdir(join(root, 'fixtures'))
  originalTmp = process.env.TMPDIR
  process.env.TMPDIR = join(root, 'snapshots')
  store = await createBlobStore(join(root, 'library'))
  workerURL = await buildSelectedFaceWorker({
    outputDirectory: join(root, 'build/server/workers'),
  })
  for (const [name, source] of Object.entries(FIXTURES)) {
    const file = join(root, 'fixtures', `${name}.mjs`)
    await writeFile(
      file,
      source.replaceAll('@MARK', JSON.stringify(markPath(name))),
    )
    fixtures[name] = pathToFileURL(file)
  }
  // The real mesh facade, bundled only to load its shared reader; the
  // verified-source module stays the one this test imports (one registry).
  const sourceModule = pathToFileURL(
    join(repositoryRoot, 'apps/farm/server/utils/library/organizer-source.ts'),
  ).href
  const meshFile = join(root, 'mesh/organizer-mesh.mjs')
  await esbuild.build({
    absWorkingDir: repositoryRoot,
    entryPoints: ['apps/farm/server/utils/library/organizer-mesh.ts'],
    outfile: meshFile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
    plugins: [
      {
        name: 'shared-source-registry',
        setup(build) {
          build.onResolve({ filter: /organizer-source\.ts$/ }, () => ({
            path: sourceModule,
            external: true,
          }))
        },
      },
    ],
  })
  ;({ readVerifiedLibraryMesh } = await import(pathToFileURL(meshFile).href))
})

after(async () => {
  for (const source of owned.splice(0)) await disposeVerifiedSource(source)
  assert.deepEqual(await retryOrganizerSourceCleanup(), { pending: 0 })
  assert.deepEqual(await readdir(join(root, 'snapshots')), [])
  process.env.TMPDIR = originalTmp
  if (originalTmp === undefined) delete process.env.TMPDIR
  // Only this test's own mkdtemp directory.
  await rm(root, { recursive: true })
})

async function openSource(
  bytes = TINY,
  versionId = VERSION,
): Promise<VerifiedSource> {
  const digest = createHash('sha256').update(bytes).digest('hex')
  const put = await store.put(Readable.from([Buffer.from(bytes)]))
  assert.equal(put.sha256, digest)
  if (bytes === TINY) assert.equal(put.sha256, TINY_SHA)
  const opened = await openVerifiedLibrarySource(
    store,
    {
      id: versionId,
      sha256: put.sha256,
      sizeBytes: put.size,
      storageLocation: 'server',
      kind: '3mf',
      deletedAt: null,
      purgedAt: null,
    },
    digest,
  )
  assert.equal(opened.ok, true)
  if (!opened.ok) throw new Error('source refused')
  owned.push(opened.source)
  return opened.source
}

async function realMesh(source: VerifiedSource): Promise<BoundLibraryMesh> {
  const read = await readVerifiedLibraryMesh(source, { plate: 1 })
  if (!read.ok) throw new Error(`mesh refused: ${read.code}`)
  return read.mesh
}

const DIRECT: LibraryMeshInstanceKey = {
  root: { buildIndex: 0, objectId: '5', occurrence: 0 },
  rootPartKey: PART,
  component: { kind: 'direct' },
}
const componentKey = (componentIndex: number): LibraryMeshInstanceKey => ({
  root: { buildIndex: 1, objectId: '10', occurrence: 0 },
  rootPartKey: PART,
  component: {
    kind: 'component',
    componentIndex,
    partKey: PART,
    objectId: '7',
  },
})

const selection = (
  overrides: Partial<SelectedFaceSelection> = {},
): SelectedFaceSelection => ({
  sourceSHA: TINY_SHA,
  versionId: VERSION,
  plate: 1,
  instanceKey: DIRECT,
  triangleIndex: 0,
  ...overrides,
})

/** Frozen single-instance model with literal plate-frame geometry. */
function syntheticMesh(
  positions: readonly number[],
  indices: readonly number[],
): BoundLibraryMesh {
  const ID = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
  const frozenPositions = Object.freeze([...positions])
  return Object.freeze({
    profile: 'library-mesh-v1',
    baseProfile: 'plate-model-v1',
    units: 'mm',
    binding: 'verified-source',
    sourceSHA: TINY_SHA,
    versionId: VERSION,
    plate: 1,
    bedMm: Object.freeze({ minX: 0, minY: 0, maxX: 100, maxY: 100 }),
    plateOriginMm: Object.freeze([0, 0] as const),
    geometries: Object.freeze([
      Object.freeze({
        partKey: PART,
        objectId: '5',
        positionsMm: frozenPositions,
        indices: Object.freeze([...indices]),
      }),
    ]),
    instances: Object.freeze([
      Object.freeze({
        key: DIRECT,
        geometryIndex: 0,
        buildTransform: ID,
        componentTransform: ID,
        worldTransform: ID,
        plateTransform: ID,
        platePositionsMm: frozenPositions,
      }),
    ]),
  }) as unknown as BoundLibraryMesh
}

function input(
  source: VerifiedSource,
  mesh: BoundLibraryMesh,
  overrides: Partial<SelectedFaceInput> = {},
): SelectedFaceInput {
  return {
    mesh,
    source,
    selection: selection(),
    contextGeneration: 7,
    isCurrent: (generation) => generation === 7,
    ...overrides,
  }
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  )

const resetMark = (name: string): Promise<void> =>
  rm(markPath(name), { force: true })

/** Real termination: a heartbeat written by the worker stops changing. */
async function assertStopped(name: string): Promise<void> {
  const first = await readFile(markPath(name), 'utf8')
  await sleep(150)
  assert.equal(await readFile(markPath(name), 'utf8'), first)
}

const triangles = (count: number, of: (k: number) => number[]): number[] =>
  Array.from({ length: count }, (_, k) => of(k)).flat()

// ---------------------------------------------------------------- budgets

describe('literal budgets', () => {
  const edgeCost = (positions: number[], indices: number[]): number => {
    const budget = new EdgeIncidenceBudget(1_000_000, new LogicalLedger())
    for (let k = 0; k < indices.length / 3; k++) {
      const at = (o: number) => {
        const v = indices[3 * k + o]!
        return [
          positions[3 * v]!,
          positions[3 * v + 1]!,
          positions[3 * v + 2]!,
        ] as const
      }
      countTriangleEdges(budget, [at(0), at(1), at(2)])
    }
    return budget.cost
  }
  const ONE = [0, 0, 0, 3, 0, 0, 0, 3, 0]

  test('single triangle costs 3 and a repeated triangle 12', () => {
    assert.equal(edgeCost(ONE, [0, 1, 2]), 3)
    assert.equal(edgeCost(ONE, [0, 1, 2, 0, 1, 2]), 12)
  })

  test('10,000 disjoint triangles cost 30,000 singleton edges', () => {
    const positions = triangles(10_000, (k) => [
      4 * k,
      0,
      0,
      4 * k + 1,
      0,
      0,
      4 * k,
      1,
      0,
    ])
    const indices = Array.from({ length: 30_000 }, (_, i) => i)
    assert.equal(edgeCost(positions, indices), 30_000)
  })

  test('577 copies cost 998,787; 578 copies refuse', () => {
    assert.equal(
      edgeCost(
        ONE,
        triangles(577, () => [0, 1, 2]),
      ),
      998_787,
    )
    assert.throws(
      () =>
        edgeCost(
          ONE,
          triangles(578, () => [0, 1, 2]),
        ),
      { code: 'limit-exceeded' },
    )
  })

  test('incidence [1000] costs exactly 1,000,000; [1001] refuses', () => {
    const budget = new EdgeIncidenceBudget(1_000_000, new LogicalLedger())
    for (let i = 0; i < 1000; i++) budget.add('k')
    assert.equal(budget.cost, 1_000_000)
    assert.equal(budget.entries, 1)
    assert.throws(() => budget.add('k'), { code: 'limit-exceeded' })
    assert.equal(budget.cost, 1_000_000)
  })

  test('ledger accepts 16,777,216 bytes and refuses 16,777,217 before allocation', () => {
    let allocated = 0
    const ledger = new LogicalLedger()
    if (ledger.reserve(16_777_216)) allocated++
    assert.equal(allocated, 1)
    const over = new LogicalLedger()
    if (over.reserve(16_777_217)) allocated++
    assert.equal(allocated, 1)
    assert.equal(over.used, 0)
  })

  test('two array copies with overhead: 1,048,568 numbers fit, 1,048,569 refuse', () => {
    assert.equal(numbersBytes(1_048_568), 8_388_608)
    const fits = new LogicalLedger()
    assert.equal(fits.reserve(numbersBytes(1_048_568)), true)
    assert.equal(fits.reserve(numbersBytes(1_048_568)), true)
    assert.equal(fits.used, 16_777_216)
    const over = new LogicalLedger()
    assert.equal(over.reserve(numbersBytes(1_048_569)), true)
    assert.equal(over.reserve(numbersBytes(1_048_569)), false)
  })

  test('limits may only be lowered', () => {
    assert.throws(() => new LogicalLedger(16_777_217), RangeError)
    assert.throws(
      () =>
        createSelectedFaceExecutor({
          workerURL,
          limits: { maxTriangles: 10_001 },
        }),
      RangeError,
    )
    assert.throws(
      () =>
        createSelectedFaceExecutor({
          workerURL,
          limits: { deadlineMs: 1_001 },
        }),
      RangeError,
    )
  })
})

// ---------------------------------------------------------------- real worker

describe('real worker over a real verified source', () => {
  test('complete retained source model participates in the aggregate ceiling', async () => {
    const source = await openSource(SINGLE, 'v1')
    const mesh = await realMesh(source)
    assert.equal(mesh.geometries.length, 1)
    assert.equal(mesh.instances.length, 1)
    const local = mesh.geometries[0]!.positionsMm
    const plate = mesh.instances[0]!.platePositionsMm
    assert.notEqual(local, plate)
    assert.deepEqual(local, [0, 0, 0, 3, 0, 0, 0, 3, 0])
    // The old 3,189-byte ledger omitted at least this separate 64 + 9*8 array.
    assert.equal(64 + local.length * 8, 136)
    const before = JSON.stringify(mesh)
    for (const [maxLogicalBytes, expected] of [
      [3_189, 'refused'],
      [8_192, 'ok'],
      [16_384, 'ok'],
    ] as const) {
      const executor = createSelectedFaceExecutor({
        workerURL,
        limits: { maxLogicalBytes },
      })
      try {
        const result = await executor.run(
          input(source, mesh, {
            selection: selection({
              sourceSHA: mesh.sourceSHA,
              versionId: mesh.versionId,
            }),
          }),
        )
        if (result.kind === 'refused')
          assert.equal(result.code, 'limit-exceeded')
        else {
          assert.deepEqual(result.normal, [0, 0, 1])
          assert.deepEqual(result.centre, [1, 1, 0])
          assert.equal(result.tilt, 'flat')
        }
        assert.equal(JSON.stringify(mesh), before)
        assert.deepEqual(local, [0, 0, 0, 3, 0, 0, 0, 3, 0])
        assert.deepEqual(plate, local)
        assert.equal(result.kind, expected)
      } finally {
        await executor.close()
      }
    }
  })

  test('unselected geometry and repeated instances cannot hide behind a tiny selection', async () => {
    const source = await openSource()
    const mesh = await realMesh(source)
    assert.equal(mesh.geometries.length, 2)
    assert.equal(mesh.instances.length, 3)
    assert.equal(
      mesh.instances[1]!.geometryIndex,
      mesh.instances[2]!.geometryIndex,
    )
    assert.notEqual(
      mesh.instances[1]!.platePositionsMm,
      mesh.instances[2]!.platePositionsMm,
    )
    const before = JSON.stringify(mesh)
    // 8,192 bytes admits the single triangle above, but cannot
    // hold this reader's two geometries, three placements and planned copies.
    const executor = createSelectedFaceExecutor({
      workerURL,
      limits: { maxLogicalBytes: 8_192 },
    })
    try {
      const result = await executor.run(input(source, mesh))
      assert.equal(result.kind === 'refused' && result.code, 'limit-exceeded')
      assert.equal(JSON.stringify(mesh), before)
    } finally {
      await executor.close()
    }
  })

  test('direct instance: literal normal, tilt and centre; model untouched', async () => {
    const source = await openSource()
    const mesh = await realMesh(source)
    const before = JSON.stringify(mesh)
    assert.deepEqual(
      mesh.instances[0]!.platePositionsMm,
      [50, 50, 0, 53, 50, 0, 50, 53, 0],
    )
    const executor = createSelectedFaceExecutor({ workerURL })
    const signal = new AbortController().signal
    const result = await executor.run(input(source, mesh), signal)
    assert.deepEqual(result, {
      kind: 'ok',
      binding: {
        protocol: 'selected-face-v1',
        jobId: '1',
        contextGeneration: 7,
        selection: selection(),
      },
      normal: [0, 0, 1],
      tilt: 'flat',
      centre: [51, 51, 0],
    })
    assert.equal(Object.isFrozen(result), true)
    assert.equal(JSON.stringify(mesh), before)
    assert.equal(getEventListeners(signal, 'abort').length, 0)
    await executor.close()
  })

  test('rotated component instance keeps winding through the transform', async () => {
    const source = await openSource()
    const mesh = await realMesh(source)
    const executor = createSelectedFaceExecutor({ workerURL })
    for (const componentIndex of [0, 1]) {
      const result = await executor.run(
        input(source, mesh, {
          selection: selection({ instanceKey: componentKey(componentIndex) }),
        }),
      )
      assert.equal(result.kind, 'ok')
      if (result.kind !== 'ok') return
      // Local (0,-1,0) rotated 90° about z; centroid (1,0,1) -> (10,23,1).
      assert.deepEqual(result.normal, [1, 0, 0])
      assert.equal(result.tilt, 'side')
      assert.deepEqual(result.centre, [10, 23, 1])
      assert.equal(
        result.binding.selection.instanceKey.component.kind,
        'component',
      )
    }
    await executor.close()
  })

  test('identity and context mismatches refuse stale-selection without launch', async () => {
    const source = await openSource()
    const mesh = await realMesh(source)
    await resetMark('marker')
    const executor = createSelectedFaceExecutor({ workerURL: fixtures.marker! })
    const cases: SelectedFaceInput[] = [
      input(source, mesh, {
        selection: selection({ instanceKey: componentKey(2) }),
      }),
      input(source, mesh, {
        selection: selection({
          instanceKey: { ...DIRECT, root: { ...DIRECT.root, occurrence: 1 } },
        }),
      }),
      input(source, mesh, {
        selection: selection({
          instanceKey: { ...DIRECT, root: { ...DIRECT.root, objectId: '7' } },
        }),
      }),
      input(source, mesh, {
        selection: selection({
          instanceKey: { ...componentKey(0), component: { kind: 'direct' } },
        }),
      }),
      input(source, mesh, {
        selection: selection({
          instanceKey: {
            ...componentKey(0),
            component: {
              kind: 'component',
              componentIndex: 0,
              partKey: PART,
              objectId: '5',
            },
          },
        }),
      }),
      input(source, mesh, {
        selection: selection({ sourceSHA: 'b'.repeat(64) }),
      }),
      input(source, mesh, {
        selection: selection({ versionId: 'version-43' }),
      }),
      input(source, mesh, { selection: selection({ plate: 2 }) }),
      input(source, mesh, { selection: selection({ triangleIndex: 1 }) }),
      input(source, mesh, { selection: selection({ triangleIndex: -1 }) }),
      input(source, mesh, { isCurrent: () => false }),
      input(source, mesh, {
        selection: {
          ...selection(),
          extra: true,
        } as unknown as SelectedFaceSelection,
      }),
    ]
    for (const item of cases) {
      const result = await executor.run(item)
      assert.equal(result.kind, 'refused')
      if (result.kind === 'refused') {
        assert.equal(result.code, 'stale-selection')
        assert.equal(
          result.reason,
          'A seleção não corresponde ao arquivo analisado.',
        )
      }
    }
    const long = await executor.run(
      input(source, mesh, {
        selection: selection({ versionId: 'v'.repeat(1025) }),
      }),
    )
    assert.equal(long.kind === 'refused' && long.code, 'limit-exceeded')
    assert.equal(await exists(markPath('marker')), false)
    await executor.close()
  })

  test('source facts mismatch and a closed token refuse without launch', async () => {
    const source = await openSource()
    const mesh = await realMesh(source)
    await resetMark('marker')
    const executor = createSelectedFaceExecutor({ workerURL: fixtures.marker! })
    const foreign = Object.freeze({ ...mesh, sourceSHA: 'c'.repeat(64) })
    const changed = await executor.run(
      input(source, foreign, {
        selection: selection({ sourceSHA: 'c'.repeat(64) }),
      }),
    )
    assert.equal(changed.kind === 'refused' && changed.code, 'source-changed')
    await disposeVerifiedSource(source)
    const closed = await executor.run(input(source, mesh))
    assert.equal(
      closed.kind === 'refused' && closed.code,
      'analysis-unavailable',
    )
    assert.equal(await exists(markPath('marker')), false)
    await executor.close()
  })

  test('tampered snapshot after a worker success refuses source-changed', async () => {
    const snapshotFds = async (): Promise<Set<string>> => {
      const out = new Set<string>()
      for (const fd of await readdir('/proc/self/fd')) {
        const target = await readlink(`/proc/self/fd/${fd}`).catch(() => '')
        if (target.startsWith(join(root, 'snapshots'))) out.add(fd)
      }
      return out
    }
    const earlier = await snapshotFds()
    const source = await openSource()
    const mesh = await realMesh(source)
    // Flip one byte of this test's own private snapshot through its open handle.
    let tampered = false
    for (const fd of await snapshotFds()) {
      if (earlier.has(fd)) continue
      const target = await readlink(`/proc/self/fd/${fd}`).catch(() => '')
      if (!target.startsWith(join(root, 'snapshots'))) continue
      const handle = await open(`/proc/self/fd/${fd}`, 'r+')
      const byte = Buffer.alloc(1)
      await handle.read(byte, 0, 1, 0)
      byte[0] = byte[0]! ^ 0xff
      await handle.write(byte, 0, 1, 0)
      await handle.close()
      tampered = true
    }
    assert.equal(tampered, true)
    const executor = createSelectedFaceExecutor({ workerURL })
    const result = await executor.run(input(source, mesh))
    assert.equal(result.kind === 'refused' && result.code, 'source-changed')
    await executor.close()
  })
})

describe('literal geometry through the real worker', () => {
  let source: VerifiedSource
  before(async () => {
    source = await openSource()
  })
  const run = async (
    positions: number[],
    indices: number[],
    url: URL = workerURL,
    triangleIndex = 0,
  ) => {
    const executor = createSelectedFaceExecutor({ workerURL: url })
    try {
      return await executor.run(
        input(source, syntheticMesh(positions, indices), {
          selection: selection({ triangleIndex }),
        }),
      )
    } finally {
      await executor.close()
    }
  }

  test('one triangle and the same triangle twice', async () => {
    const ONE = [0, 0, 0, 3, 0, 0, 0, 3, 0]
    for (const indices of [
      [0, 1, 2],
      [0, 1, 2, 0, 1, 2],
    ]) {
      const result = await run(ONE, indices)
      assert.equal(result.kind, 'ok')
      if (result.kind !== 'ok') return
      assert.deepEqual(
        [result.normal, result.tilt, result.centre],
        [[0, 0, 1], 'flat', [1, 1, 0]],
      )
    }
  })

  test('reversed winding flips the normal', async () => {
    const result = await run([0, 0, 0, 3, 0, 0, 0, 3, 0], [0, 2, 1])
    assert.equal(
      result.kind === 'ok' && JSON.stringify(result.normal),
      '[0,0,-1]',
    )
  })

  test('10,000 disjoint triangles run; the 10,001st refuses before launch', async () => {
    const positions = triangles(10_000, (k) => [
      4 * k,
      0,
      0,
      4 * k + 1,
      0,
      0,
      4 * k,
      1,
      0,
    ])
    const indices = Array.from({ length: 30_000 }, (_, i) => i)
    const result = await run(positions, indices, workerURL, 9_999)
    assert.equal(result.kind, 'ok')
    if (result.kind === 'ok')
      assert.deepEqual(result.centre, [(3 * 39_996 + 1) / 3, 1 / 3, 0])
    await resetMark('marker')
    const over = await run(
      [...positions, 40_000, 0, 0, 40_001, 0, 0, 40_000, 1, 0],
      [...indices, 30_000, 30_001, 30_002],
      fixtures.marker,
    )
    assert.equal(over.kind === 'refused' && over.code, 'limit-exceeded')
    assert.equal(await exists(markPath('marker')), false)
  })

  test('577 copies run; 578 copies refuse on edge incidence before launch', async () => {
    const ONE = [0, 0, 0, 3, 0, 0, 0, 3, 0]
    const ok = await run(
      ONE,
      triangles(577, () => [0, 1, 2]),
    )
    assert.equal(ok.kind, 'ok')
    await resetMark('marker')
    const over = await run(
      ONE,
      triangles(578, () => [0, 1, 2]),
      fixtures.marker,
    )
    assert.equal(over.kind === 'refused' && over.code, 'limit-exceeded')
    assert.equal(await exists(markPath('marker')), false)
  })

  test('collinear and non-finite geometry refuse before launch', async () => {
    await resetMark('marker')
    const flat = await run(
      [0, 0, 0, 1, 0, 0, 2, 0, 0],
      [0, 1, 2],
      fixtures.marker,
    )
    assert.equal(flat.kind === 'refused' && flat.code, 'degenerate-geometry')
    const nan = await run(
      [0, 0, 0, 3, 0, 0, Number.NaN, 3, 0],
      [0, 1, 2],
      fixtures.marker,
    )
    assert.equal(nan.kind === 'refused' && nan.code, 'non-finite-number')
    const unused = await run(
      [0, 0, 0, 3, 0, 0, 0, 3, 0, Infinity, 0, 0],
      [0, 1, 2],
      fixtures.marker,
    )
    assert.equal(unused.kind === 'refused' && unused.code, 'non-finite-number')
    const range = await run(
      [0, 0, 0, 3, 0, 0, 0, 3, 0],
      [0, 1, 3],
      fixtures.marker,
    )
    assert.equal(range.kind === 'refused' && range.code, 'degenerate-geometry')
    assert.equal(await exists(markPath('marker')), false)
  })

  test('L-shaped face whose centre lies outside every member gives null', async () => {
    // Area 19; weighted centre (54.5/19, 54.5/19) is outside the L.
    const positions = [
      0, 0, 0, 10, 0, 0, 10, 1, 0, 1, 1, 0, 1, 10, 0, 0, 10, 0, 0, 1, 0,
    ]
    const indices = [0, 1, 2, 0, 2, 3, 0, 3, 6, 6, 3, 4, 6, 4, 5]
    const result = await run(positions, indices)
    assert.equal(result.kind, 'ok')
    if (result.kind === 'ok') {
      assert.deepEqual(result.normal, [0, 0, 1])
      assert.equal(result.centre, null)
    }
  })
})

// ---------------------------------------------------------------- lifecycle

describe('worker lifecycle', () => {
  let source: VerifiedSource
  let mesh: BoundLibraryMesh
  before(async () => {
    source = await openSource()
    mesh = syntheticMesh([0, 0, 0, 3, 0, 0, 0, 3, 0], [0, 1, 2])
  })

  test('already aborted signal: cancelled, no launch', async () => {
    await resetMark('marker')
    const executor = createSelectedFaceExecutor({ workerURL: fixtures.marker! })
    const controller = new AbortController()
    controller.abort()
    const result = await executor.run(input(source, mesh), controller.signal)
    assert.deepEqual(result, {
      kind: 'refused',
      code: 'cancelled',
      reason: 'Análise cancelada.',
    })
    assert.equal(await exists(markPath('marker')), false)
    await executor.close()
  })

  test('abort while looping terminates; second job refused until exit', async () => {
    await resetMark('loop')
    const executor = createSelectedFaceExecutor({ workerURL: fixtures.loop! })
    const controller = new AbortController()
    const first = executor.run(input(source, mesh), controller.signal)
    while (!(await exists(markPath('loop')))) await sleep(10)
    const second = await executor.run(input(source, mesh))
    assert.equal(
      second.kind === 'refused' && second.code,
      'analysis-unavailable',
    )
    controller.abort()
    // Still terminating: admission stays closed.
    const during = await executor.run(input(source, mesh))
    assert.equal(
      during.kind === 'refused' && during.code,
      'analysis-unavailable',
    )
    const result = await first
    assert.equal(result.kind === 'refused' && result.code, 'cancelled')
    await assertStopped('loop')
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
    // Admitted again after exit (and cancelled again).
    await resetMark('loop')
    const again = new AbortController()
    const next = executor.run(input(source, mesh), again.signal)
    while (!(await exists(markPath('loop')))) await sleep(10)
    again.abort()
    assert.equal(
      (await next).kind === 'refused' &&
        ((await next) as { code: string }).code,
      'cancelled',
    )
    await assertStopped('loop')
    await executor.close()
  })

  test('looping worker past the deadline is terminated as limit-exceeded', async () => {
    await resetMark('loop')
    const executor = createSelectedFaceExecutor({ workerURL: fixtures.loop! })
    const started = performance.now()
    const result = await executor.run(input(source, mesh))
    const elapsed = performance.now() - started
    assert.equal(result.kind === 'refused' && result.code, 'limit-exceeded')
    assert.ok(elapsed >= 990, `elapsed ${elapsed}`)
    await assertStopped('loop')
    await executor.close()
  })

  test('never replying, throwing and exiting without reply', async () => {
    const expectations: [string, string][] = [
      ['idle', 'limit-exceeded'],
      ['throws', 'analysis-unavailable'],
      ['exit', 'analysis-unavailable'],
      ['wrongJob', 'analysis-unavailable'],
      ['wrongGeneration', 'analysis-unavailable'],
      ['extraField', 'analysis-unavailable'],
    ]
    for (const [name, code] of expectations) {
      const executor = createSelectedFaceExecutor({
        workerURL: fixtures[name]!,
      })
      const signal = new AbortController().signal
      const result = await executor.run(input(source, mesh), signal)
      assert.equal(result.kind, 'refused', name)
      if (result.kind === 'refused') {
        assert.equal(result.code, code, name)
        assert.doesNotMatch(result.reason, /private|stack|999999/)
      }
      assert.equal(getEventListeners(signal, 'abort').length, 0)
      // The slot was released after exit: the next job is admitted.
      const next = await executor.run(input(source, mesh), signal)
      assert.equal(
        next.kind === 'refused' && next.code,
        code,
        `${name} re-admission`,
      )
      await executor.close()
    }
  })

  test('valid reply passes the transfer and binding checks', async () => {
    await resetMark('slowEcho')
    const executor = createSelectedFaceExecutor({
      workerURL: fixtures.slowEcho!,
    })
    const before = JSON.stringify(mesh)
    const result = await executor.run(input(source, mesh))
    assert.equal(result.kind, 'ok')
    assert.equal(
      await readFile(markPath('slowEcho'), 'utf8'),
      '[true,9,true,3]',
    )
    assert.equal(JSON.stringify(mesh), before)
    assert.equal(mesh.instances[0]!.platePositionsMm.length, 9)
    await executor.close()
  })

  test('reply observed after the deadline is limit-exceeded', async () => {
    let late = 0
    const executor = createSelectedFaceExecutor({
      workerURL: fixtures.slowEcho!,
      now: () => performance.now() + late,
    })
    setTimeout(() => {
      late = 5_000
    }, 100)
    const result = await executor.run(input(source, mesh))
    assert.equal(result.kind === 'refused' && result.code, 'limit-exceeded')
    await executor.close()
  })

  test('context change while the worker runs is stale-selection', async () => {
    let current = true
    const executor = createSelectedFaceExecutor({
      workerURL: fixtures.slowEcho!,
    })
    setTimeout(() => {
      current = false
    }, 100)
    const result = await executor.run(
      input(source, mesh, { isCurrent: () => current }),
    )
    assert.equal(result.kind === 'refused' && result.code, 'stale-selection')
    await executor.close()
  })

  test('close cancels the active job and stops admission', async () => {
    await resetMark('loop')
    const executor = createSelectedFaceExecutor({ workerURL: fixtures.loop! })
    const first = executor.run(input(source, mesh))
    while (!(await exists(markPath('loop')))) await sleep(10)
    await executor.close()
    const result = await first
    assert.equal(result.kind === 'refused' && result.code, 'cancelled')
    await assertStopped('loop')
    const after = await executor.run(input(source, mesh))
    assert.equal(after.kind === 'refused' && after.code, 'analysis-unavailable')
  })

  test('missing worker asset or no packaged boundary is analysis-unavailable', async () => {
    for (const url of [
      null,
      pathToFileURL(join(root, 'fixtures/absent.mjs')),
    ]) {
      const executor = createSelectedFaceExecutor({ workerURL: url })
      const result = await executor.run(input(source, mesh))
      assert.equal(
        result.kind === 'refused' && result.code,
        'analysis-unavailable',
      )
      await executor.close()
    }
  })
})
