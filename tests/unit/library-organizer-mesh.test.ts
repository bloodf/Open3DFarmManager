// Source-bound mesh facade: an original hand-written tiny 3MF (3MF core
// 2015/02, production 2015/06) is stored in a task-owned blob store, copied
// through the real verified-source constructor, read by the real shared mesh
// reader and bound to the registered version and digest. Expected geometry is
// literal and worked out by hand; the digest is checked against Node SHA-256
// of the stored bytes, never through production helpers.

import { createHash } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { crc32, deflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

type FsPromises = typeof import('node:fs/promises')
type SourceModule =
  typeof import('../../apps/farm/server/utils/library/organizer-source.ts')

const hooks = vi.hoisted(() => ({
  handles: [] as FileHandle[],
  /** Flips every byte returned by snapshot read handles while set. */
  tamper: false,
  rangeLengths: [] as number[],
  onRange: null as null | ((call: number) => void),
  events: [] as string[],
  beforeRehash: null as null | (() => void),
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<FsPromises>()
  return {
    ...actual,
    open: (async (...args: Parameters<FsPromises['open']>) => {
      const handle = await actual.open(...args)
      hooks.handles.push(handle)
      if (String(args[1] ?? 'r') === 'r') {
        const read = handle.read.bind(handle) as (
          ...a: unknown[]
        ) => Promise<{ bytesRead: number; buffer: Uint8Array }>
        handle.read = (async (...a: unknown[]) => {
          const out = await read(...a)
          if (hooks.tamper) {
            const target = a[0] as Uint8Array
            const offset = a[1] as number
            for (let i = 0; i < out.bytesRead; i++)
              target[offset + i] = (target[offset + i] ?? 0) ^ 0xff
          }
          return out
        }) as never
      }
      return handle
    }) as FsPromises['open'],
  }
})

// Passthrough spies on the real registry-backed API; the registry and every
// other export stay the actual module's.
vi.mock(
  '../../apps/farm/server/utils/library/organizer-source.ts',
  async (importOriginal) => {
    const actual = await importOriginal<SourceModule>()
    return {
      ...actual,
      readVerifiedRange: (
        ...args: Parameters<SourceModule['readVerifiedRange']>
      ) => {
        hooks.rangeLengths.push(args[2])
        hooks.events.push('range')
        hooks.onRange?.(hooks.rangeLengths.length)
        return actual.readVerifiedRange(...args)
      },
      rehashVerifiedSource: (
        ...args: Parameters<SourceModule['rehashVerifiedSource']>
      ) => {
        hooks.events.push('rehash')
        hooks.beforeRehash?.()
        return actual.rehashVerifiedSource(...args)
      },
    }
  },
)

const fs = await vi.importActual<FsPromises>('node:fs/promises')
const { createBlobStore } =
  await import('../../apps/farm/server/utils/library/blob-store.ts')
const {
  ORGANIZER_SOURCE_MAX_READ_BYTES,
  disposeVerifiedSource,
  openVerifiedLibrarySource,
  readVerifiedRange,
  retryOrganizerSourceCleanup,
} = await import('../../apps/farm/server/utils/library/organizer-source.ts')
const { readVerifiedLibraryMesh } =
  await import('../../apps/farm/server/utils/library/organizer-mesh.ts')
type VerifiedSource =
  import('../../apps/farm/server/utils/library/organizer-source.ts').VerifiedSource

// ---------------------------------------------------------------- fixture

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
 * Tiny 3MF: root object 10 places mesh 7 twice (components 0 and 1, same
 * matrix) and root build 0 is a direct mesh 5. Bed 0..100 mm, one plate.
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
const TINY_SHA = createHash('sha256').update(TINY).digest('hex')
const ID = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const ROTATED = [0, -1, 0, 10, 1, 0, 0, 20, 0, 0, 1, 0, 0, 0, 0, 1]
const COMPONENT = [1, 0, 0, 2, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const WORLD = [0, -1, 0, 10, 1, 0, 0, 22, 0, 0, 1, 0, 0, 0, 0, 1]

// ---------------------------------------------------------------- harness

let root = ''
let originalTmp: string | undefined
let store: Awaited<ReturnType<typeof createBlobStore>>
const owned: VerifiedSource[] = []

beforeEach(async () => {
  hooks.handles.length = 0
  hooks.tamper = false
  hooks.rangeLengths.length = 0
  hooks.onRange = null
  hooks.events.length = 0
  hooks.beforeRehash = null
  // Task-owned directory: blob store and private snapshots stay inside it.
  root = await fs.mkdtemp(join(tmpdir(), 'organizer-mesh-test-'))
  await fs.mkdir(join(root, 'snapshots'))
  originalTmp = process.env.TMPDIR
  process.env.TMPDIR = join(root, 'snapshots')
  store = await createBlobStore(join(root, 'library'))
})

afterEach(async () => {
  hooks.tamper = false
  for (const source of owned.splice(0)) await disposeVerifiedSource(source)
  process.env.TMPDIR = originalTmp
  if (originalTmp === undefined) delete process.env.TMPDIR
  expect(await retryOrganizerSourceCleanup()).toEqual({ pending: 0 })
  // Every handle closed and no snapshot left behind.
  for (const handle of hooks.handles) expect(handle.fd).toBe(-1)
  expect(await fs.readdir(join(root, 'snapshots'))).toEqual([])
  await fs.rmdir(join(root, 'snapshots'))
  // Remove only the known store layout; never a broad recursive delete.
  const library = join(root, 'library')
  for (const name of await fs.readdir(join(library, '.tmp')).catch(() => []))
    await fs.unlink(join(library, '.tmp', name))
  await fs.rmdir(join(library, '.tmp')).catch(() => {})
  for (const name of await fs.readdir(library)) {
    // The stored original is never modified by any read.
    expect((await fs.readFile(join(library, name))).equals(TINY)).toBe(true)
    await fs.unlink(join(library, name))
  }
  await fs.rmdir(library)
  await fs.rmdir(root)
})

async function open(): Promise<VerifiedSource> {
  const put = await store.put(Readable.from([Buffer.from(TINY)]))
  expect(put.sha256).toBe(TINY_SHA)
  const opened = await openVerifiedLibrarySource(
    store,
    {
      id: 'version-42',
      sha256: put.sha256,
      sizeBytes: put.size,
      storageLocation: 'server',
      kind: '3mf',
      deletedAt: null,
      purgedAt: null,
    },
    TINY_SHA,
  )
  if (!opened.ok) throw new Error(`expected a source, got ${opened.code}`)
  owned.push(opened.source)
  return opened.source
}

// ---------------------------------------------------------------- tests

describe('readVerifiedLibraryMesh', () => {
  test('binds literal geometry and identities to the registered version and digest', async () => {
    const source = await open()
    const result = await readVerifiedLibraryMesh(source, { plate: 1 })
    if (!result.ok) throw new Error(`expected success, got ${result.code}`)
    const mesh = result.mesh
    expect(mesh).toMatchObject({
      profile: 'library-mesh-v1',
      baseProfile: 'plate-model-v1',
      units: 'mm',
      binding: 'verified-source',
      sourceSHA: TINY_SHA,
      versionId: 'version-42',
      plate: 1,
      plateOriginMm: [0, 0],
    })
    expect(Object.keys(mesh).sort()).toEqual(
      [
        'baseProfile',
        'bedMm',
        'binding',
        'geometries',
        'instances',
        'plate',
        'plateOriginMm',
        'profile',
        'sourceSHA',
        'units',
        'versionId',
      ].sort(),
    )
    expect(mesh.geometries).toEqual([
      {
        partKey: '3d/3dmodel.model',
        objectId: '5',
        positionsMm: [0, 0, 0, 3, 0, 0, 0, 3, 0],
        indices: [0, 1, 2],
      },
      {
        partKey: '3d/3dmodel.model',
        objectId: '7',
        positionsMm: [0, 0, 0, 3, 0, 0, 0, 0, 3, 0, 3, 0],
        indices: [0, 1, 2, 0, 1, 3],
      },
    ])
    expect(mesh.instances.map((i) => i.key)).toEqual([
      {
        root: { buildIndex: 0, objectId: '5', occurrence: 0 },
        rootPartKey: '3d/3dmodel.model',
        component: { kind: 'direct' },
      },
      {
        root: { buildIndex: 1, objectId: '10', occurrence: 0 },
        rootPartKey: '3d/3dmodel.model',
        component: {
          kind: 'component',
          componentIndex: 0,
          partKey: '3d/3dmodel.model',
          objectId: '7',
        },
      },
      {
        root: { buildIndex: 1, objectId: '10', occurrence: 0 },
        rootPartKey: '3d/3dmodel.model',
        component: {
          kind: 'component',
          componentIndex: 1,
          partKey: '3d/3dmodel.model',
          objectId: '7',
        },
      },
    ])
    const [direct, first, second] = mesh.instances
    expect(direct?.geometryIndex).toBe(0)
    expect(direct?.componentTransform).toEqual(ID)
    expect(direct?.platePositionsMm).toEqual([50, 50, 0, 53, 50, 0, 50, 53, 0])
    for (const instance of [first, second]) {
      expect(instance?.geometryIndex).toBe(1)
      expect(instance?.buildTransform).toEqual(ROTATED)
      expect(instance?.componentTransform).toEqual(COMPONENT)
      expect(instance?.worldTransform).toEqual(WORLD)
      // Triangle 0 corners, then triangle 1's extra vertex (0,3,0) -> (7,22,0).
      expect(instance?.platePositionsMm).toEqual([
        10, 22, 0, 10, 25, 0, 10, 22, 3, 7, 22, 0,
      ])
    }
    // Repeated references remain separate instance records.
    expect(first).not.toBe(second)

    // Immutable, and no hidden source handle anywhere in the result.
    expect(Object.isFrozen(mesh)).toBe(true)
    expect(Object.isFrozen(mesh.geometries[1]?.indices)).toBe(true)
    expect(Object.isFrozen(first?.platePositionsMm)).toBe(true)
    expect(Object.getOwnPropertySymbols(mesh)).toEqual([])
    const text = JSON.stringify(mesh)
    expect(text).not.toContain('snapshot')
    expect(text).not.toContain(root)
    expect(Object.values(mesh)).not.toContain(source)

    // Bounded ranges, then exactly one full rehash after every read.
    expect(Math.max(...hooks.rangeLengths)).toBeLessThanOrEqual(
      ORGANIZER_SOURCE_MAX_READ_BYTES,
    )
    expect(hooks.events.filter((e) => e === 'rehash')).toHaveLength(1)
    expect(hooks.events.at(-1)).toBe('rehash')

    // The caller still owns the live token.
    expect(Buffer.from(await readVerifiedRange(source, 0, 4))).toEqual(
      TINY.subarray(0, 4),
    )
  })

  test('forged, copied and disposed tokens refuse without reading', async () => {
    const source = await open()
    const forged = [
      {} as VerifiedSource,
      { ...source } as VerifiedSource,
      Object.create(source) as VerifiedSource,
      JSON.parse(JSON.stringify(source)) as VerifiedSource,
      null as unknown as VerifiedSource,
    ]
    for (const fake of forged)
      expect(await readVerifiedLibraryMesh(fake, { plate: 1 })).toEqual({
        ok: false,
        code: 'unsupported-for-apply',
        reason: 'Esta versão não pode ser organizada no servidor.',
      })
    expect(hooks.rangeLengths).toEqual([])
    await disposeVerifiedSource(source)
    expect(await readVerifiedLibraryMesh(source, { plate: 1 })).toMatchObject({
      ok: false,
      code: 'cancelled',
    })
    expect(hooks.rangeLengths).toEqual([])
  })

  test('snapshot bytes changed after reading refuse source-changed at rehash', async () => {
    const source = await open()
    hooks.beforeRehash = () => {
      hooks.tamper = true
    }
    expect(await readVerifiedLibraryMesh(source, { plate: 1 })).toEqual({
      ok: false,
      code: 'source-changed',
      reason: 'O arquivo original mudou ou não confere com a versão revisada.',
    })
    expect(hooks.events.at(-1)).toBe('rehash')
  })

  test('snapshot bytes changed before reading never publish geometry', async () => {
    const source = await open()
    hooks.tamper = true
    const result = await readVerifiedLibraryMesh(source, { plate: 1 })
    expect(result.ok).toBe(false)
    expect('mesh' in result).toBe(false)
  })

  test('abort propagates before, during reads and before publish', async () => {
    const source = await open()
    const early = new AbortController()
    early.abort()
    expect(
      await readVerifiedLibraryMesh(
        source,
        { plate: 1 },
        { signal: early.signal },
      ),
    ).toMatchObject({ ok: false, code: 'cancelled' })
    expect(hooks.rangeLengths).toEqual([])

    const during = new AbortController()
    hooks.onRange = (call) => {
      if (call === 2) during.abort()
    }
    expect(
      await readVerifiedLibraryMesh(
        source,
        { plate: 1 },
        { signal: during.signal },
      ),
    ).toMatchObject({ ok: false, code: 'cancelled' })
    expect(hooks.events).not.toContain('rehash')

    hooks.onRange = null
    const late = new AbortController()
    hooks.beforeRehash = () => late.abort()
    expect(
      await readVerifiedLibraryMesh(
        source,
        { plate: 1 },
        { signal: late.signal },
      ),
    ).toMatchObject({ ok: false, code: 'cancelled' })

    // Cancellation leaves the caller's token live and intact.
    hooks.beforeRehash = null
    expect(await readVerifiedLibraryMesh(source, { plate: 1 })).toMatchObject({
      ok: true,
    })
  })

  test('reader refusals pass through with their pt-BR reason', async () => {
    const source = await open()
    expect(
      await readVerifiedLibraryMesh(
        source,
        { plate: 1 },
        { limits: { maxExpandedTriangles: 1 } },
      ),
    ).toEqual({
      ok: false,
      code: 'limit-exceeded',
      reason: 'O projeto excede um limite de leitura.',
    })
    expect(hooks.events).not.toContain('rehash')
  })
})
