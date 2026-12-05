// Mesh preview route: requests go through the real libraryRoutes boundary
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
  rehash: null as null | (() => { ok: false; code: string; reason: string }),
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
      rehashVerifiedSource: async (
        ...args: Parameters<SourceModule['rehashVerifiedSource']>
      ) => {
        hooks.events.push('rehash')
        const real = await actual.rehashVerifiedSource(...args)
        return hooks.rehash ? hooks.rehash() : real
      },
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

const fs = await vi.importActual<FsPromises>('node:fs/promises')
const { createBlobStore } =
  await import('../../apps/farm/server/utils/library/blob-store.ts')
const { libraryRoutes } =
  await import('../../apps/farm/server/utils/library/routes.ts')
const { meshDisplayDTO, serializeMeshDisplay, MESH_PREVIEW_READER_LIMITS } =
  await import('../../apps/farm/server/utils/library/mesh-preview-route.ts')
const { parseMeshDisplayResponse } =
  await import('../../packages/shared/src/print-file/library-mesh-selection.ts')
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
type BoundLibraryMesh =
  import('../../apps/farm/server/utils/library/organizer-mesh.ts').BoundLibraryMesh
type MeshDisplayDTO =
  import('../../packages/shared/src/print-file/library-mesh-selection.ts').MeshDisplayDTO

// ------------------------------------------------------------ fixtures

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

/**
 * Object 5 is a direct triangle at (50, 50, 0). Object 20 places triangle 7
 * twice: component 0 unchanged, component 1 through the reflecting,
 * nonuniform row-major matrix [-2,0,0,4, 0,3,0,6, 0,0,1,0]; its build item
 * translates by (10, 20, 5).
 */
function original(): Buffer {
  return model(
    `<object id="5" type="model"><mesh>${TRIANGLE}</mesh></object>` +
      `<object id="7" type="model"><mesh>${TRIANGLE}</mesh></object>` +
      '<object id="20" type="model"><components><component objectid="7"/><component objectid="7" transform="-2 0 0 0 3 0 0 0 1 4 6 0"/></components></object>',
    item(5, IDENTITY_AT(50, 50, 0)) + item(20, IDENTITY_AT(10, 20, 5)),
  )
}

/** One mesh of `vertices` vertices (only the first three used) and `triangles` triangles. */
function wide(vertices: number, triangles: number, placements = 1): Buffer {
  const extra = Array.from(
    { length: vertices - 3 },
    (_, i) => `<vertex x="${1 + (i % 50) / 50}" y="1" z="0"/>`,
  ).join('')
  const tris = '<triangle v1="0" v2="1" v3="2"/>'.repeat(triangles)
  const mesh = `<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="3" y="0" z="0"/><vertex x="0" y="3" z="0"/>${extra}</vertices><triangles>${tris}</triangles></mesh>`
  return model(
    `<object id="1" type="model">${mesh}</object>`,
    Array.from({ length: placements }, (_, i) =>
      item(1, IDENTITY_AT(10 + (i % 8) * 10, 10 + Math.floor(i / 8) * 10, 0)),
    ).join(''),
  )
}

const sha = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')

const PART = '3d/3dmodel.model'
const expectedMesh = (sourceSHA: string, versionId: string) => ({
  profile: 'library-mesh-selection-v1',
  units: 'mm',
  sourceSHA,
  versionId,
  plate: 1,
  bedMm: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
  plateOriginMm: [0, 0],
  analysis: 'unavailable',
  instances: [
    {
      key: {
        root: { buildIndex: 0, objectId: '5', occurrence: 0 },
        rootPartKey: PART,
        component: { kind: 'direct' },
      },
      geometry: { partKey: PART, objectId: '5' },
      platePositionsMm: [50, 50, 0, 53, 50, 0, 50, 53, 0],
      indices: [0, 1, 2],
    },
    {
      key: {
        root: { buildIndex: 1, objectId: '20', occurrence: 0 },
        rootPartKey: PART,
        component: {
          kind: 'component',
          componentIndex: 0,
          partKey: PART,
          objectId: '7',
        },
      },
      geometry: { partKey: PART, objectId: '7' },
      platePositionsMm: [10, 20, 5, 13, 20, 5, 10, 23, 5],
      indices: [0, 1, 2],
    },
    {
      key: {
        root: { buildIndex: 1, objectId: '20', occurrence: 0 },
        rootPartKey: PART,
        component: {
          kind: 'component',
          componentIndex: 1,
          partKey: PART,
          objectId: '7',
        },
      },
      geometry: { partKey: PART, objectId: '7' },
      // x' = -2x + 14, y' = 3y + 26, z' = z + 5: applied once.
      platePositionsMm: [14, 26, 5, 8, 26, 5, 14, 35, 5],
      indices: [0, 1, 2],
    },
  ],
})

// ------------------------------------------------------------ harness

class FakeStore {
  versions: (LibraryVersion & { farmId: string })[] = []
  calls = 0
  /** Applied to the row on the n-th read (1-based), simulating a change. */
  onRead: null | ((call: number, version: LibraryVersion) => LibraryVersion) =
    null
  revokeOnRead: number | null = null
  getVersion: LibraryStore['getVersion'] = async (input) => {
    this.calls++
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
  hooks.rehash = null
  hooks.meshOptions.length = 0
  hooks.disposals = 0
  hooks.events.length = 0
  consumeLimit.mockClear()
  consumeLimit.mockImplementation(async () => true)
  root = await fs.mkdtemp(join(tmpdir(), 'mesh-preview-route-'))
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
    `${origin}/api/farms/${farmId}/library/versions/${versionId}/mesh-preview`,
    {
      method,
      headers,
      ...(method === 'GET'
        ? {}
        : {
            body:
              options.raw ??
              JSON.stringify(
                options.body ?? { sha256: options.sha256 ?? '', plate: 1 },
              ),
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
      'mesh-preview',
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

const refusal = (code: string, reason: string) => ({ ok: false, code, reason })
const CHANGED = refusal(
  'source-changed',
  'O arquivo mudou. Abra a versão novamente.',
)
const TOO_LARGE = 'Este arquivo excede o limite de visualização.'
const UNSUPPORTED = refusal(
  'unsupported-for-apply',
  'A inspeção de geometria não está disponível para este arquivo.',
)

// ------------------------------------------------------------ tests

describe('mesh-preview: original geometry', () => {
  test('returns the exact DTO through the real constructor and reader', async () => {
    const { id, sha256 } = await live()
    const res = await call(request(id, { sha256 }), id)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, mesh: expectedMesh(sha256, id) })
    expect(parseMeshDisplayResponse(res.body)).toEqual(res.body)
    // Serialized once, under the ceiling, without any source detail.
    expect(Buffer.byteLength(res.text, 'utf8')).toBeLessThanOrEqual(1048576)
    expect(res.text).not.toMatch(
      /snapshot|o3dfm-organizer|transform|matrix|"positionsMm"|\/tmp|PK\u0003/i,
    )
    expect(res.text).not.toContain(root)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(res.headers.get('Content-Type')).toBe(
      'application/json; charset=utf-8',
    )
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Vary')).toBe('Cookie')
    expect(reads).toBe(1)
    // Second authorized read happened after the reader rehash and disposal.
    expect(store.calls).toBe(2)
    expect(hooks.events).toEqual(['rehash', 'dispose:start', 'dispose:end'])
    expect(consumeLimit).toHaveBeenCalledWith('s', 'library:mesh-preview:owner')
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
    expect(MESH_PREVIEW_READER_LIMITS).toEqual(
      (hooks.meshOptions[0] as { limits: unknown }).limits,
    )
  })

  test('a farm viewer may read: library read authority only', async () => {
    const { id, sha256 } = await live()
    const res = await call(request(id, { sha256, session: 'viewer' }), id)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, mesh: expectedMesh(sha256, id) })
  })
})

describe('mesh-preview: refused before blob work', () => {
  test('method, origin, encoding, ids, session and rate limit', async () => {
    const { id, sha256 } = await live()
    expect((await call(request(id, { method: 'GET' }), id)).status).toBe(405)
    expect(
      await call(request(id, { sha256, origin: 'https://evil.test' }), id),
    ).toMatchObject({
      status: 403,
      body: { message: 'Origem da solicitação não permitida.' },
    })
    expect((await call(request(id, { sha256, origin: null }), id)).status).toBe(
      403,
    )
    expect(
      (
        await call(
          request(id, { sha256, headers: { 'content-encoding': 'gzip' } }),
          id,
        )
      ).status,
    ).toBe(415)
    expect((await call(request('not-a-uuid', { sha256 }), 'x')).status).toBe(
      400,
    )
    expect(
      (await call(request(id, { sha256, session: null }), id)).status,
    ).toBe(401)
    consumeLimit.mockImplementation(async () => false)
    expect(await call(request(id, { sha256 }), id)).toMatchObject({
      status: 429,
      body: {
        message: 'Muitas tentativas. Aguarde antes de tentar novamente.',
      },
    })
    expect(reads).toBe(0)
    expect(store.calls).toBe(0)
  })

  test('bad bodies fail before the store, including a streamed overflow', async () => {
    const { id, sha256 } = await live()
    const bad: unknown[] = [
      { sha256 },
      { sha256, plate: 0 },
      { sha256, plate: 257 },
      { sha256, plate: 1.5 },
      { sha256, plate: '1' },
      { sha256: sha256.toUpperCase(), plate: 1 },
      { sha256, plate: 1, versionId: id },
      { sha256, plate: 1, path: '/srv/blob' },
      [sha256, 1],
    ]
    for (const body of bad)
      expect((await call(request(id, { body }), id)).status).toBe(400)
    expect((await call(request(id, { raw: '{"sha256":' }), id)).status).toBe(
      400,
    )
    expect(
      (await call(request(id, { sha256, contentType: 'text/plain' }), id))
        .status,
    ).toBe(415)
    expect(
      (await call(request(id, { raw: ' '.repeat(1025) }), id)).status,
    ).toBe(413)
    // No Content-Length: the streamed reader stops at 1,024 bytes.
    let pulled = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++
        controller.enqueue(new Uint8Array(512).fill(0x20))
        if (pulled > 64) controller.close()
      },
    })
    expect(await call(request(id, { raw: stream }), id)).toMatchObject({
      status: 413,
      body: { message: 'Solicitação muito grande.' },
    })
    expect(pulled).toBeLessThan(8)
    expect(store.calls).toBe(0)
    expect(reads).toBe(0)
  })

  test('foreign and missing versions are indistinguishable with zero blob reads', async () => {
    const bytes = original()
    await stored(bytes)
    const foreign = addVersion(store, bytes, { farmId: farmB })
    const missing = '55555555-5555-4555-8555-999999999999'
    const a = await call(request(foreign, { sha256: sha(bytes) }), foreign)
    const b = await call(request(missing, { sha256: sha(bytes) }), missing)
    expect(a).toMatchObject({
      status: 404,
      body: { message: 'Item não encontrado.' },
    })
    expect({ status: b.status, body: b.body }).toEqual({
      status: a.status,
      body: a.body,
    })
    // Not a member of the farm: the existing read mapping, still no read.
    const own = addVersion(store, bytes)
    expect(
      await call(
        request(own, { sha256: sha(bytes), session: 'outsider' }),
        own,
      ),
    ).toMatchObject({
      status: 404,
      body: { message: 'Farm indisponível para esta conta.' },
    })
    expect(reads).toBe(0)
    expect(hooks.disposals).toBe(0)
  })

  test('digest mismatch, storage, kind, deleted, purged and oversized rows', async () => {
    const bytes = original()
    await stored(bytes)
    const digest = sha(bytes)
    const cases: [Partial<LibraryVersion>, unknown, string?][] = [
      [{}, CHANGED, 'f'.repeat(64)],
      [{ storageLocation: 'connector', agentId: farmB }, UNSUPPORTED],
      [{ kind: 'gcode' }, UNSUPPORTED],
      [{ purgedAt: 2 }, CHANGED],
      [{ sizeBytes: 512 * 1024 * 1024 + 1 }, UNSUPPORTED],
      [{ sizeBytes: 0 }, UNSUPPORTED],
    ]
    for (const [patch, expected, bodySha] of cases) {
      const id = addVersion(store, bytes, patch)
      const res = await call(request(id, { sha256: bodySha ?? digest }), id)
      expect(res.body).toEqual(expected)
      expect(res.status).toBe(
        (expected as { code: string }).code === 'source-changed' ? 409 : 422,
      )
      expect(res.headers.get('Cache-Control')).toBe('private, no-store')
      expect(Buffer.byteLength(res.text)).toBeLessThanOrEqual(1024)
      expect(parseMeshDisplayResponse(res.body)).toEqual(expected)
    }
    // A deleted row is a missing version for the store read.
    const deleted = addVersion(store, bytes, { deletedAt: 2 })
    expect(
      (await call(request(deleted, { sha256: digest }), deleted)).status,
    ).toBe(404)
    expect(reads).toBe(0)
  })

  test('missing server storage is unavailable, not a fallback', async () => {
    const { id, sha256 } = await live()
    delete runtime.blobs
    expect(await call(request(id, { sha256 }), id)).toMatchObject({
      status: 503,
      body: { message: 'Armazenamento do servidor não configurado.' },
    })
  })
})

describe('mesh-preview: source binding and change', () => {
  test('stored bytes that do not match the digest never succeed', async () => {
    const { id, sha256 } = await live()
    const other = model(
      `<object id="5" type="model"><mesh>${TRIANGLE}</mesh></object>`,
      item(5, IDENTITY_AT(20, 20, 0)),
    )
    await stored(other)
    readRedirect = sha(other)
    const res = await call(request(id, { sha256 }), id)
    expect(res).toMatchObject({ status: 409, body: CHANGED })
    expect(hooks.meshOptions).toEqual([])
  })

  test('a failed rehash publishes no geometry and disposes', async () => {
    const { id, sha256 } = await live()
    hooks.rehash = () => ({
      ok: false,
      code: 'source-changed',
      reason: 'detalhe interno',
    })
    const res = await call(request(id, { sha256 }), id)
    expect(res).toMatchObject({ status: 409, body: CHANGED })
    expect(res.text).not.toContain('detalhe interno')
    expect(hooks.disposals).toBe(1)
    expect(store.calls).toBe(1)
  })

  test('a changed second authorized read refuses after disposal', async () => {
    const { id, sha256 } = await live()
    const changes: Partial<LibraryVersion>[] = [
      { sha256: 'e'.repeat(64) },
      { sizeBytes: 1 },
      { storageLocation: 'connector' },
      { kind: 'gcode' },
      { deletedAt: 3 },
      { purgedAt: 3 },
      { id: '55555555-5555-4555-8555-888888888888' },
    ]
    for (const change of changes) {
      store.calls = 0
      store.onRead = (count, row) => (count === 2 ? { ...row, ...change } : row)
      const res = await call(request(id, { sha256 }), id)
      expect(res).toMatchObject({ status: 409, body: CHANGED })
      expect(res.text).not.toContain('instances')
      expect(store.calls).toBe(2)
    }
    expect(hooks.disposals).toBe(changes.length)
  })

  test('access revoked before the second read uses the existing access refusal', async () => {
    const { id, sha256 } = await live()
    store.revokeOnRead = 2
    const res = await call(request(id, { sha256 }), id)
    expect(res).toMatchObject({
      status: 404,
      body: { message: 'Farm indisponível para esta conta.' },
    })
    expect(hooks.disposals).toBe(1)
    store.revokeOnRead = null
    store.calls = 0
    expect((await call(request(id, { sha256 }), id)).status).toBe(200)
  })

  test('a plate the file does not have is a fixed refusal', async () => {
    const { id, sha256 } = await live()
    const res = await call(request(id, { body: { sha256, plate: 2 } }), id)
    expect(res).toMatchObject({
      status: 422,
      body: refusal('plate-not-found', 'Esta placa não existe neste arquivo.'),
    })
  })
})

describe('mesh-preview: geometry budgets', () => {
  const limited = async (bytes: Buffer) => {
    const { id, sha256 } = await live(bytes)
    const res = await call(request(id, { sha256 }), id)
    expect(res).toMatchObject({
      status: 422,
      body: refusal('limit-exceeded', TOO_LARGE),
    })
    expect(hooks.disposals).toBe(1)
    hooks.disposals = 0
  }

  test('accepts the inclusive budget edges', async () => {
    const { id, sha256 } = await live(wide(3072, 1024, 2))
    const res = await call(request(id, { sha256 }), id)
    expect(res.status).toBe(200)
    const mesh = (res.body as { mesh: MeshDisplayDTO }).mesh
    expect(mesh.instances).toHaveLength(2)
    expect(
      mesh.instances.reduce((sum, i) => sum + i.platePositionsMm.length / 3, 0),
    ).toBe(6144)
    expect(
      mesh.instances.reduce((sum, i) => sum + i.indices.length / 3, 0),
    ).toBe(2048)
  })

  test('parsed vertices and triangles', async () => {
    await limited(wide(6145, 1))
    await limited(wide(3, 2049))
  })

  test('expanded vertices and triangles charge repeated geometry per instance', async () => {
    await limited(wide(3073, 1, 2))
    await limited(wide(3, 1025, 2))
  })

  test('occurrences and components', async () => {
    await limited(wide(3, 1, 33))
    const components = Array.from(
      { length: 33 },
      () => '<component objectid="7"/>',
    ).join('')
    await limited(
      model(
        `<object id="7" type="model"><mesh>${TRIANGLE}</mesh></object><object id="9" type="model"><components>${components}</components></object>`,
        item(9, IDENTITY_AT(10, 10, 0)),
      ),
    )
  })
})

describe('mesh-preview: admission, cancellation and cleanup', () => {
  test('one extraction in flight; another fails fast with no queue', async () => {
    const { id, sha256 } = await live()
    let release!: () => void
    readGate = new Promise((resolve) => {
      release = resolve
    })
    const first = call(request(id, { sha256 }), id)
    await vi.waitFor(() => expect(reads).toBe(1))
    expect(await call(request(id, { sha256 }), id)).toMatchObject({
      status: 429,
      body: {
        message:
          'Já existe uma leitura de geometria em andamento. Aguarde ela terminar.',
      },
    })
    expect(reads).toBe(1)
    release()
    expect((await first).status).toBe(200)
    readGate = null
    expect((await call(request(id, { sha256 }), id)).status).toBe(200)
  })

  test('the slot is released only after disposal settled', async () => {
    const { id, sha256 } = await live()
    let releaseClose!: () => void
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve
    })
    hooks.wrap = (handle, flags) => {
      if (flags !== 'r') return
      const close = handle.close.bind(handle)
      handle.close = async () => {
        await closeGate
        await close()
      }
    }
    const first = call(request(id, { sha256 }), id)
    await vi.waitFor(() => expect(hooks.events).toContain('dispose:start'))
    expect((await call(request(id, { sha256 }), id)).status).toBe(429)
    releaseClose()
    expect((await first).status).toBe(200)
    hooks.wrap = null
    expect((await call(request(id, { sha256 }), id)).status).toBe(200)
  })

  test('organizer admission stays separate', async () => {
    const { id, sha256 } = await live()
    let release!: () => void
    readGate = new Promise((resolve) => {
      release = resolve
    })
    const first = call(request(id, { sha256 }), id)
    await vi.waitFor(() => expect(reads).toBe(1))
    const event = {
      req: new Request(
        `${origin}/api/farms/${farmA}/library/versions/${id}/organize-preview`,
        {
          method: 'POST',
          headers: {
            cookie: 'session=owner',
            origin,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            sha256,
            choices: { plate: 2, spacingMm: 6, quarterTurns: false },
          }),
        },
      ),
      res: { headers: new Headers() },
    } as unknown as Parameters<typeof libraryRoutes>[0]
    const organizer = libraryRoutes(
      event,
      'organize-preview',
      { farmId: farmA, versionId: id },
      { auth, runtime },
    ).catch((error: { status?: number; message?: string }) => error)
    await vi.waitFor(() => expect(reads).toBe(2))
    release()
    const outcome = (await organizer) as { status?: number; message?: string }
    expect(outcome.status).not.toBe(429)
    expect((await first).status).toBe(200)
  })

  test('request cancellation refuses, disposes and releases', async () => {
    const { id, sha256 } = await live()
    const controller = new AbortController()
    let release!: () => void
    readGate = new Promise((resolve) => {
      release = resolve
    })
    const pending = call(request(id, { sha256, signal: controller.signal }), id)
    await vi.waitFor(() => expect(reads).toBe(1))
    controller.abort()
    release()
    expect(await pending).toMatchObject({
      status: 408,
      body: refusal('cancelled', 'A operação foi cancelada.'),
    })
    readGate = null
    expect((await call(request(id, { sha256 }), id)).status).toBe(200)
  })

  test('a storage error is a fixed refusal and releases the slot', async () => {
    const { id, sha256 } = await live()
    readFailure = new Error(`EACCES ${root}/blobs/secret`)
    const res = await call(request(id, { sha256 }), id)
    expect(res).toMatchObject({
      status: 503,
      body: refusal(
        'storage-unavailable',
        'Não foi possível carregar a geometria.',
      ),
    })
    expect(res.text).not.toContain(root)
    readFailure = null
    expect((await call(request(id, { sha256 }), id)).status).toBe(200)
  })

  test('failed snapshot cleanup never reports geometry', async () => {
    const { id, sha256 } = await live()
    let failedCloses = 0
    hooks.wrap = (handle, flags) => {
      if (flags !== 'r') return
      const close = handle.close.bind(handle)
      handle.close = async () => {
        await close()
        failedCloses++
        throw new Error('close failed')
      }
    }
    const res = await call(request(id, { sha256 }), id)
    expect(res).toMatchObject({
      status: 503,
      body: { message: 'Biblioteca indisponível. Tente novamente.' },
    })
    expect(failedCloses).toBe(1)
    expect(store.calls).toBe(1)
    hooks.wrap = null
    expect((await call(request(id, { sha256 }), id)).status).toBe(200)
  })
})

// ------------------------------------------------------------ DTO guards

const KEY = (componentIndex: number, partKey = PART, objectId = '7') => ({
  root: { buildIndex: 0, objectId: '9', occurrence: 0 },
  rootPartKey: PART,
  component: {
    kind: 'component' as const,
    componentIndex,
    partKey,
    objectId,
  },
})
function bound(
  count: number,
  geometry: { positionsMm: number[]; indices: number[] } = {
    positionsMm: [0, 0, 0, 3, 0, 0, 0, 3, 0],
    indices: [0, 1, 2],
  },
  patch: (index: number) => Record<string, unknown> = () => ({}),
): BoundLibraryMesh {
  return {
    profile: 'library-mesh-v1',
    baseProfile: 'plate-model-v1',
    units: 'mm',
    binding: 'verified-source',
    sourceSHA: 'a'.repeat(64),
    versionId: '11111111-1111-4111-8111-111111111111',
    plate: 1,
    bedMm: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
    plateOriginMm: [0, 0],
    geometries: [{ partKey: PART, objectId: '7', ...geometry }],
    instances: Array.from({ length: count }, (_, i) => ({
      key: KEY(i),
      geometryIndex: 0,
      buildTransform: [],
      componentTransform: [],
      worldTransform: [],
      plateTransform: [],
      platePositionsMm: geometry.positionsMm,
      ...patch(i),
    })),
  } as unknown as BoundLibraryMesh
}

describe('mesh-preview: DTO guards before allocation', () => {
  test('copies positions and indices, never matrices', () => {
    const built = meshDisplayDTO(bound(2))
    expect(built.ok).toBe(true)
    const text = JSON.stringify(built)
    expect(text).not.toMatch(/Transform|geometryIndex|binding|baseProfile/)
    expect(parseMeshDisplayResponse(built)).toEqual(built)
  })

  test('instance, vertex, triangle and identity ceilings', () => {
    const limit = refusal('limit-exceeded', TOO_LARGE)
    expect(meshDisplayDTO(bound(32)).ok).toBe(true)
    expect(meshDisplayDTO(bound(33))).toEqual(limit)
    const verts = (count: number) => ({
      positionsMm: Array.from({ length: count * 3 }, (_, i) => i % 7),
      indices: [0, 1, 2],
    })
    expect(meshDisplayDTO(bound(2, verts(3072))).ok).toBe(true)
    expect(meshDisplayDTO(bound(2, verts(3073)))).toEqual(limit)
    const tris = (count: number) => ({
      positionsMm: [0, 0, 0, 3, 0, 0, 0, 3, 0],
      indices: Array.from({ length: count * 3 }, (_, i) => i % 3),
    })
    expect(meshDisplayDTO(bound(2, tris(1024))).ok).toBe(true)
    expect(meshDisplayDTO(bound(2, tris(1025)))).toEqual(limit)
    const long = (bytes: number) =>
      bound(1, undefined, () => ({
        key: { ...KEY(0), rootPartKey: 'é'.repeat(bytes / 2) },
      }))
    expect(meshDisplayDTO(long(1024)).ok).toBe(true)
    expect(meshDisplayDTO(long(1026))).toEqual(limit)
  })

  test('relations, finiteness and identity', () => {
    const unsafe = (code: string) =>
      refusal(code, 'A geometria não pode ser exibida com segurança.')
    expect(
      meshDisplayDTO(
        bound(1, undefined, () => ({
          platePositionsMm: [0, 0, 0, 3, 0, 0, 0, Number.NaN, 0],
        })),
      ),
    ).toEqual(unsafe('non-finite-number'))
    expect(
      meshDisplayDTO(bound(1, { positionsMm: [0, 0, 0], indices: [0, 0, 1] })),
    ).toEqual(unsafe('degenerate-geometry'))
    expect(
      meshDisplayDTO(bound(1, undefined, () => ({ key: KEY(0, PART, '8') }))),
    ).toEqual(unsafe('degenerate-geometry'))
    expect(
      meshDisplayDTO(bound(1, undefined, () => ({ geometryIndex: 1 }))),
    ).toEqual(unsafe('degenerate-geometry'))
    expect(
      meshDisplayDTO(bound(2, undefined, () => ({ key: KEY(0) }))),
    ).toEqual(unsafe('duplicate-identity'))
    expect(meshDisplayDTO(bound(0))).toEqual(
      refusal('empty-plate', 'Nenhum objeto imprimível nesta placa.'),
    )
  })
})

describe('mesh-preview: serialized byte boundary', () => {
  // Proof note: under the geometry bounds, numbers and indices serialize to
  // at most 18,432 × 25 + 6,144 × 5 bytes (about 0.5 MiB), so the reader path
  // cannot reach 1 MiB with numbers alone. The guard is exercised with a
  // contract-valid DTO whose identity strings (each at most 1,024 UTF-8
  // bytes) use characters JSON escapes to six bytes.
  function sized(target: number): MeshDisplayDTO {
    // Root object IDs shrink one six-byte character at a time; a leading
    // power of ten adds the last 0..5 bytes.
    const base = (remove: number, pad: number): MeshDisplayDTO => {
      const id = '\u0001'.repeat(1024)
      const rootId = (i: number) =>
        '\u0001'.repeat(1024 - Math.min(1023, Math.max(0, remove - i * 1023)))
      return {
        profile: 'library-mesh-selection-v1',
        units: 'mm',
        sourceSHA: 'a'.repeat(64),
        versionId: '11111111-1111-4111-8111-111111111111',
        plate: 1,
        bedMm: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
        plateOriginMm: [0, 0],
        analysis: 'unavailable',
        instances: Array.from({ length: 32 }, (_, i) => ({
          key: {
            root: { buildIndex: i, objectId: rootId(i), occurrence: 0 },
            rootPartKey: id,
            component: {
              kind: 'component' as const,
              componentIndex: 0,
              partKey: id,
              objectId: id,
            },
          },
          geometry: { partKey: id, objectId: id },
          platePositionsMm: [i === 0 ? 10 ** pad : 0, 0, 0, 3, 0, 0, 0, 3, 0],
          indices: [0, 1, 2],
        })),
      }
    }
    const size = (dto: MeshDisplayDTO) =>
      Buffer.byteLength(JSON.stringify({ ok: true, mesh: dto }), 'utf8')
    const remove = Math.ceil((size(base(0, 0)) - target) / 6)
    const dto = base(remove, target - size(base(remove, 0)))
    expect(size(dto)).toBe(target)
    return dto
  }

  test('exactly 1,048,576 bytes is accepted and the contract parses it', () => {
    const dto = sized(1048576)
    const out = serializeMeshDisplay(dto)
    expect(out.ok).toBe(true)
    const json = (out as { json: string }).json
    expect(Buffer.byteLength(json, 'utf8')).toBe(1048576)
    expect(parseMeshDisplayResponse(JSON.parse(json))).toEqual({
      ok: true,
      mesh: dto,
    })
  })

  test('1,048,577 bytes refuses response-too-large', () => {
    expect(serializeMeshDisplay(sized(1048577))).toEqual(
      refusal('response-too-large', TOO_LARGE),
    )
  })
})
