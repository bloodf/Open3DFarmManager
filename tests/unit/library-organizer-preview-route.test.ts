// Organizer preview route: requests go through the real libraryRoutes
// boundary (method, origin, session, rate limit, UUID and farm scoping) into
// the real verified-source constructor and the real planArrangement facade.
// Auth and the version store are in-memory stand-ins; the blob store is the
// real file store over a task-owned directory. Fixtures are original
// hand-written stored-ZIP 3MF originals built in-test.

import { createHash } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

type FsPromises = typeof import('node:fs/promises')

// Passthrough fs mock: real files, every opened handle recorded, and an
// optional per-test wrapper (used only to make a close fail).
const hooks = vi.hoisted(() => ({
  handles: [] as FileHandle[],
  wrap: null as null | ((handle: FileHandle, flags: string) => void),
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

vi.mock('../../apps/farm/server/services/authenticated-session.ts', () => ({
  authResponse: (event: { res: { headers: Headers } }) =>
    event.res.headers.set('Cache-Control', 'no-store'),
  authenticatedSession: vi.fn(),
  // The cookie value is the session record id; the fake store maps it to roles.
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
const PROD = 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06'
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const MODEL_REL = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel'
const DECL = '<?xml version="1.0" encoding="UTF-8"?>\n'

/** Box 30 × 10 × 4 mm with an optional object name. */
function original(name?: string): Buffer {
  const nameAttr = name === undefined ? '' : ` name="${name}"`
  const box = `<object id="1" p:UUID="00000000-0000-4000-8000-000000000001" type="model"${nameAttr}><mesh><vertices>${[
    [0, 0, 0],
    [30, 0, 0],
    [30, 10, 0],
    [0, 10, 0],
    [0, 0, 4],
    [30, 0, 4],
    [30, 10, 4],
    [0, 10, 4],
  ]
    .map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`)
    .join(
      '',
    )}</vertices><triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="4" v2="5" v3="6"/></triangles></mesh></object>`
  return storedZip({
    '_rels/.rels': `${DECL}<Relationships xmlns="${RELS}"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="${MODEL_REL}"/></Relationships>`,
    '3D/3dmodel.model': `${DECL}<model unit="millimeter" xml:lang="en-US" xmlns="${CORE}" xmlns:p="${PROD}" requiredextensions="p"><resources>${box}</resources><build p:UUID="00000000-0000-4000-8000-000000000900"><item objectid="1" p:UUID="00000000-0000-4000-8000-000000001000" transform="1 0 0 0 1 0 0 0 1 100 100 0"/></build></model>`,
    'Metadata/project_settings.config': JSON.stringify({
      printable_area: ['0x0', '200x0', '200x180', '0x180'],
      bed_exclude_area: ['0x0', '20x0', '20x15', '0x15'],
      print_sequence: 'by layer',
      enable_prime_tower: '0',
    }),
  })
}

const sha = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')

// Literal identity and hand-derived plan of the unnamed fixture (same bytes
// and plan as the facade's own unit test).
const FIXTURE_SHA =
  'afa5e800e37f0b6480ecbb6201a917093e72caa1b32adb6446a7aeac1235a7b1'
const PLAN_DIGEST =
  '58b36c886f3bac52cb06b8d75484913551e454e159786ec5d13d88ceaf2233bf'
const CHOICES = { plate: 1, spacingMm: 6, quarterTurns: true }

// ------------------------------------------------------------ harness

class FakeStore {
  versions: (LibraryVersion & { farmId: string })[] = []
  calls: string[] = []
  getVersion: LibraryStore['getVersion'] = async (input) => {
    this.calls.push('getVersion')
    if (!roles[input.sessionRecordId]?.[input.farmId])
      return { ok: false, reason: 'forbidden' }
    const found = this.versions.find(
      (v) =>
        v.id === input.versionId &&
        v.farmId === input.farmId &&
        v.deletedAt === null,
    )
    if (!found) return { ok: false, reason: 'not-found' }
    const { farmId: _farmId, ...version } = found
    return {
      ok: true,
      version,
      item: {
        id: itemId,
        title: 'Caixa',
        tags: [],
        createdAt: 1,
        updatedAt: 1,
      } as never,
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
  consumeLimit.mockClear()
  consumeLimit.mockImplementation(async () => true)
  root = await fs.mkdtemp(join(tmpdir(), 'organizer-preview-route-'))
  snapshots = join(root, 'snapshots')
  await fs.mkdir(snapshots)
  await fs.mkdir(join(root, 'blobs'))
  originalTmp = process.env.TMPDIR
  // os.tmpdir() reads TMPDIR on each call: snapshots land in this test dir.
  process.env.TMPDIR = snapshots
  realBlobs = await createBlobStore(join(root, 'blobs'))
  store = new FakeStore()
  reads = 0
  readGate = null
  readFailure = null
  runtime = {
    store: store as unknown as LibraryStore,
    blobs: {
      put: (...args) => realBlobs.put(...args),
      remove: (...args) => realBlobs.remove(...args),
      read: async (...args) => {
        reads++
        if (readGate) await readGate
        if (readFailure) throw readFailure
        return realBlobs.read(...args)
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
  // Task-owned layout only: blob files, the blob store's temp dir, the root.
  for (const { sha256 } of await realBlobs.list())
    await realBlobs.remove(sha256)
  await fs.rm(root, { recursive: true })
  expect(left).toEqual([])
})

async function stored(bytes: Buffer) {
  async function* one() {
    yield bytes
  }
  await realBlobs.put(one(), { maxBytes: 1024 * 1024 })
}

function request(
  versionId: string,
  options: {
    body?: unknown
    raw?: string
    method?: string
    session?: string | null
    farmId?: string
    origin?: string | null
    contentType?: string
    headers?: Record<string, string>
    signal?: AbortSignal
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
    `${origin}/api/farms/${farmId}/library/versions/${versionId}/organize-preview`,
    {
      method,
      headers,
      ...(method === 'GET'
        ? {}
        : {
            body:
              options.raw ??
              JSON.stringify(
                options.body ?? { sha256: FIXTURE_SHA, choices: CHOICES },
              ),
          }),
      ...(options.signal ? { signal: options.signal } : {}),
    },
  )
}

async function call(req: Request, versionId: string) {
  const farmId = new URL(req.url).pathname.split('/')[3] ?? ''
  const event = {
    req,
    res: { headers: new Headers(), status: undefined as number | undefined },
  } as unknown as Parameters<typeof libraryRoutes>[0]
  try {
    const body = await libraryRoutes(
      event,
      'organize-preview',
      { farmId, versionId },
      { auth, runtime },
    )
    return { status: 200, body: body as unknown, headers: event.res.headers }
  } catch (error) {
    const e = error as { status?: number; message?: string }
    return {
      status: e.status ?? 500,
      body: { message: e.message },
      headers: event.res.headers,
    }
  }
}

const EXPECTED = {
  ok: true,
  proposal: {
    planDigest: PLAN_DIGEST,
    plate: 1,
    plateCount: 1,
    bedMm: { minX: 0, minY: 0, maxX: 200, maxY: 180 },
    effectiveSpacingMm: 6,
    items: [
      {
        key: { buildIndex: 0, objectId: '1', occurrence: 0, name: '' },
        quarterTurns: 0,
        beforeMm: { minX: 100, minY: 100, maxX: 130, maxY: 110 },
        afterMm: { minX: 27, minY: 6, maxX: 57, maxY: 16 },
      },
    ],
  },
}

// ------------------------------------------------------------ tests

describe('organize-preview: valid original', () => {
  test('returns the exact domain proposal through the real facade', async () => {
    const bytes = original()
    expect(sha(bytes)).toBe(FIXTURE_SHA)
    await stored(bytes)
    const id = addVersion(store, bytes)
    const res = await call(request(id), id)
    expect(res.status).toBe(200)
    expect(res.body).toEqual(EXPECTED)
    // Only the domain proposal: no handle, path, transform or snapshot id.
    const text = JSON.stringify(res.body)
    expect(text).not.toMatch(/snapshot|o3dfm-organizer|transform|\/tmp|\\\\/i)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(reads).toBe(1)
    // Existing session rate limit, keyed by operation and session.
    expect(consumeLimit).toHaveBeenCalledWith(
      's',
      'library:organize-preview:owner',
    )
  })

  test('a farm viewer may preview: no new role or scope', async () => {
    const bytes = original()
    await stored(bytes)
    const id = addVersion(store, bytes)
    const res = await call(request(id, { session: 'viewer' }), id)
    expect(res).toMatchObject({ status: 200, body: EXPECTED })
  })
})

describe('organize-preview: refused before blob work', () => {
  test('unauthorized, foreign farm and unknown version', async () => {
    const bytes = original()
    const id = addVersion(store, bytes)
    const foreign = addVersion(store, bytes, { farmId: farmB })
    expect((await call(request(id, { session: null }), id)).status).toBe(401)
    expect(await call(request(id, { session: 'outsider' }), id)).toMatchObject({
      status: 404,
      body: { message: 'Farm indisponível para esta conta.' },
    })
    expect(await call(request(foreign), foreign)).toMatchObject({
      status: 404,
      body: { message: 'Item não encontrado.' },
    })
    const unknown = '55555555-5555-4555-8555-999999999999'
    expect((await call(request(unknown), unknown)).status).toBe(404)
    expect(reads).toBe(0)
  })

  test('bad method, origin, encoding and ids', async () => {
    const id = addVersion(store, original())
    expect((await call(request(id, { method: 'GET' }), id)).status).toBe(405)
    expect((await call(request(id, { method: 'PUT' }), id)).status).toBe(405)
    expect(
      await call(request(id, { origin: 'https://evil.test' }), id),
    ).toMatchObject({
      status: 403,
      body: { message: 'Origem da solicitação não permitida.' },
    })
    expect((await call(request(id, { origin: null }), id)).status).toBe(403)
    expect(
      (await call(request(id, { headers: { 'content-encoding': 'gzip' } }), id))
        .status,
    ).toBe(415)
    expect((await call(request('not-a-uuid'), 'not-a-uuid')).status).toBe(400)
    expect((await call(request(id, { farmId: 'nope' }), id)).status).toBe(400)
    expect(store.calls).toEqual([])
    expect(consumeLimit).not.toHaveBeenCalled()
    expect(reads).toBe(0)
  })

  test('bad body fails before the store', async () => {
    const id = addVersion(store, original())
    const bad: unknown[] = [
      {},
      { sha256: FIXTURE_SHA },
      { sha256: FIXTURE_SHA.toUpperCase(), choices: CHOICES },
      { sha256: 'abc', choices: CHOICES },
      { sha256: FIXTURE_SHA, choices: { ...CHOICES, plate: 0 } },
      { sha256: FIXTURE_SHA, choices: { ...CHOICES, plate: 257 } },
      { sha256: FIXTURE_SHA, choices: { ...CHOICES, plate: 1.5 } },
      { sha256: FIXTURE_SHA, choices: { ...CHOICES, spacingMm: -1 } },
      { sha256: FIXTURE_SHA, choices: { ...CHOICES, spacingMm: 20.5 } },
      { sha256: FIXTURE_SHA, choices: { ...CHOICES, quarterTurns: 1 } },
      { sha256: FIXTURE_SHA, choices: { ...CHOICES, extra: true } },
      // No caller row, path, bytes or source token.
      { sha256: FIXTURE_SHA, choices: CHOICES, path: '/etc/passwd' },
      { sha256: FIXTURE_SHA, choices: CHOICES, version: { kind: '3mf' } },
      { sha256: FIXTURE_SHA, choices: CHOICES, bytes: 'UEsDBA==' },
      [],
      'text',
    ]
    for (const body of bad)
      expect(await call(request(id, { body }), id)).toMatchObject({
        status: 400,
        body: { message: 'Solicitação inválida.' },
      })
    expect((await call(request(id, { raw: 'null' }), id)).status).toBe(400)
    expect((await call(request(id, { raw: '{"sha256":' }), id)).status).toBe(
      400,
    )
    expect(
      (
        await call(
          request(id, {
            raw: `{"sha256":"${FIXTURE_SHA}","sha256":"${FIXTURE_SHA}","choices":{}}`,
          }),
          id,
        )
      ).status,
    ).toBe(400)
    expect(
      (await call(request(id, { contentType: 'text/plain' }), id)).status,
    ).toBe(415)
    expect(
      (await call(request(id, { raw: `${' '.repeat(2000)}{}` }), id)).status,
    ).toBe(413)
    expect(store.calls).toEqual([])
    expect(reads).toBe(0)
  })

  test('wrong SHA, storage, kind, purged and oversized rows', async () => {
    const bytes = original()
    await stored(bytes)
    const ok = addVersion(store, bytes)
    const other = 'f'.repeat(64)
    expect(
      await call(
        request(ok, { body: { sha256: other, choices: CHOICES } }),
        ok,
      ),
    ).toMatchObject({
      status: 409,
      body: {
        message:
          'O arquivo original mudou ou não confere com a versão revisada.',
      },
    })
    const unsupported = 'Esta versão não pode ser organizada no servidor.'
    for (const patch of [
      {
        storageLocation: 'connector' as const,
        agentId: '33333333-3333-4333-8333-333333333333',
      },
      { kind: 'gcode' as const },
      { kind: 'resin' as const },
      { sizeBytes: 512 * 1024 * 1024 + 1 },
    ]) {
      const id = addVersion(store, bytes, patch)
      expect(await call(request(id), id)).toMatchObject({
        status: 422,
        body: { message: unsupported },
      })
    }
    const purged = addVersion(store, bytes, { purgedAt: 5 })
    expect((await call(request(purged), purged)).status).toBe(409)
    // A deleted version is not live for the store: unknown.
    const deleted = addVersion(store, bytes, { deletedAt: 5 })
    expect((await call(request(deleted), deleted)).status).toBe(404)
    expect(reads).toBe(0)
  })

  test('missing server storage is unavailable, not a fallback', async () => {
    const id = addVersion(store, original())
    runtime = { store: store as unknown as LibraryStore }
    expect(await call(request(id), id)).toMatchObject({
      status: 503,
      body: { message: 'Armazenamento do servidor não configurado.' },
    })
  })

  test('the session rate limit refuses with 429', async () => {
    const id = addVersion(store, original())
    consumeLimit.mockImplementation(async () => false)
    expect((await call(request(id), id)).status).toBe(429)
    expect(store.calls).toEqual([])
    expect(reads).toBe(0)
  })
})

describe('organize-preview: admission, cancellation and cleanup', () => {
  test('one preview in flight; another fails fast and the slot is released', async () => {
    const bytes = original()
    await stored(bytes)
    const id = addVersion(store, bytes)
    let release!: () => void
    readGate = new Promise((resolve) => {
      release = resolve
    })
    const first = call(request(id), id)
    await vi.waitFor(() => expect(reads).toBe(1))
    expect(await call(request(id), id)).toMatchObject({
      status: 429,
      body: {
        message:
          'Já existe uma prévia de organização em andamento. Aguarde ela terminar.',
      },
    })
    expect(reads).toBe(1)
    release()
    expect(await first).toMatchObject({ status: 200, body: EXPECTED })
    readGate = null
    expect(await call(request(id), id)).toMatchObject({
      status: 200,
      body: EXPECTED,
    })
  })

  test('request cancellation refuses, disposes and releases', async () => {
    const bytes = original()
    await stored(bytes)
    const id = addVersion(store, bytes)
    const controller = new AbortController()
    let release!: () => void
    readGate = new Promise((resolve) => {
      release = resolve
    })
    const pending = call(request(id, { signal: controller.signal }), id)
    await vi.waitFor(() => expect(reads).toBe(1))
    controller.abort()
    release()
    expect(await pending).toMatchObject({
      status: 408,
      body: { message: 'A operação foi cancelada.' },
    })
    readGate = null
    expect((await call(request(id), id)).status).toBe(200)
  })

  test('a storage error is a safe 503 and releases the slot', async () => {
    const bytes = original()
    await stored(bytes)
    const id = addVersion(store, bytes)
    readFailure = new Error(`EACCES ${root}/blobs/secret`)
    const res = await call(request(id), id)
    expect(res).toMatchObject({
      status: 503,
      body: { message: 'Biblioteca indisponível. Tente novamente.' },
    })
    expect(JSON.stringify(res.body)).not.toContain(root)
    readFailure = null
    expect((await call(request(id), id)).status).toBe(200)
  })

  test('a planner refusal disposes the snapshot and keeps pt-BR reasons', async () => {
    const bytes = original()
    await stored(bytes)
    const id = addVersion(store, bytes)
    const res = await call(
      request(id, {
        body: { sha256: FIXTURE_SHA, choices: { ...CHOICES, plate: 2 } },
      }),
      id,
    )
    expect(res.status).toBe(422)
    expect((res.body as { message: string }).message).toMatch(/\S/)
    expect(hooks.handles.length).toBeGreaterThan(0)
  })

  test('failed snapshot cleanup never reports a proposal', async () => {
    const bytes = original()
    await stored(bytes)
    const id = addVersion(store, bytes)
    // The snapshot read handle (the only 'r' open on this path) closes for
    // real during disposal, then reports a failure.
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
    const res = await call(request(id), id)
    expect(res).toMatchObject({
      status: 503,
      body: { message: 'Biblioteca indisponível. Tente novamente.' },
    })
    expect(failedCloses).toBe(1)
    expect(reads).toBe(1)
    hooks.wrap = null
    expect((await call(request(id), id)).status).toBe(200)
  })

  test('a serialized proposal over 64 KiB is refused after disposal', async () => {
    const bytes = original('n'.repeat(65_400))
    await stored(bytes)
    const id = addVersion(store, bytes)
    const res = await call(
      request(id, { body: { sha256: sha(bytes), choices: CHOICES } }),
      id,
    )
    expect(res).toMatchObject({
      status: 422,
      body: { message: 'A prévia da organização excede o limite de 64 KiB.' },
    })
    expect(JSON.stringify(res.body)).not.toContain('nnnn')
    const small = original()
    await stored(small)
    const next = addVersion(store, small)
    expect((await call(request(next), next)).status).toBe(200)
  })
})
