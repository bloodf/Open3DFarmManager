// Selected-face analysis route: requests go through the real libraryRoutes boundary
// (method, origin, session, rate limit, UUID and farm scoping) into the real
// verified-source constructor and the real source-bound mesh reader. Auth and
// the version store are in-memory stand-ins; the blob store is the real file
// store over a task-owned directory. Fixtures are original hand-written
// stored-ZIP 3MF files built in-test; expected geometry is literal.

import { createHash } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

type FsPromises = typeof import('node:fs/promises')
type SourceModule =
  typeof import('../../apps/farm/server/utils/library/organizer-source.ts')
type MeshModule =
  typeof import('../../apps/farm/server/utils/library/organizer-mesh.ts')

const hooks = vi.hoisted(() => ({
  handles: [] as FileHandle[],
  wrap: null as null | ((handle: FileHandle, flags: string) => void),
  meshOptions: [] as unknown[],
  disposals: 0,
  events: [] as string[],
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<FsPromises>()
  return {
    ...actual,
    open: (async (...args: Parameters<FsPromises['open']>) => {
      const handle = await actual.open(...args)
      hooks.handles.push(handle)
      hooks.wrap?.(handle, String(args[1] ?? 'r'))
      return handle
    }) as FsPromises['open'],
  }
})
// Passthrough spies; the registry and every other export stay the real ones.
vi.mock(
  '../../apps/farm/server/utils/library/organizer-source.ts',
  async (importOriginal) => {
    const actual = await importOriginal<SourceModule>()
    return {
      ...actual,
      disposeVerifiedSource: async (
        ...args: Parameters<SourceModule['disposeVerifiedSource']>
      ) => {
        hooks.events.push('dispose:start')
        try {
          await actual.disposeVerifiedSource(...args)
        } finally {
          hooks.disposals++
          hooks.events.push('dispose:end')
        }
      },
    }
  },
)
vi.mock(
  '../../apps/farm/server/utils/library/organizer-mesh.ts',
  async (importOriginal) => {
    const actual = await importOriginal<MeshModule>()
    return {
      ...actual,
      readVerifiedLibraryMesh: (
        ...args: Parameters<MeshModule['readVerifiedLibraryMesh']>
      ) => {
        hooks.meshOptions.push(args[2])
        return actual.readVerifiedLibraryMesh(...args)
      },
    }
  },
)
vi.mock('../../apps/farm/server/services/authenticated-session.ts', () => ({
  authResponse: (event: { res: { headers: Headers } }) => {
    event.res.headers.set('Cache-Control', 'no-store')
    event.res.headers.set('Pragma', 'no-cache')
  },
  authenticatedSession: vi.fn(),
  sealedSessionRecordId: async (event: { req: Request }) => {
    const id = /session=(\w+)/.exec(event.req.headers.get('cookie') ?? '')?.[1]
    if (!id) throw Object.assign(new Error('Entre novamente.'), { status: 401 })
    return id
  },
}))

type ExecutorModule =
  typeof import('../../apps/farm/server/utils/library/selected-face-executor.ts')
const executor = vi.hoisted(() => ({
  run: vi.fn<ExecutorModule['analyzeSelectedFace']>(),
}))
vi.mock(
  '../../apps/farm/server/utils/library/selected-face-executor.ts',
  () => ({
    analyzeSelectedFace: executor.run,
  }),
)

const fs = await vi.importActual<FsPromises>('node:fs/promises')
const { createBlobStore } =
  await import('../../apps/farm/server/utils/library/blob-store.ts')
const { libraryRoutes } =
  await import('../../apps/farm/server/utils/library/routes.ts')
const { serializeSelectedFaceAnalysis, resolveSelectedFace } =
  await import('../../apps/farm/server/utils/library/selected-face-analysis-route.ts')
const { verifiedSourceFacts } =
  await import('../../apps/farm/server/utils/library/organizer-source.ts')
const { parseSelectedFaceAnalysisResponse } =
  await import('../../packages/shared/src/print-file/library-selected-face-analysis.ts')
type LibraryRuntime =
  import('../../apps/farm/server/utils/library/routes.ts').LibraryRuntime
type LibraryStore =
  import('../../apps/farm/server/utils/library/routes.ts').LibraryStore
type LibraryVersion =
  import('../../apps/farm/server/utils/library/store.ts').LibraryVersion
type AuthRuntime =
  import('../../apps/farm/server/utils/auth/runtime.ts').AuthRuntime
type BlobStore =
  import('../../apps/farm/server/utils/library/blob-store.ts').BlobStore
const farmA = '11111111-1111-4111-8111-111111111111'
const farmB = '22222222-2222-4222-8222-222222222222'
const itemId = '44444444-4444-4444-8444-444444444444'
const origin = 'https://farm.test'

const roles: Record<string, Record<string, string>> = {
  owner: { [farmA]: 'owner' },
  viewer: { [farmA]: 'viewer' },
  outsider: { [farmB]: 'owner' },
}

function storedZip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [path, content] of Object.entries(files)) {
    const data = Buffer.from(content, 'utf8')
    const name = Buffer.from(path, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt32LE(crc, 16)
    header.writeUInt32LE(data.length, 20)
    header.writeUInt32LE(data.length, 24)
    header.writeUInt16LE(name.length, 28)
    header.writeUInt32LE(offset, 42)
    central.push(header, name)
    parts.push(local, name, data)
    offset += 30 + name.length + data.length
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

const CORE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02'
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const MODEL_REL = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel'
const DECL = '<?xml version="1.0" encoding="UTF-8"?>\n'

function model(resources: string, items: string): Buffer {
  return storedZip({
    '_rels/.rels': `${DECL}<Relationships xmlns="${RELS}"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="${MODEL_REL}"/></Relationships>`,
    '3D/3dmodel.model': `${DECL}<model unit="millimeter" xml:lang="en-US" xmlns="${CORE}"><resources>${resources}</resources><build>${items}</build></model>`,
    'Metadata/project_settings.config': JSON.stringify({
      printable_area: ['0x0', '100x0', '100x100', '0x100'],
      print_sequence: 'by layer',
      enable_prime_tower: '0',
    }),
  })
}

const TRIANGLE =
  '<vertices><vertex x="0" y="0" z="0"/><vertex x="3" y="0" z="0"/><vertex x="0" y="3" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles>'
const item = (id: number, transform: string) =>
  `<item objectid="${id}" transform="${transform}"/>`
const IDENTITY_AT = (x: number, y: number, z: number) =>
  `1 0 0 0 1 0 0 0 1 ${x} ${y} ${z}`

function original(): Buffer {
  return model(
    `<object id="5" type="model"><mesh>${TRIANGLE}</mesh></object>` +
      `<object id="7" type="model"><mesh>${TRIANGLE}</mesh></object>` +
      '<object id="20" type="model"><components><component objectid="7"/><component objectid="7" transform="1 0 0 0 1 0 0 0 1 4 6 0"/></components></object>',
    item(5, IDENTITY_AT(0, 0, 0)) + item(20, IDENTITY_AT(10, 20, 0)),
  )
}
const sha = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')

const PART = '3d/3dmodel.model'
class FakeStore {
  versions: (LibraryVersion & { farmId: string })[] = []
  calls = 0
  /** Applied to the row on the n-th read (1-based), simulating a change. */
  onRead: null | ((call: number, version: LibraryVersion) => LibraryVersion) =
    null
  revokeOnRead: number | null = null
  readWait: null | (() => Promise<void>) = null
  getVersion: LibraryStore['getVersion'] = async (input) => {
    this.calls++
    if (this.readWait) await this.readWait()
    if (
      this.revokeOnRead === this.calls ||
      !roles[input.sessionRecordId]?.[input.farmId]
    )
      return { ok: false, reason: 'forbidden' }
    const found = this.versions.find(
      (v) =>
        v.id === input.versionId &&
        v.farmId === input.farmId &&
        v.deletedAt === null,
    )
    if (!found) return { ok: false, reason: 'not-found' }
    const { farmId: _farmId, ...row } = found
    hooks.events.push('store:' + this.calls)
    const version = this.onRead ? this.onRead(this.calls, row) : row
    return {
      ok: true,
      version,
      item: { id: itemId, title: 'Caixa', tags: [] } as never,
    }
  }
}

let n = 0
function addVersion(
  store: FakeStore,
  bytes: Uint8Array,
  patch: Partial<LibraryVersion> & { farmId?: string } = {},
) {
  const id = `55555555-5555-4555-8555-${String(++n).padStart(12, '0')}`
  store.versions.push({
    id,
    itemId,
    versionNumber: 1,
    sha256: sha(bytes),
    sizeBytes: bytes.byteLength,
    storageLocation: 'server',
    agentId: null,
    originalName: 'caixa.3mf',
    kind: '3mf',
    plateCount: 1,
    metadata: {} as LibraryVersion['metadata'],
    hasThumbnail: false,
    notes: '',
    uploadedBy: 'owner',
    createdAt: 1,
    deletedAt: null,
    purgedAt: null,
    farmId: farmA,
    ...patch,
  })
  return id
}

let root = ''
let snapshots = ''
let originalTmp: string | undefined
let realBlobs: BlobStore
let store: FakeStore
let reads: number
let readGate: Promise<void> | null
let readFailure: Error | null
let readRedirect: string | null
let runtime: LibraryRuntime
const consumeLimit = vi.fn(async () => true)
const auth = {
  origin,
  idleTimeoutMs: 100,
  credentials: { consumeLimit },
} as unknown as AuthRuntime

beforeEach(async () => {
  hooks.handles.length = 0
  hooks.wrap = null
  hooks.meshOptions.length = 0
  hooks.disposals = 0
  hooks.events.length = 0
  executor.run.mockReset()
  executor.run.mockImplementation(async (input) => {
    hooks.events.push('executor')
    expect(verifiedSourceFacts(input.source)).toMatchObject({
      versionId: input.selection.versionId,
      sha256: input.selection.sourceSHA,
    })
    expect(input.mesh.binding).toBe('verified-source')
    expect(input.isCurrent(input.contextGeneration)).toBe(true)
    return candidate(input)
  })
  consumeLimit.mockClear()
  consumeLimit.mockImplementation(async () => true)
  root = await fs.mkdtemp(join(tmpdir(), 'selected-face-route-'))
  snapshots = join(root, 'snapshots')
  await fs.mkdir(snapshots)
  originalTmp = process.env.TMPDIR
  // os.tmpdir() reads TMPDIR on each call: snapshots land in this test dir.
  process.env.TMPDIR = snapshots
  realBlobs = await createBlobStore(join(root, 'blobs'))
  store = new FakeStore()
  reads = 0
  readGate = null
  readFailure = null
  readRedirect = null
  runtime = {
    store: store as unknown as LibraryStore,
    blobs: {
      put: (...args) => realBlobs.put(...args),
      remove: (...args) => realBlobs.remove(...args),
      read: async (sha256) => {
        reads++
        if (readGate) await readGate
        if (readFailure) throw readFailure
        return realBlobs.read(readRedirect ?? sha256)
      },
    },
  }
})

afterEach(async () => {
  process.env.TMPDIR = originalTmp
  if (originalTmp === undefined) delete process.env.TMPDIR
  // Every snapshot handle is closed and no snapshot pathname remains.
  expect(hooks.handles.every((h) => h.fd === -1)).toBe(true)
  const left = await fs.readdir(snapshots)
  for (const name of left) {
    await fs.unlink(join(snapshots, name, 'snapshot')).catch(() => {})
    await fs.rmdir(join(snapshots, name)).catch(() => {})
  }
  for (const { sha256 } of await realBlobs.list())
    await realBlobs.remove(sha256)
  await fs.rm(root, { recursive: true })
  expect(left).toEqual([])
})

async function stored(bytes: Buffer) {
  async function* one() {
    yield bytes
  }
  await realBlobs.put(one(), { maxBytes: 8 * 1024 * 1024 })
}

function request(
  versionId: string,
  options: {
    body?: unknown
    raw?: string | ReadableStream<Uint8Array>
    method?: string
    session?: string | null
    farmId?: string
    origin?: string | null
    contentType?: string
    headers?: Record<string, string>
    signal?: AbortSignal
    sha256?: string
  } = {},
) {
  const method = options.method ?? 'POST'
  const headers = new Headers(options.headers)
  if (options.session !== null)
    headers.set('cookie', `session=${options.session ?? 'owner'}`)
  if (options.origin !== null) headers.set('origin', options.origin ?? origin)
  headers.set('content-type', options.contentType ?? 'application/json')
  const farmId = options.farmId ?? farmA
  return new Request(
    `${origin}/api/farms/${farmId}/library/versions/${versionId}/selected-face-analysis`,
    {
      method,
      headers,
      ...(method === 'GET'
        ? {}
        : {
            body:
              options.raw ??
              JSON.stringify(options.body ?? body(options.sha256 ?? '')),
            duplex: 'half',
          }),
      ...(options.signal ? { signal: options.signal } : {}),
    } as RequestInit,
  )
}

async function call(req: Request, versionId: string) {
  const farmId = new URL(req.url).pathname.split('/')[3] ?? ''
  const event = {
    req,
    res: { headers: new Headers(), status: undefined as number | undefined },
  } as unknown as Parameters<typeof libraryRoutes>[0]
  try {
    const out = await libraryRoutes(
      event,
      'selected-face-analysis',
      { farmId, versionId },
      { auth, runtime },
    )
    const response = out as Response
    const text = await response.text()
    return {
      status: response.status,
      body: JSON.parse(text) as unknown,
      text,
      headers: response.headers,
    }
  } catch (error) {
    const e = error as { status?: number; message?: string }
    return {
      status: e.status ?? 500,
      body: { message: e.message } as unknown,
      text: '',
      headers: event.res.headers,
    }
  }
}

/** Stores the original and registers its live row; returns id and digest. */
async function live(bytes = original(), patch: Partial<LibraryVersion> = {}) {
  await stored(bytes)
  const id = addVersion(store, bytes, patch)
  return { id, sha256: sha(bytes) }
}

const directKey = {
  root: { buildIndex: 0, objectId: '5', occurrence: 0 },
  rootPartKey: PART,
  component: { kind: 'direct' as const },
}
const componentKey = {
  root: { buildIndex: 1, objectId: '20', occurrence: 0 },
  rootPartKey: PART,
  component: {
    kind: 'component' as const,
    componentIndex: 0,
    partKey: PART,
    objectId: '7',
  },
}
function body(
  sha256: string,
  instanceKey = directKey as import('../../packages/shared/src/print-file/3mf-mesh-read-model.ts').LibraryMeshInstanceKey,
) {
  return { sha256, plate: 1, instanceKey, triangleIndex: 0 }
}
function candidate(
  input: Parameters<ExecutorModule['analyzeSelectedFace']>[0],
) {
  return {
    kind: 'ok' as const,
    binding: {
      protocol: 'selected-face-v1' as const,
      jobId: '1',
      contextGeneration: input.contextGeneration,
      selection: input.selection,
    },
    normal: [0, 0, 1] as const,
    tilt: 'flat' as const,
    centre: (input.selection.instanceKey.component.kind === 'direct'
      ? [1, 1, 0]
      : [11, 21, 0]) as readonly [number, number, number],
  }
}
function gate() {
  let release = () => {}
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}
async function until(predicate: () => boolean) {
  for (let i = 0; i < 100 && !predicate(); i++)
    await new Promise((r) => setTimeout(r, 2))
  expect(predicate()).toBe(true)
}

describe('selected-face read through registered dispatch and real source/mesh authority', () => {
  test.each([
    [directKey, [0, 0, 0, 3, 0, 0, 0, 3, 0], [1, 1, 0]],
    [componentKey, [10, 20, 0, 13, 20, 0, 10, 23, 0], [11, 21, 0]],
  ])(
    'publishes original plate-frame facts exactly once for %j',
    async (key, positions, centre) => {
      const { id, sha256 } = await live()
      const res = await call(request(id, { body: body(sha256, key) }), id)
      const selection = {
        sourceSHA: sha256,
        versionId: id,
        plate: 1,
        instanceKey: key,
        triangleIndex: 0,
      }
      expect(res.status).toBe(200)
      expect(res.body).toEqual({
        ok: true,
        profile: 'library-selected-face-analysis-v1',
        units: 'mm',
        selection,
        normal: [0, 0, 1],
        tilt: 'flat',
        centre,
      })
      expect(parseSelectedFaceAnalysisResponse(res.body, selection)).toEqual(
        res.body,
      )
      const input = executor.run.mock.calls[0]![0]
      const instance = input.mesh.instances.find(
        (i) => JSON.stringify(i.key) === JSON.stringify(key),
      )!
      expect(instance.platePositionsMm).toEqual(positions)
      expect(input.mesh.geometries[instance.geometryIndex]!.indices).toEqual([
        0, 1, 2,
      ])
      expect(() => verifiedSourceFacts(input.source)).toThrow()
      expect(hooks.events).toEqual([
        'store:1',
        'executor',
        'dispose:start',
        'dispose:end',
        'store:2',
      ])
      expect(hooks.meshOptions).toEqual([
        {
          limits: {
            maxParsedVertices: 6144,
            maxTriangles: 2048,
            maxExpandedVertices: 6144,
            maxExpandedTriangles: 2048,
            maxOccurrences: 32,
            maxComponents: 32,
            maxOutputBytes: 1048576,
          },
          signal: expect.any(AbortSignal),
        },
      ])
      expect(res.headers.get('cache-control')).toBe('private, no-store')
      expect(res.headers.get('vary')).toBe('Cookie')
      expect(res.headers.get('content-type')).toBe(
        'application/json; charset=utf-8',
      )
      expect(res.headers.get('referrer-policy')).toBe('no-referrer')
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(consumeLimit).toHaveBeenCalledWith(
        's',
        'library:selected-face-analysis:owner',
      )
      expect(res.text).not.toMatch(
        /snapshot|geometry|positions|jobId|contextGeneration|protocol|area|faceCount/,
      )
      expect(res.text).not.toContain(root)
    },
  )

  test('null centre remains a successful null', async () => {
    executor.run.mockImplementation(async (input) => ({
      ...candidate(input),
      centre: null,
    }))
    const { id, sha256 } = await live()
    expect(
      await call(request(id, { sha256, session: 'viewer' }), id),
    ).toMatchObject({
      status: 200,
      body: { ok: true, centre: null },
    })
  })

  test('duplicate full identity refuses resolution rather than taking the first', async () => {
    const { id, sha256 } = await live()
    await call(request(id, { sha256 }), id)
    const mesh = executor.run.mock.calls[0]![0].mesh
    expect(
      resolveSelectedFace(
        { ...mesh, instances: [mesh.instances[0]!, mesh.instances[0]!] },
        body(sha256),
      ),
    ).toBeNull()
  })
})

describe('untrusted requests fail before store and blob work', () => {
  test('strict fields, indices, strings, union and plate', async () => {
    const { id, sha256 } = await live()
    const valid = body(sha256)
    const bad = [
      ...['positions', 'generation', 'versionId', 'faceKey', 'limits'].map(
        (key) => ({ ...valid, [key]: 1 }),
      ),
      { ...valid, instanceKey: { ...directKey, extra: 1 } },
      {
        ...valid,
        instanceKey: { ...directKey, root: { ...directKey.root, extra: 1 } },
      },
      {
        ...valid,
        instanceKey: {
          ...directKey,
          component: { kind: 'direct', componentIndex: 0 },
        },
      },
      { ...valid, instanceKey: { ...directKey, rootPartKey: 'é'.repeat(513) } },
      { ...valid, instanceKey: { ...directKey, rootPartKey: '' } },
      ...[-1, 0.5, Number.MAX_SAFE_INTEGER + 1].map((triangleIndex) => ({
        ...valid,
        triangleIndex,
      })),
      ...[-1, 0.5, Number.MAX_SAFE_INTEGER + 1].map((occurrence) => ({
        ...valid,
        instanceKey: { ...directKey, root: { ...directKey.root, occurrence } },
      })),
      ...[0, 257, 1.5].map((plate) => ({ ...valid, plate })),
      { ...valid, sha256: sha256.toUpperCase() },
      { ...valid, sha256: 'x' },
      null,
    ]
    for (const invalid of bad) {
      expect(
        (await call(request(id, { raw: JSON.stringify(invalid) }), id)).status,
      ).toBe(400)
    }
    expect((await call(request(id, { raw: '{' }), id)).status).toBe(400)
    expect(
      (await call(request(id, { sha256, contentType: 'text/plain' }), id))
        .status,
    ).toBe(415)
    expect(
      (
        await call(
          request(id, { sha256, headers: { 'content-length': 'x' } }),
          id,
        )
      ).status,
    ).toBe(413)
    expect(
      (await call(request(id, { raw: ' '.repeat(16385) }), id)).status,
    ).toBe(413)
    expect(store.calls).toBe(0)
    expect(reads).toBe(0)
    expect(executor.run).not.toHaveBeenCalled()
  })

  test('stream ceiling is inclusive at 16 KiB', async () => {
    const { id, sha256 } = await live()
    const json = JSON.stringify(body(sha256))
    const exact = json + ' '.repeat(16384 - Buffer.byteLength(json))
    expect((await call(request(id, { raw: exact }), id)).status).toBe(200)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from(exact))
        controller.enqueue(Buffer.from(' '))
        controller.close()
      },
    })
    expect((await call(request(id, { raw: stream }), id)).status).toBe(413)
    expect(reads).toBe(1)
  })

  test('registered method, origin, encoding, UUID, session, rate and concealed access guards', async () => {
    const { id, sha256 } = await live()
    for (const [options, status] of [
      [{ method: 'GET' }, 405],
      [{ origin: 'https://evil.test' }, 403],
      [{ origin: null }, 403],
      [{ headers: { 'content-encoding': 'gzip' } }, 415],
      [{ session: null }, 401],
      [{ session: 'outsider' }, 404],
      [{ farmId: farmB }, 404],
    ] as const) {
      expect((await call(request(id, { sha256, ...options }), id)).status).toBe(
        status,
      )
    }
    expect((await call(request('bad', { sha256 }), 'bad')).status).toBe(400)
    const missing = '99999999-9999-4999-8999-999999999999'
    const foreign = addVersion(store, original(), { farmId: farmB })
    expect((await call(request(missing, { sha256 }), missing)).body).toEqual(
      (await call(request(foreign, { sha256 }), foreign)).body,
    )
    consumeLimit.mockResolvedValueOnce(false)
    expect((await call(request(id, { sha256 }), id)).status).toBe(429)
    expect(reads).toBe(0)
    expect(executor.run).not.toHaveBeenCalled()
  })
})

describe('source and selection binding', () => {
  test.each([
    { ...directKey, root: { ...directKey.root, occurrence: 1 } },
    { ...directKey, rootPartKey: '3d/other.model' },
    { ...directKey, root: { ...directKey.root, buildIndex: 1 } },
    {
      ...componentKey,
      component: { ...componentKey.component, componentIndex: 2 },
    },
    {
      ...componentKey,
      component: { ...componentKey.component, partKey: 'other.model' },
    },
  ])('never rebinds a different instance %j', async (key) => {
    const { id, sha256 } = await live()
    expect(
      await call(request(id, { body: body(sha256, key) }), id),
    ).toMatchObject({
      status: 409,
      body: { ok: false, code: 'stale-selection' },
    })
    expect(executor.run).not.toHaveBeenCalled()
  })

  test('original triangle index and current digest are mandatory', async () => {
    const { id, sha256 } = await live()
    expect(
      await call(
        request(id, { body: { ...body(sha256), triangleIndex: 1 } }),
        id,
      ),
    ).toMatchObject({ status: 409, body: { code: 'stale-selection' } })
    expect(
      await call(request(id, { sha256: '0'.repeat(64) }), id),
    ).toMatchObject({ status: 409, body: { code: 'source-changed' } })
    expect(reads).toBe(1)
    expect(executor.run).not.toHaveBeenCalled()
  })

  test.each(['digest', 'length'])(
    'rejects snapshot %s mismatch',
    async (which) => {
      const { id, sha256 } = await live()
      if (which === 'length') store.versions[0]!.sizeBytes++
      else {
        const other = model(
          '<object id="5"><mesh>' + TRIANGLE + '</mesh></object>',
          item(5, IDENTITY_AT(1, 1, 0)),
        )
        await stored(other)
        readRedirect = sha(other)
        store.versions[0]!.sizeBytes = other.length
      }
      expect(await call(request(id, { sha256 }), id)).toMatchObject({
        status: 409,
        body: { ok: false, code: 'source-changed' },
      })
      expect(executor.run).not.toHaveBeenCalled()
    },
  )

  test.each([
    { sha256: '0'.repeat(64) },
    { sizeBytes: 10 },
    { storageLocation: 'connector' as const },
    { deletedAt: 1 },
    { purgedAt: 1 },
    { kind: 'gcode' as const },
  ])('discards facts after live row changes %j', async (patch) => {
    const { id, sha256 } = await live()
    store.onRead = (call, row) => (call === 2 ? { ...row, ...patch } : row)
    expect(await call(request(id, { sha256 }), id)).toMatchObject({
      status: 409,
      body: { ok: false, code: 'source-changed' },
    })
    expect(hooks.disposals).toBe(1)
  })

  test('late access revocation keeps concealed access error after disposal', async () => {
    const { id, sha256 } = await live()
    store.revokeOnRead = 2
    expect(await call(request(id, { sha256 }), id)).toMatchObject({
      status: 404,
      body: { message: 'Farm indisponível para esta conta.' },
    })
    expect(hooks.disposals).toBe(1)
  })

  test('disposal failure discards candidate and still reauthorizes', async () => {
    const { id, sha256 } = await live()
    hooks.wrap = (handle, flags) => {
      if (flags !== 'r') return
      const close = handle.close.bind(handle)
      handle.close = async () => {
        await close()
        throw new Error('private disposal detail')
      }
    }
    expect(await call(request(id, { sha256 }), id)).toMatchObject({
      status: 503,
      body: { code: 'storage-unavailable' },
    })
    expect(store.calls).toBe(2)
    expect(hooks.disposals).toBe(1)
  })
})

describe('lifetime and executor boundary', () => {
  test.each(['blob', 'executor', 'dispose', 'authorization'])(
    'lease remains held during %s await',
    async (stage) => {
      const { id, sha256 } = await live()
      const hold = gate()
      let entered = false
      if (stage === 'blob') readGate = hold.promise
      if (stage === 'executor')
        executor.run.mockImplementation(async (input) => {
          entered = true
          await hold.promise
          return candidate(input)
        })
      if (stage === 'dispose')
        hooks.wrap = (handle, flags) => {
          if (flags !== 'r') return
          const close = handle.close.bind(handle)
          handle.close = async () => {
            entered = true
            await hold.promise
            await close()
          }
        }
      if (stage === 'authorization')
        store.readWait = async () => {
          if (store.calls === 2) {
            entered = true
            await hold.promise
          }
        }
      const first = call(request(id, { sha256 }), id)
      try {
        await until(() => (stage === 'blob' ? reads === 1 : entered))
        const count = reads
        expect(await call(request(id, { sha256 }), id)).toMatchObject({
          status: 429,
        })
        expect(reads).toBe(count)
      } finally {
        hold.release()
      }
      expect((await first).status).toBe(200)
      expect((await call(request(id, { sha256 }), id)).status).toBe(200)
    },
  )

  test('late candidate after abort cannot publish; source and generation expire', async () => {
    const { id, sha256 } = await live()
    const hold = gate()
    const controller = new AbortController()
    executor.run.mockImplementation(async (input, signal) => {
      await hold.promise
      expect(signal?.aborted).toBe(true)
      expect(input.isCurrent(input.contextGeneration)).toBe(false)
      return candidate(input)
    })
    const work = call(request(id, { sha256, signal: controller.signal }), id)
    await until(() => executor.run.mock.calls.length === 1)
    controller.abort()
    hold.release()
    expect(await work).toMatchObject({
      status: 408,
      body: { ok: false, code: 'cancelled' },
    })
    expect(hooks.disposals).toBe(1)
    expect(
      executor.run.mock.calls[0]![0].isCurrent(
        executor.run.mock.calls[0]![0].contextGeneration,
      ),
    ).toBe(false)
  })

  test.each(['blob', 'executor', 'authorization'])(
    'monotonic deadline discards delayed %s completion',
    async (stage) => {
      const { id, sha256 } = await live()
      let clock = 100
      const now = vi.spyOn(performance, 'now').mockImplementation(() => clock)
      if (stage === 'blob') {
        runtime.blobs!.read = async (digest) => {
          reads++
          clock = 5101
          return realBlobs.read(digest)
        }
      } else if (stage === 'executor') {
        executor.run.mockImplementation(async (input) => {
          clock = 5101
          return candidate(input)
        })
      } else
        store.onRead = (n, row) => {
          if (n === 2) clock = 5101
          return row
        }
      try {
        expect(await call(request(id, { sha256 }), id)).toMatchObject({
          status: 422,
          body: { ok: false, code: 'limit-exceeded' },
        })
      } finally {
        now.mockRestore()
      }
      expect(hooks.disposals).toBe(1)
    },
  )

  test('deadline timer aborts executor and waits for settlement', async () => {
    const { id, sha256 } = await live()
    const hold = gate()
    const realSetTimeout = globalThis.setTimeout
    let expire: (() => void) | undefined
    let clock = 100
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const timer = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation((handler, delay, ...args) => {
        if (delay === 5000 && typeof handler === 'function')
          expire = () => handler(...args)
        return realSetTimeout(handler, delay, ...args)
      })
    executor.run.mockImplementation(async (input, signal) => {
      await hold.promise
      expect(signal?.aborted).toBe(true)
      return candidate(input)
    })
    const work = call(request(id, { sha256 }), id)
    try {
      await until(() => executor.run.mock.calls.length === 1)
      clock = 5101
      expect(expire).toBeTypeOf('function')
      expire!()
      expect(hooks.disposals).toBe(0)
      hold.release()
      expect(await work).toMatchObject({
        status: 422,
        body: { code: 'limit-exceeded' },
      })
    } finally {
      hold.release()
      timer.mockRestore()
      now.mockRestore()
      await work
    }
  })

  test('actual executor missing packaged asset stays unavailable', async () => {
    const actual = await vi.importActual<ExecutorModule>(
      '../../apps/farm/server/utils/library/selected-face-executor.ts',
    )
    executor.run.mockImplementation(actual.analyzeSelectedFace)
    const { id, sha256 } = await live()
    expect(await call(request(id, { sha256 }), id)).toMatchObject({
      status: 503,
      body: { code: 'analysis-unavailable' },
    })
    expect(hooks.disposals).toBe(1)
  })

  test.each(['busy', 'missing asset', 'worker crash', 'broken slot'])(
    '%s is fixed unavailable without retry',
    async () => {
      const { id, sha256 } = await live()
      executor.run.mockResolvedValue({
        kind: 'refused',
        code: 'analysis-unavailable',
        reason: 'private worker detail',
      })
      expect(await call(request(id, { sha256 }), id)).toMatchObject({
        status: 503,
        body: {
          ok: false,
          code: 'analysis-unavailable',
          reason: 'A análise não está disponível agora.',
        },
      })
      expect(executor.run).toHaveBeenCalledTimes(1)
      expect(hooks.disposals).toBe(1)
    },
  )

  test.each(['binding', 'generation', 'nonfinite', 'extra'])(
    'rejects malformed candidate %s',
    async (kind) => {
      const { id, sha256 } = await live()
      executor.run.mockImplementation(async (input) => {
        const result = candidate(input)
        if (kind === 'binding')
          return {
            ...result,
            binding: {
              ...result.binding,
              selection: { ...input.selection, triangleIndex: 1 },
            },
          }
        if (kind === 'generation')
          return {
            ...result,
            binding: {
              ...result.binding,
              contextGeneration: input.contextGeneration + 1,
            },
          }
        if (kind === 'nonfinite') return { ...result, normal: [0, 0, NaN] }
        return { ...result, binding: { ...result.binding, extra: 1 } }
      })
      expect(await call(request(id, { sha256 }), id)).toMatchObject({
        status: 503,
        body: { ok: false, code: 'analysis-unavailable' },
      })
    },
  )

  test('response overflow cannot leak any partial facts', () => {
    const huge = {
      ok: true as const,
      profile: 'library-selected-face-analysis-v1' as const,
      units: 'mm' as const,
      selection: {
        sourceSHA: 'a'.repeat(64),
        versionId: farmA,
        plate: 1,
        triangleIndex: 0,
        instanceKey: {
          root: { buildIndex: 0, objectId: '\0'.repeat(1024), occurrence: 0 },
          rootPartKey: '\0'.repeat(1024),
          component: {
            kind: 'component' as const,
            componentIndex: 0,
            partKey: '\0'.repeat(1024),
            objectId: '\0'.repeat(1024),
          },
        },
      },
      normal: [0, 0, 1] as const,
      tilt: 'flat' as const,
      centre: [1, 1, 0] as const,
    }
    expect(serializeSelectedFaceAnalysis(huge)).toMatchObject({
      status: 422,
      response: { ok: false, code: 'response-too-large' },
    })
    expect(serializeSelectedFaceAnalysis(huge).json).not.toContain('normal')
  })
})

describe('bounded source preconditions and unavailable storage', () => {
  test.each([
    { storageLocation: 'connector' as const },
    { kind: 'gcode' as const },
    { sizeBytes: 0 },
    { sizeBytes: 512 * 1024 * 1024 + 1 },
    { purgedAt: 1 },
  ])('rejects live row before blob work %j', async (patch) => {
    const { id, sha256 } = await live(original(), patch)
    expect(await call(request(id, { sha256 }), id)).toMatchObject({
      status: 'purgedAt' in patch ? 409 : 422,
      body: { ok: false },
    })
    expect(reads).toBe(0)
    expect(executor.run).not.toHaveBeenCalled()
  })

  test('unconfigured or failed storage returns fixed unavailable without facts', async () => {
    const { id, sha256 } = await live()
    const blobs = runtime.blobs
    delete runtime.blobs
    expect(await call(request(id, { sha256 }), id)).toMatchObject({
      status: 503,
      body: { ok: false, code: 'storage-unavailable' },
    })
    runtime.blobs = blobs!
    readFailure = new Error('private storage location')
    const failed = await call(request(id, { sha256 }), id)
    expect(failed).toMatchObject({
      status: 503,
      body: { ok: false, code: 'storage-unavailable' },
    })
    expect(failed.text).not.toContain('private storage')
    expect(executor.run).not.toHaveBeenCalled()
  })

  test('abort during source copy discards work before extraction', async () => {
    const { id, sha256 } = await live()
    const hold = gate()
    const controller = new AbortController()
    readGate = hold.promise
    const work = call(request(id, { sha256, signal: controller.signal }), id)
    try {
      await until(() => reads === 1)
      controller.abort()
    } finally {
      hold.release()
    }
    expect(await work).toMatchObject({
      status: 408,
      body: { code: 'cancelled' },
    })
    expect(executor.run).not.toHaveBeenCalled()
    readGate = null
    expect((await call(request(id, { sha256 }), id)).status).toBe(200)
  })
})
