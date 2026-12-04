import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { withNetworkGuard } from '../../packages/sim-tools/src/mocks/network-guard.ts'
import type { PrintFileMetadata } from '../../packages/shared/src/print-file/metadata.ts'
import {
  BlobStoreError,
  createBlobStore,
  type BlobStore,
} from '../../apps/farm/server/utils/library/blob-store.ts'
import {
  LIBRARY_MAX_UPLOAD_BYTES,
  libraryRoutes,
  type ConnectorLibraryRelay,
  type LibraryOperation,
  type LibraryRuntime,
  type LibraryStore,
} from '../../apps/farm/server/utils/library/routes.ts'
import {
  DEFAULT_TAG_SUGGESTION_LIMIT,
  PostgresLibrary,
  type LibraryItem,
  type LibraryItemMetadata,
  type LibraryLocation,
  type LibrarySettings,
  type LibraryVersion,
  type StorageMode,
} from '../../apps/farm/server/utils/library/store.ts'
import type { Sql } from 'postgres'
import type { AuthRuntime } from '../../apps/farm/server/utils/auth/runtime.ts'
import { serveTestServer, type TestServer } from './serve.ts'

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

const farmA = '11111111-1111-4111-8111-111111111111'
const farmB = '22222222-2222-4222-8222-222222222222'
const agentId = '33333333-3333-4333-8333-333333333333'
const origin = 'https://farm.test'
const auth = {
  origin,
  idleTimeoutMs: 100,
  credentials: { consumeLimit: vi.fn(async () => true) },
} as unknown as AuthRuntime

const roles: Record<string, Record<string, string>> = {
  owner: { [farmA]: 'owner' },
  admin: { [farmA]: 'admin' },
  operator: { [farmA]: 'operator' },
  viewer: { [farmA]: 'viewer' },
  outsider: { [farmB]: 'owner' },
  stranger: {},
}
const MANAGERS = ['owner', 'admin']
const WRITERS = ['owner', 'admin', 'operator']

/** In-process stand-in for PostgresLibrary with the same role, mode, dedupe and paging rules. */
type FakeItem = LibraryItem & { farmId: string }
type FakeVersion = LibraryVersion & { farmId: string }

class FakeLibrary {
  requestReplay: LibraryStore['requestReplay'] = async () => ({
    ok: false,
    reason: 'storage-unavailable',
  })

  settings = new Map<string, LibrarySettings>()
  items: FakeItem[] = []
  versions: FakeVersion[] = []
  blobs = new Map<
    string,
    { size: number; location: StorageMode; agentId: string | null }
  >()
  agents = new Set([agentId])
  tick = 0
  /** Runs between the mode check and the insert, to simulate a concurrent switch. */
  beforeAdd: (() => void) | undefined
  readonly calls: string[] = []
  metadata = new Map<string, { notes: string; metadataRevision: number }>()
  metadataAudit: {
    itemId: string
    fields: string[]
    prior: number
    next: number
  }[] = []

  getItemMetadata: LibraryStore['getItemMetadata'] = async (input) => {
    this.calls.push('getItemMetadata')
    if (!this.role(input)) return { ok: false, reason: 'forbidden' }
    const item = this.items.find(
      (i) => i.id === input.itemId && i.farmId === input.farmId,
    )
    if (!item) return { ok: false, reason: 'not-found' }
    const { farmId: _farmId, ...identity } = item
    return { ok: true, item: { ...identity, ...this.metadata.get(item.id)! } }
  }
  updateItemMetadata: LibraryStore['updateItemMetadata'] = async (input) => {
    this.calls.push('updateItemMetadata')
    const role = this.role(input)
    if (!role) return { ok: false, reason: 'forbidden' }
    if (!MANAGERS.includes(role)) return { ok: false, reason: 'denied' }
    const item = this.items.find(
      (i) => i.id === input.itemId && i.farmId === input.farmId,
    )
    if (!item) return { ok: false, reason: 'not-found' }
    const current = this.metadata.get(item.id)!
    const patch = input.metadata
    if (patch.expectedMetadataRevision !== current.metadataRevision)
      return { ok: false, reason: 'stale-revision' }
    if (patch.title !== undefined) item.title = patch.title
    if (patch.tags !== undefined) item.tags = [...patch.tags]
    const next = {
      notes: patch.notes ?? current.notes,
      metadataRevision: current.metadataRevision + 1,
    }
    this.metadata.set(item.id, next)
    this.metadataAudit.push({
      itemId: item.id,
      fields: ['title', 'tags', 'notes'].filter((field) =>
        Object.hasOwn(patch, field),
      ),
      prior: current.metadataRevision,
      next: next.metadataRevision,
    })
    const { farmId: _farmId, ...identity } = item
    return { ok: true, item: { ...identity, ...next } }
  }

  private modeOf(farm: string): LibrarySettings {
    return (
      this.settings.get(farm) ?? {
        storageMode: 'connector',
        quotaBytes: 21_474_836_480,
        retentionDays: 30,
        keepVersions: null,
      }
    )
  }
  private role(input: { sessionRecordId: string; farmId: string }) {
    return roles[input.sessionRecordId]?.[input.farmId]
  }
  private locations(farm: string): LibraryLocation[] {
    const rows = new Map<string, LibraryLocation>()
    for (const [key, b] of this.blobs) {
      if (!key.startsWith(farm)) continue
      const id = `${b.location}:${b.agentId}`
      const row = rows.get(id) ?? {
        location: b.location,
        agentId: b.agentId,
        files: 0,
        bytes: 0,
      }
      rows.set(id, { ...row, files: row.files + 1, bytes: row.bytes + b.size })
    }
    return [...rows.values()]
  }

  getSettings: LibraryStore['getSettings'] = async (input) => {
    const role = this.role(input)
    if (!role) return { ok: false, reason: 'forbidden' }
    return {
      ok: true,
      settings: this.modeOf(input.farmId),
      locations: this.locations(input.farmId),
      canManage: MANAGERS.includes(role),
    }
  }
  setSettings: LibraryStore['setSettings'] = async (input) => {
    const role = this.role(input)
    if (!role) return { ok: false, reason: 'forbidden' }
    if (!MANAGERS.includes(role)) return { ok: false, reason: 'denied' }
    const next = {
      ...this.modeOf(input.farmId),
      ...(input.storageMode ? { storageMode: input.storageMode } : {}),
      ...(input.quotaBytes !== undefined
        ? { quotaBytes: input.quotaBytes }
        : {}),
      ...(input.retentionDays !== undefined
        ? { retentionDays: input.retentionDays }
        : {}),
      ...(input.keepVersions !== undefined
        ? { keepVersions: input.keepVersions }
        : {}),
    }
    this.settings.set(input.farmId, next)
    return {
      ok: true,
      settings: next,
      locations: this.locations(input.farmId),
    }
  }
  getUsage: LibraryStore['getUsage'] = async (input) =>
    this.role(input)
      ? {
          ok: true,
          usage: {
            mode: this.modeOf(input.farmId).storageMode,
            usedBytes: 7,
            quotaBytes: 100,
            availableBytes: 93,
            connectors: [],
            unreported: false,
          },
        }
      : { ok: false, reason: 'forbidden' }
  discardUnused: LibraryStore['discardUnused'] = async (file, discard) => {
    const kept = this.blobs.get(`${file.farmId}:${file.sha256}`)
    if (!kept || kept.agentId !== (file.agentId ?? null)) await discard()
  }
  uploadContext: LibraryStore['uploadContext'] = async (input) => {
    this.calls.push('uploadContext')
    const role = this.role(input)
    if (!role) return { ok: false, reason: 'forbidden' }
    if (!WRITERS.includes(role)) return { ok: false, reason: 'denied' }
    const settings = this.modeOf(input.farmId)
    if (settings.storageMode === 'connector') {
      if (!input.agentId) return { ok: false, reason: 'invalid-input' }
      if (!this.agents.has(input.agentId))
        return { ok: false, reason: 'forbidden' }
    }
    return { ok: true, settings }
  }
  addVersion = async (
    input: Parameters<LibraryStore['addVersion']>[0],
  ): Promise<Awaited<ReturnType<LibraryStore['addVersion']>>> => {
    this.calls.push('addVersion')
    const role = this.role(input)
    if (!role) return { ok: false, reason: 'forbidden' }
    if (!WRITERS.includes(role)) return { ok: false, reason: 'denied' }
    const v = input.version
    const farm = input.farmId
    this.beforeAdd?.()
    const settings = this.modeOf(farm)
    if (settings.storageMode !== v.location)
      return { ok: false, reason: 'mode-mismatch' }
    const key = `${farm}:${v.sha256}`
    const existing = this.blobs.get(key)
    if (!existing) {
      const used = [...this.blobs]
        .filter(([k, b]) => k.startsWith(farm) && b.location === 'server')
        .reduce((sum, [, b]) => sum + b.size, 0)
      if (v.location === 'server' && used + v.sizeBytes > settings.quotaBytes)
        return {
          ok: false,
          reason: 'quota-exceeded',
          message: 'Cota da biblioteca excedida no servidor.',
        }
      this.blobs.set(key, {
        size: v.sizeBytes,
        location: v.location,
        agentId: v.agentId ?? null,
      })
    }
    let item = this.items.find((i) => i.id === v.itemId && i.farmId === farm)
    if (v.itemId && !item) return { ok: false, reason: 'not-found' }
    if (!item) {
      item = {
        id: randomUUID(),
        farmId: farm,
        title: v.title!,
        tags: v.tags ?? [],
        archived: false,
        createdAt: ++this.tick,
      }
      this.items.push(item)
      this.metadata.set(item.id, { notes: v.notes ?? '', metadataRevision: 0 })
    }
    const blob = existing ?? this.blobs.get(key)!
    const version = {
      farmId: farm,
      id: randomUUID(),
      itemId: item.id,
      versionNumber:
        this.versions.filter((x) => x.itemId === item.id).length + 1,
      sha256: v.sha256,
      sizeBytes: v.sizeBytes,
      storageLocation: blob.location,
      agentId: blob.agentId,
      originalName: v.originalName,
      kind: v.kind,
      plateCount: v.plateCount,
      metadata: v.metadata as PrintFileMetadata,
      hasThumbnail: Boolean((v.metadata as PrintFileMetadata).thumbnail),
      notes: v.notes ?? '',
      uploadedBy: input.sessionRecordId,
      createdAt: this.tick,
      deletedAt: null,
      purgedAt: null,
    }
    this.versions.push(version)
    return {
      ok: true,
      item,
      version,
      deduplicated: existing !== undefined,
      orphanedServerCopy:
        existing?.location === 'connector' && v.location === 'server',
    }
  }
  searchItems = async (input: Parameters<LibraryStore['searchItems']>[0]) => {
    if (!this.role(input)) return { ok: false, reason: 'forbidden' }
    const f = input.search ?? {}
    const has = (value: string | undefined, part: string) =>
      (value ?? '').toLowerCase().includes(part.toLowerCase())
    const limit = input.limit ?? 50
    const rows = this.items
      .filter((i) => i.farmId === input.farmId)
      .map((item) => ({
        item,
        latest: this.versions
          .filter((x) => x.itemId === item.id && x.deletedAt === null)
          .sort((a, b) => b.versionNumber - a.versionNumber)[0],
      }))
      .filter(
        (r): r is { item: FakeItem; latest: FakeVersion } =>
          r.latest !== undefined,
      )
      .filter(({ item, latest }) => {
        const tools = latest.metadata.tools ?? []
        return (
          (!f.title || has(item.title, f.title)) &&
          (!f.tag ||
            item.tags.some((t) => t.toLowerCase() === f.tag!.toLowerCase())) &&
          (!f.printerModel ||
            has(latest.metadata.printerModel, f.printerModel)) &&
          (!f.slicer || has(latest.metadata.slicer, f.slicer)) &&
          (!f.material ||
            tools.some(
              (t) =>
                t.filamentType?.toLowerCase() === f.material!.toLowerCase(),
            )) &&
          (f.nozzle === undefined ||
            tools.some((t) => t.nozzleDiameter === f.nozzle))
        )
      })
      .filter(
        ({ item }) =>
          !input.after ||
          item.createdAt < input.after.createdAt ||
          (item.createdAt === input.after.createdAt &&
            item.id > input.after.id),
      )
      .sort(
        (a, b) =>
          b.item.createdAt - a.item.createdAt ||
          (a.item.id < b.item.id ? -1 : 1),
      )
    const page = rows.slice(0, limit)
    const last = page[page.length - 1]
    return {
      ok: true,
      items: page.map(({ item, latest }) => ({
        ...item,
        latest: { ...latest, metadata: stripThumb(latest.metadata) },
      })),
      next:
        rows.length > limit && last
          ? { createdAt: last.item.createdAt, id: last.item.id }
          : null,
    }
  }
  getTagSuggestions: LibraryStore['getTagSuggestions'] = async (input) => {
    this.calls.push('getTagSuggestions')
    if (!this.role(input)) return { ok: false, reason: 'forbidden' }
    const prefix = (input.prefix ?? '').trim().toLowerCase()
    const limit = input.limit ?? DEFAULT_TAG_SUGGESTION_LIMIT
    // An item counts when it has a live version with its blob, as the search does.
    const visible = this.items
      .filter((item) => item.farmId === input.farmId)
      .filter((item) =>
        this.versions.some((version) => {
          if (version.itemId !== item.id || version.deletedAt !== null)
            return false
          const blob = this.blobs.get(`${version.farmId}:${version.sha256}`)
          return (
            blob !== undefined &&
            blob.location === version.storageLocation &&
            blob.agentId === version.agentId
          )
        }),
      )
    const tags = [
      ...new Set(
        visible
          .flatMap((item) => item.tags)
          .filter((tag) => tag.toLowerCase().startsWith(prefix)),
      ),
    ]
    // Case-folded first, then the stored text, like the SQL order.
    tags.sort((a, b) => {
      const folded = a.toLowerCase()
      const other = b.toLowerCase()
      if (folded !== other) return folded < other ? -1 : 1
      return a < b ? -1 : 1
    })
    return { ok: true, tags: tags.slice(0, limit) }
  }
  getVersion: LibraryStore['getVersion'] = async (input) => {
    if (!this.role(input)) return { ok: false, reason: 'forbidden' }
    const version = this.versions.find(
      (v) =>
        v.id === input.versionId &&
        v.farmId === input.farmId &&
        v.deletedAt === null,
    )
    const item = this.items.find((i) => i.id === version?.itemId)
    return version && item
      ? { ok: true, version, item }
      : { ok: false, reason: 'not-found' }
  }
  getVersionBySha256: LibraryStore['getVersionBySha256'] = async (input) => {
    if (!this.role(input)) return { ok: false, reason: 'forbidden' }
    const version = this.versions.find(
      (v) =>
        v.sha256 === input.sha256 &&
        v.farmId === input.farmId &&
        v.deletedAt === null,
    )
    const item = this.items.find((i) => i.id === version?.itemId)
    return version && item
      ? { ok: true, version, item }
      : { ok: false, reason: 'not-found' }
  }
  listVersions: LibraryStore['listVersions'] = async (input) => {
    if (!this.role(input)) return { ok: false, reason: 'forbidden' }
    return {
      ok: true,
      versions: this.versions
        .filter(
          (v) =>
            v.farmId === input.farmId &&
            v.itemId === input.itemId &&
            v.deletedAt === null,
        )
        .sort((a, b) => b.versionNumber - a.versionNumber),
    }
  }
  softDeleteVersion: LibraryStore['softDeleteVersion'] = async (input) => {
    const role = this.role(input)
    if (!role) return { ok: false, reason: 'forbidden' }
    if (!MANAGERS.includes(role)) return { ok: false, reason: 'denied' }
    const version = this.versions.find(
      (v) =>
        v.id === input.versionId &&
        v.farmId === input.farmId &&
        v.deletedAt === null,
    )
    if (!version) return { ok: false, reason: 'not-found' }
    version.deletedAt = 1_000
    return { ok: true, deletedAt: 1_000 }
  }
}

function stripThumb(metadata: PrintFileMetadata): PrintFileMetadata {
  const { thumbnail: _thumbnail, ...rest } = metadata
  return rest
}

/** The Connector's own disk: the relay is the only place its bytes exist. */
class FakeConnector implements ConnectorLibraryRelay {
  files = new Map<string, Buffer>()
  discarded: string[] = []
  down = false
  async put(input: Parameters<ConnectorLibraryRelay['put']>[0]) {
    if (this.down) throw new Error('connector offline')
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of input.body) {
      size += chunk.byteLength
      if (size > input.maxBytes) throw new BlobStoreError('too-large', 'big')
      chunks.push(Buffer.from(chunk))
    }
    const data = Buffer.concat(chunks)
    const sha256 = createHash('sha256').update(data).digest('hex')
    const created = !this.files.has(sha256)
    this.files.set(sha256, data)
    return { sha256, size, created }
  }
  async read(input: Parameters<ConnectorLibraryRelay['read']>[0]) {
    const data = this.files.get(input.sha256)
    if (!data) throw new Error('missing')
    return data.subarray(input.offset, input.offset + input.length)
  }
  async discard(input: { sha256: string }) {
    this.discarded.push(input.sha256)
    this.files.delete(input.sha256)
  }
}

// --- fixtures

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const gcode = (
  tag: string,
  over: {
    model?: string
    slicer?: string
    nozzle?: number
    material?: string
  } = {},
) =>
  Buffer.from(
    `; generated by ${over.slicer ?? 'OrcaSlicer'} 2.1\n; printer_model = ${over.model ?? 'Ender 3'}\n; nozzle_diameter = ${over.nozzle ?? 0.4}\n; filament_type = ${over.material ?? 'PLA'}\n; filament used [g] = 2\n; layer_height = 0.2\nG1 X1 ; ${tag}\n`,
  )

function zip(files: Record<string, Buffer | string>): Buffer {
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
    const head = Buffer.alloc(46)
    head.writeUInt32LE(0x02014b50, 0)
    head.writeUInt16LE(20, 4)
    head.writeUInt16LE(20, 6)
    head.writeUInt16LE(8, 10)
    head.writeUInt32LE(crc32(data), 16)
    head.writeUInt32LE(body.length, 20)
    head.writeUInt32LE(data.length, 24)
    head.writeUInt16LE(name.length, 28)
    head.writeUInt32LE(offset, 42)
    central.push(head, name)
    parts.push(local, name, body)
    offset += 30 + name.length + body.length
  }
  const directory = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(central.length / 2, 8)
  eocd.writeUInt16LE(central.length / 2, 10)
  eocd.writeUInt32LE(directory.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, directory, eocd])
}
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('plate-image'),
])
const threeMf = (tag: string) =>
  zip({
    '[Content_Types].xml': '<Types/>',
    '3D/3dmodel.model': `<model>${tag}</model>`,
    'Metadata/project_settings.config': JSON.stringify({
      printer_model: 'Bambu Lab X1',
      nozzle_diameter: ['0.4'],
      filament_type: ['PETG'],
      filament_colour: ['#00FF00'],
    }),
    'Metadata/slice_info.config': `<config><header><header_item key="X-BBL-Client-Type" value="slicer"/><header_item key="X-BBL-Client-Version" value="01.10"/></header><plate><metadata key="index" value="1"/><metadata key="prediction" value="600"/><filament id="1" type="PETG" color="#00FF00" used_g="3"/></plate></config>`,
    'Metadata/plate_1.gcode':
      '; generated by BambuStudio 01.10\n; layer_height = 0.2\n',
    'Metadata/plate_1.png': PNG,
  })

// --- harness

let dir: string
let server: TestServer | undefined
let store: FakeLibrary
let connector: FakeConnector
let blobs: BlobStore
let runtime: LibraryRuntime

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'library-routes-'))
  store = new FakeLibrary()
  connector = new FakeConnector()
  blobs = await createBlobStore(dir)
  runtime = {
    store: store as unknown as LibraryStore,
    blobs,
    relay: connector,
  }
})
afterEach(async () => {
  try {
    await server?.stop()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  server = undefined
})

const files = async () => (await readdir(dir)).filter((n) => n !== '.tmp')

/** Same routing the Nuxt file names give: method + path pick the operation. */
function operation(
  method: string,
  segments: string[],
): {
  op: LibraryOperation
  target: { versionId?: string; itemId?: string }
} | null {
  const [a, b, c] = segments
  if (!a) {
    if (method === 'GET') return { op: 'list', target: {} }
    if (method === 'POST') return { op: 'upload', target: {} }
  } else if (a === 'replay-requests' && !b && method === 'POST') {
    return { op: 'replay-request', target: {} }
  } else if (a === 'replay-source' && !b && method === 'GET') {
    return { op: 'replay-source', target: {} }
  } else if (a === 'settings' && !b) {
    if (method === 'GET') return { op: 'settings', target: {} }
    if (method === 'PUT') return { op: 'settings-update', target: {} }
  } else if (a === 'tags' && !b && method === 'GET') {
    return { op: 'tags', target: {} }
  } else if (a === 'items' && b && !c) {
    if (method === 'GET') return { op: 'item-metadata', target: { itemId: b } }
    if (method === 'PATCH')
      return { op: 'item-metadata-update', target: { itemId: b } }
  } else if (a === 'versions' && b && !c) {
    if (method === 'GET') return { op: 'get', target: { versionId: b } }
    if (method === 'DELETE') return { op: 'delete', target: { versionId: b } }
  } else if (a === 'versions' && b && c === 'thumbnail' && method === 'GET')
    return { op: 'thumbnail', target: { versionId: b } }
  else if (a === 'items' && b && c === 'versions' && method === 'GET')
    return { op: 'versions', target: { itemId: b } }
  return null
}

async function handle(request: Request, rt: LibraryRuntime) {
  const [, , , farmId = '', , ...rest] = new URL(request.url).pathname.split(
    '/',
  )
  const route = operation(request.method, rest)
  const event = {
    req: request,
    res: { headers: new Headers(), status: undefined as number | undefined },
  } as unknown as Parameters<typeof libraryRoutes>[0]
  try {
    if (!route) throw Object.assign(new Error('nope'), { status: 405 })
    const body = await libraryRoutes(
      event,
      route.op,
      { farmId, ...route.target },
      { auth, runtime: rt },
    )
    const headers = new Headers(event.res.headers)
    if (body instanceof Response) {
      body.headers.forEach((v, k) => headers.set(k, v))
      return new Response(
        body.status === 304 ? null : await body.arrayBuffer(),
        {
          status: body.status,
          headers,
        },
      )
    }
    headers.set('content-type', 'application/json')
    return new Response(JSON.stringify(body), {
      status: (event.res as { status?: number }).status ?? 200,
      headers,
    })
  } catch (error) {
    const { status = 500, message } = error as {
      status?: number
      message?: string
    }
    return new Response(JSON.stringify({ status, message }), { status })
  }
}

async function serve(rt: LibraryRuntime = runtime) {
  const previous = server
  await previous?.stop()
  if (previous) await expect(fetch(previous.url)).rejects.toThrow()
  server = await withNetworkGuard(() =>
    serveTestServer((request) => handle(request, rt)),
  )
}

interface Call {
  farm?: string
  as?: string | null
  query?: Record<string, string | string[]>
  body?: BodyInit | object
  type?: string
  headers?: Record<string, string>
}
async function call(method: string, path: string, c: Call = {}) {
  if (!server) await serve()
  const url = new URL(
    `/api/farms/${c.farm ?? farmA}/library${path}`,
    server!.url,
  )
  for (const [k, v] of Object.entries(c.query ?? {}))
    for (const item of [v].flat()) url.searchParams.append(k, item)
  const json =
    c.body !== undefined &&
    !(c.body instanceof Uint8Array) &&
    typeof c.body === 'object'
  const response = await fetch(url, {
    method,
    headers: {
      ...(c.as === null ? {} : { cookie: `session=${c.as ?? 'owner'}` }),
      ...(method === 'GET' ? {} : { origin }),
      ...(c.body !== undefined
        ? {
            'content-type':
              c.type ??
              (json ? 'application/json' : 'application/octet-stream'),
          }
        : {}),
      ...c.headers,
    },
    ...(c.body === undefined
      ? {}
      : { body: (json ? JSON.stringify(c.body) : c.body) as BodyInit }),
  })
  const type = response.headers.get('content-type') ?? ''
  return {
    status: response.status,
    headers: response.headers,
    text: type.includes('json') ? undefined : undefined,
    json: async <T = any>() => (await response.json()) as T, // eslint-disable-line @typescript-eslint/no-explicit-any
    bytes: async () => Buffer.from(await response.arrayBuffer()),
  }
}

type Uploaded = {
  item: LibraryItem
  version: LibraryVersion
  deduplicated: boolean
}
async function put(
  data: Buffer,
  name: string,
  over: Call & { query?: Record<string, string | string[]> } = {},
) {
  return call('POST', '', {
    ...over,
    body: data,
    query: { name, ...over.query },
  })
}
const useServerMode = () =>
  call('PUT', '/settings', { body: { storageMode: 'server' } })
const useConnectorUpload = { agentId }

describe('storage mode setting', () => {
  test('defaults to Connector mode and tells each role whether it can manage', async () => {
    for (const [who, canManage] of [
      ['owner', true],
      ['admin', true],
      ['operator', false],
      ['viewer', false],
    ] as const) {
      const response = await call('GET', '/settings', { as: who })
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body).toMatchObject({
        settings: {
          storageMode: 'connector',
          quotaBytes: 21_474_836_480,
          retentionDays: 30,
        },
        canManage,
      })
      // Used and available space is shown to the people who manage the farm.
      expect(body.usage?.availableBytes).toBe(canManage ? 93 : undefined)
    }
  })

  test('only owner and admin change it', async () => {
    for (const who of ['owner', 'admin'] as const)
      expect(
        (
          await call('PUT', '/settings', {
            as: who,
            body: { storageMode: 'server' },
          })
        ).status,
      ).toBe(200)
    for (const who of ['operator', 'viewer'] as const) {
      expect(
        (
          await call('PUT', '/settings', {
            as: who,
            body: { storageMode: 'connector' },
          })
        ).status,
      ).toBe(403)
    }
    expect(store.settings.get(farmA)?.storageMode).toBe('server')
  })

  test('keeps the newest N versions setting and clears it with null', async () => {
    const set = await call('PUT', '/settings', { body: { keepVersions: 5 } })
    expect((await set.json()).settings.keepVersions).toBe(5)
    const cleared = await call('PUT', '/settings', {
      body: { keepVersions: null },
    })
    expect((await cleared.json()).settings.keepVersions).toBeNull()
  })

  test('rejects unknown, invalid and unbounded input', async () => {
    for (const body of [
      { storageMode: 'cloud' },
      { storageMode: 'server', extra: true },
      { quotaBytes: -1 },
      { retentionDays: 0 },
      { retentionDays: 4000 },
      { keepVersions: 0 },
    ])
      expect((await call('PUT', '/settings', { body })).status).toBe(400)
    expect(
      (
        await call('PUT', '/settings', {
          body: Buffer.from('x'),
          type: 'text/plain',
        })
      ).status,
    ).toBe(400)
  })

  test('a switch keeps and reports where each earlier file is', async () => {
    const first = await put(gcode('one'), 'one.gcode', {
      query: useConnectorUpload,
    })
    expect(first.status).toBe(201)
    const switched = await useServerMode()
    expect(switched.status).toBe(200)
    expect((await switched.json()).locations).toEqual([
      { location: 'connector', agentId, files: 1, bytes: gcode('one').length },
    ])
    const second = await put(gcode('two'), 'two.gcode')
    expect(second.status).toBe(201)
    const report = await (await call('GET', '/settings')).json()
    expect(report.settings.storageMode).toBe('server')
    expect(report.locations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ location: 'connector', agentId, files: 1 }),
        expect.objectContaining({
          location: 'server',
          agentId: null,
          files: 1,
        }),
      ]),
    )
    const list = await (await call('GET', '', { as: 'viewer' })).json()
    expect(
      list.items
        .map((i: { latest: LibraryVersion }) => i.latest.storageLocation)
        .sort(),
    ).toEqual(['connector', 'server'])
    // Nothing moved: the earlier bytes are still on the Connector only.
    expect(connector.files.has(sha(gcode('one')))).toBe(true)
    expect(await files()).toEqual([sha(gcode('two'))])
  })
})

describe('upload in server mode', () => {
  beforeEach(async () => {
    await useServerMode()
  })

  test.each(['owner', 'admin', 'operator'])(
    '%s uploads and the file is parsed',
    async (who) => {
      const data = gcode(`by-${who}`, { model: 'Ender 3 V3', material: 'PETG' })
      const response = await put(data, 'Benchy.GCODE', {
        as: who,
        query: { tag: ['teste', 'pla'] },
      })
      expect(response.status).toBe(201)
      const body = await response.json<Uploaded>()
      expect(body.item).toMatchObject({
        title: 'Benchy',
        tags: ['teste', 'pla'],
      })
      expect(body.version).toMatchObject({
        versionNumber: 1,
        sha256: sha(data),
        sizeBytes: data.length,
        storageLocation: 'server',
        agentId: null,
        kind: 'gcode',
        uploadedBy: who,
        metadata: {
          slicer: 'OrcaSlicer',
          printerModel: 'Ender 3 V3',
          tools: [{ nozzleDiameter: 0.4, filamentType: 'PETG' }],
        },
      })
      expect(await files()).toContain(sha(data))
      expect(response.headers.get('cache-control')).toBe('no-store')
    },
  )

  test('a viewer is refused before the file is read or stored', async () => {
    const response = await put(gcode('v'), 'v.gcode', { as: 'viewer' })
    expect(response.status).toBe(403)
    expect(await files()).toEqual([])
    expect(store.calls).not.toContain('addVersion')
  })

  test('same bytes add a version without a second file; itemId adds a version', async () => {
    const data = gcode('same')
    const first = await (
      await put(data, 'a.gcode', { query: { title: 'Peça A' } })
    ).json<Uploaded>()
    const again = await (
      await put(data, 'a.gcode', { query: { itemId: first.item.id } })
    ).json<Uploaded>()
    expect(again.deduplicated).toBe(true)
    expect(again.version).toMatchObject({
      versionNumber: 2,
      itemId: first.item.id,
    })
    expect(await files()).toEqual([sha(data)])
    const newer = await (
      await put(gcode('newer'), 'a.gcode', { query: { itemId: first.item.id } })
    ).json<Uploaded>()
    expect(newer.version.versionNumber).toBe(3)
    const versions = await (
      await call('GET', `/items/${first.item.id}/versions`, { as: 'viewer' })
    ).json()
    expect(
      versions.versions.map((v: LibraryVersion) => v.versionNumber),
    ).toEqual([3, 2, 1])
  })

  test('3MF is parsed, with a thumbnail served separately', async () => {
    const response = await put(threeMf('p'), 'projeto.3mf')
    expect(response.status).toBe(201)
    const { version } = await response.json<Uploaded>()
    expect(version).toMatchObject({
      kind: '3mf',
      plateCount: 1,
      hasThumbnail: true,
      metadata: {
        slicer: 'Bambu Studio',
        printerModel: 'Bambu Lab X1',
        tools: [
          { nozzleDiameter: 0.4, filamentType: 'PETG', filamentGrams: 3 },
        ],
      },
    })
    expect(version.metadata.thumbnail).toBeUndefined()
  })

  test('refuses bad names, types, sizes and unparseable files, leaving nothing behind', async () => {
    expect((await put(gcode('x'), 'x.stl')).status).toBe(415)
    expect(
      (
        await call('POST', '', {
          body: gcode('x'),
          query: { name: 'x.gcode' },
          type: 'text/plain',
        })
      ).status,
    ).toBe(415)
    expect((await call('POST', '', { body: gcode('x') })).status).toBe(400)
    expect(
      (await put(gcode('x'), 'x.gcode', { query: { extra: '1' } })).status,
    ).toBe(400)
    expect(
      (await put(gcode('x'), 'x.gcode', { query: { itemId: 'nope' } })).status,
    ).toBe(400)
    expect(
      (await put(gcode('x'), 'x.gcode', { query: { notes: 'a\u0000b' } }))
        .status,
    ).toBe(400)
    const bad = await put(Buffer.from('not a zip'), 'bad.3mf')
    expect(bad.status).toBe(422)
    expect(await files()).toEqual([])
    expect(store.items).toHaveLength(0)
  })

  test('keeps upload notes as sent, including line breaks, tabs and other controls', async () => {
    const notes = '  linha 1\r\n\tcoluna\u0007\u001f  '
    const response = await put(gcode('notes'), 'notes.gcode', {
      query: { notes },
    })
    expect(response.status).toBe(201)
    expect(store.versions.at(-1)?.notes).toBe(notes)
    expect(
      (await put(gcode('plain'), 'plain.gcode')).status,
    ).toBe(201)
    expect(store.versions.at(-1)?.notes).toBe('')
  })

  test('the 512 MiB cap is checked on the header and while streaming', async () => {
    const request = new Request(
      `https://farm.test/api/farms/${farmA}/library?name=big.gcode`,
      {
        method: 'POST',
        headers: {
          cookie: 'session=owner',
          origin,
          'content-type': 'application/octet-stream',
          'content-length': String(LIBRARY_MAX_UPLOAD_BYTES + 1),
        },
        body: 'x',
      },
    )
    expect((await handle(request, runtime)).status).toBe(413)
    const tooLarge: LibraryRuntime = {
      ...runtime,
      blobs: {
        read: blobs.read,
        remove: blobs.remove,
        put: async (source, options) => {
          expect(options?.maxBytes).toBe(LIBRARY_MAX_UPLOAD_BYTES)
          for await (const _chunk of source) break
          throw new BlobStoreError('too-large', 'too large')
        },
      },
    }
    await serve(tooLarge)
    expect((await put(gcode('x'), 'x.gcode')).status).toBe(413)
    expect(store.calls).not.toContain('addVersion')
  })

  test('quota and a mode change mid-upload refuse and discard the new file', async () => {
    await call('PUT', '/settings', { body: { quotaBytes: 10 } })
    const quota = await put(gcode('q'), 'q.gcode')
    expect(quota.status).toBe(507)
    expect((await quota.json()).message).toBe(
      'Cota da biblioteca excedida no servidor.',
    )
    await call('PUT', '/settings', { body: { quotaBytes: 1_000_000 } })
    store.beforeAdd = () =>
      store.settings.set(farmA, {
        ...store.settings.get(farmA)!,
        storageMode: 'connector',
      })
    const raced = await put(gcode('r'), 'r.gcode')
    expect(raced.status).toBe(409)
    expect(await files()).toEqual([])
    expect(store.items).toHaveLength(0)
  })

  test('without a server directory the upload is refused, not lost', async () => {
    await serve({ store: runtime.store })
    expect((await put(gcode('x'), 'x.gcode')).status).toBe(503)
  })

  test('a copy already on a Connector makes the new server file surplus', async () => {
    const data = gcode('on-connector')
    await call('PUT', '/settings', { body: { storageMode: 'connector' } })
    await put(data, 'c.gcode', { query: useConnectorUpload })
    await useServerMode()
    const again = await put(data, 'c.gcode')
    expect((await again.json<Uploaded>()).version.storageLocation).toBe(
      'connector',
    )
    expect(await files()).toEqual([])
  })
})

describe('upload in Connector mode', () => {
  test('relays the bytes and keeps none on the server', async () => {
    const data = gcode('relay')
    const response = await put(data, 'r.gcode', {
      as: 'operator',
      query: useConnectorUpload,
    })
    expect(response.status).toBe(201)
    const { version } = await response.json<Uploaded>()
    expect(version).toMatchObject({
      storageLocation: 'connector',
      agentId,
      sha256: sha(data),
    })
    expect(connector.files.get(sha(data))).toEqual(data)
    expect(await files()).toEqual([])
    const third = await put(threeMf('relay'), 'p.3mf', {
      query: useConnectorUpload,
    })
    expect((await third.json<Uploaded>()).version.metadata).toMatchObject({
      printerModel: 'Bambu Lab X1',
    })
    expect(await files()).toEqual([])
  })

  test('list, search and get still work from metadata while the Connector is down', async () => {
    const one = await (
      await put(gcode('a', { model: 'Voron 2.4' }), 'a.gcode', {
        query: useConnectorUpload,
      })
    ).json<Uploaded>()
    connector.down = true
    const list = await (
      await call('GET', '', { as: 'viewer', query: { printerModel: 'voron' } })
    ).json()
    expect(list.items.map((i: LibraryItem) => i.id)).toEqual([one.item.id])
    expect(
      (await call('GET', `/versions/${one.version.id}`, { as: 'viewer' }))
        .status,
    ).toBe(200)
  })

  test.each([
    ['viewer', 403],
    ['stranger', 404 - 404 + 403],
  ])('%s cannot upload', async (who, status) => {
    expect(
      (await put(gcode('x'), 'x.gcode', { as: who, query: useConnectorUpload }))
        .status,
    ).toBe(status)
    expect(connector.files.size).toBe(0)
  })

  test('needs an enrolled Connector and a reachable relay', async () => {
    expect((await put(gcode('x'), 'x.gcode')).status).toBe(400)
    expect(
      (
        await put(gcode('x'), 'x.gcode', {
          query: { agentId: '44444444-4444-4444-8444-444444444444' },
        })
      ).status,
    ).toBe(403)
    connector.down = true
    expect(
      (await put(gcode('x'), 'x.gcode', { query: useConnectorUpload })).status,
    ).toBe(503)
    await serve({ store: runtime.store, blobs })
    expect(
      (await put(gcode('x'), 'x.gcode', { query: useConnectorUpload })).status,
    ).toBe(503)
    expect(store.items).toHaveLength(0)
  })

  test('a new unparseable file is discarded from the Connector, a known one is kept', async () => {
    const known = gcode('known')
    await put(known, 'k.gcode', { query: useConnectorUpload })
    const bad = Buffer.from('broken 3mf')
    expect(
      (await put(bad, 'b.3mf', { query: useConnectorUpload })).status,
    ).toBe(422)
    expect(connector.discarded).toEqual([sha(bad)])
    expect(connector.files.has(sha(known))).toBe(true)
  })
})

describe('list and search', () => {
  async function seed() {
    const specs: [string, Buffer, string[]][] = [
      [
        'Benchy',
        gcode('1', { model: 'Ender 3', nozzle: 0.4, material: 'PLA' }),
        ['barco'],
      ],
      [
        'Suporte',
        gcode('2', {
          model: 'Voron 2.4',
          nozzle: 0.6,
          material: 'PETG',
          slicer: 'PrusaSlicer',
        }),
        ['util', 'barco'],
      ],
      [
        'Gancho',
        gcode('3', { model: 'Voron 2.4', nozzle: 0.4, material: 'PETG' }),
        ['util'],
      ],
      [
        'Caixa',
        gcode('4', {
          model: 'Ender 3',
          nozzle: 0.6,
          material: 'ABS',
          slicer: 'PrusaSlicer',
        }),
        [],
      ],
    ]
    for (const [title, data, tags] of specs)
      await put(data, `${title}.gcode`, {
        query: { title, tag: tags, ...useConnectorUpload },
      })
  }
  const titles = async (query: Record<string, string>, as = 'viewer') =>
    (
      (await (await call('GET', '', { as, query })).json())
        .items as LibraryItem[]
    ).map((i) => i.title)

  test('filters each field and combines them', async () => {
    await seed()
    expect(await titles({})).toEqual(['Caixa', 'Gancho', 'Suporte', 'Benchy'])
    expect(await titles({ title: 'anc' })).toEqual(['Gancho'])
    expect(await titles({ tag: 'BARCO' })).toEqual(['Suporte', 'Benchy'])
    expect(await titles({ printerModel: 'voron' })).toEqual([
      'Gancho',
      'Suporte',
    ])
    expect(await titles({ nozzle: '0.6' })).toEqual(['Caixa', 'Suporte'])
    expect(await titles({ material: 'petg' })).toEqual(['Gancho', 'Suporte'])
    expect(await titles({ slicer: 'prusa' })).toEqual(['Caixa', 'Suporte'])
    expect(
      await titles({
        printerModel: 'voron',
        material: 'PETG',
        nozzle: '0.4',
        tag: 'util',
      }),
    ).toEqual(['Gancho'])
    expect(await titles({ printerModel: 'voron', nozzle: '0.8' })).toEqual([])
  })

  test('pages are stable when items are inserted between requests', async () => {
    await seed()
    const first = await (
      await call('GET', '', { query: { limit: '2' } })
    ).json()
    expect(first.items.map((i: LibraryItem) => i.title)).toEqual([
      'Caixa',
      'Gancho',
    ])
    expect(first.nextCursor).toEqual(expect.any(String))
    await put(gcode('late-1'), 'Novo1.gcode', {
      query: { title: 'Novo 1', ...useConnectorUpload },
    })
    await put(gcode('late-2'), 'Novo2.gcode', {
      query: { title: 'Novo 2', ...useConnectorUpload },
    })
    const second = await (
      await call('GET', '', { query: { limit: '2', cursor: first.nextCursor } })
    ).json()
    expect(second.items.map((i: LibraryItem) => i.title)).toEqual([
      'Suporte',
      'Benchy',
    ])
    expect(second.nextCursor).toBeNull()
    const fresh = await titles({})
    expect(fresh.slice(0, 2)).toEqual(['Novo 2', 'Novo 1'])
  })

  test('a filtered walk visits every match once', async () => {
    await seed()
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const page: { items: LibraryItem[]; nextCursor: string | null } = await (
        await call('GET', '', {
          query: {
            material: 'petg',
            limit: '1',
            ...(cursor ? { cursor } : {}),
          },
        })
      ).json()
      seen.push(...page.items.map((i) => i.title))
      cursor = page.nextCursor
    } while (cursor)
    expect(seen).toEqual(['Gancho', 'Suporte'])
  })

  test('rejects bad paging and unknown filters', async () => {
    for (const query of [
      { limit: '0' },
      { limit: '101' },
      { cursor: '!!' },
      { cursor: Buffer.from('[1,"x"]').toString('base64url') },
      { nozzle: '-1' },
      { color: 'red' },
    ])
      expect((await call('GET', '', { query })).status).toBe(400)
  })

  test('an item whose versions are all deleted disappears', async () => {
    await seed()
    const list = await (
      await call('GET', '', { query: { title: 'Caixa' } })
    ).json()
    await call('DELETE', `/versions/${list.items[0].latest.id}`)
    expect(await titles({ title: 'Caixa' })).toEqual([])
  })
})

describe('get, thumbnail and delete', () => {
  let uploaded: Uploaded
  beforeEach(async () => {
    uploaded = await (
      await put(threeMf('t'), 'p.3mf', { query: useConnectorUpload })
    ).json<Uploaded>()
  })

  test('any member reads a version with its metadata', async () => {
    for (const who of ['owner', 'admin', 'operator', 'viewer']) {
      const response = await call('GET', `/versions/${uploaded.version.id}`, {
        as: who,
      })
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body.version).toMatchObject({
        id: uploaded.version.id,
        storageLocation: 'connector',
        agentId,
      })
      expect(body.version.metadata.thumbnail).toBeUndefined()
      expect(body.item.title).toBe('p')
    }
  })

  test('looks up a version for replay by SHA-256', async () => {
    const found = await call(
      'GET',
      `/replay-source?sha256=${uploaded.version.sha256}`,
      { as: 'viewer' },
    )
    expect(found.status).toBe(200)
    expect(await found.json()).toMatchObject({
      version: { id: uploaded.version.id, sha256: uploaded.version.sha256 },
    })
    expect(
      (await call('GET', `/replay-source?sha256=${'b'.repeat(64)}`)).status,
    ).toBe(404)
    expect((await call('GET', '/replay-source?sha256=zz')).status).toBe(400)
  })

  test('thumbnail carries content type and cache headers, and revalidates', async () => {
    const response = await call(
      'GET',
      `/versions/${uploaded.version.id}/thumbnail`,
      { as: 'viewer' },
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(response.headers.get('cache-control')).toBe(
      'private, max-age=31536000, immutable',
    )
    expect(response.headers.get('etag')).toBe(`"${uploaded.version.sha256}"`)
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await response.bytes()).toEqual(PNG)
    const cached = await call(
      'GET',
      `/versions/${uploaded.version.id}/thumbnail`,
      {
        as: 'viewer',
        headers: { 'if-none-match': `"${uploaded.version.sha256}"` },
      },
    )
    expect(cached.status).toBe(304)
  })

  test('a version without a thumbnail answers 404 there', async () => {
    const plain = await (
      await put(gcode('plain'), 'g.gcode', { query: useConnectorUpload })
    ).json<Uploaded>()
    expect(
      (await call('GET', `/versions/${plain.version.id}/thumbnail`)).status,
    ).toBe(404)
  })

  test.each([
    ['owner', 200],
    ['admin', 200],
    ['operator', 403],
    ['viewer', 403],
  ])('%s deleting answers %i', async (who, status) => {
    const response = await call('DELETE', `/versions/${uploaded.version.id}`, {
      as: who,
    })
    expect(response.status).toBe(status)
    const read = await call('GET', `/versions/${uploaded.version.id}`)
    expect(read.status).toBe(status === 200 ? 404 : 200)
    if (status === 200) {
      expect(await response.json()).toMatchObject({ deleted: true })
      expect(
        (await call('DELETE', `/versions/${uploaded.version.id}`)).status,
      ).toBe(404)
    }
  })

  test('malformed or unknown ids are refused', async () => {
    expect((await call('GET', '/versions/not-a-uuid')).status).toBe(400)
    expect((await call('GET', `/versions/${randomUUID()}`)).status).toBe(404)
    expect((await call('DELETE', `/versions/${randomUUID()}`)).status).toBe(404)
    expect((await call('GET', '/items/nope/versions')).status).toBe(400)
  })
})

describe('farm boundary and session', () => {
  test('another farm is refused on every route and leaks nothing', async () => {
    const mine = await (
      await put(threeMf('mine'), 'segredo.3mf', {
        query: { title: 'Segredo', ...useConnectorUpload },
      })
    ).json<Uploaded>()
    const v = mine.version.id
    const reads: [string, string][] = [
      ['GET', ''],
      ['GET', '/settings'],
      ['GET', `/versions/${v}`],
      ['GET', `/versions/${v}/thumbnail`],
      ['GET', `/items/${mine.item.id}/versions`],
    ]
    for (const [method, path] of reads) {
      const response = await call(method, path, { as: 'outsider', farm: farmA })
      expect(response.status, `${method} ${path}`).toBe(404)
      expect(JSON.stringify(await response.json())).not.toContain('Segredo')
    }
    const writes: [string, string, Call][] = [
      [
        'POST',
        '',
        { body: gcode('x'), query: { name: 'x.gcode', ...useConnectorUpload } },
      ],
      ['PUT', '/settings', { body: { storageMode: 'server' } }],
      ['DELETE', `/versions/${v}`, {}],
    ]
    for (const [method, path, extra] of writes)
      expect(
        (await call(method, path, { ...extra, as: 'outsider', farm: farmA }))
          .status,
        `${method} ${path}`,
      ).toBe(403)
    expect(store.settings.get(farmA)).toBeUndefined()
    expect(store.versions.every((x) => x.deletedAt === null)).toBe(true)
    expect(store.items).toHaveLength(1)
  })

  test('ids from another farm do not resolve, even for a member of both', async () => {
    roles['dual'] = { [farmA]: 'owner', [farmB]: 'owner' }
    const mine = await (
      await put(gcode('dual'), 'd.gcode', {
        as: 'dual',
        query: useConnectorUpload,
      })
    ).json<Uploaded>()
    expect(
      (
        await call('GET', `/versions/${mine.version.id}`, {
          as: 'dual',
          farm: farmB,
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await call('DELETE', `/versions/${mine.version.id}`, {
          as: 'dual',
          farm: farmB,
        })
      ).status,
    ).toBe(404)
    expect((await call('GET', '', { as: 'dual', farm: farmB })).status).toBe(
      200,
    )
    expect(
      (await (await call('GET', '', { as: 'dual', farm: farmB })).json()).items,
    ).toEqual([])
  })

  test('requires a session, a valid farm id, the right method and a trusted origin', async () => {
    expect((await call('GET', '', { as: null })).status).toBe(401)
    expect((await call('GET', '', { farm: 'not-a-uuid' })).status).toBe(400)
    expect((await call('PATCH', '/settings', { body: {} })).status).toBe(405)
    const noOrigin = await fetch(
      new URL(`/api/farms/${farmA}/library/settings`, server!.url),
      {
        method: 'PUT',
        headers: {
          cookie: 'session=owner',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ storageMode: 'server' }),
      },
    )
    expect(noOrigin.status).toBe(403)
    expect(store.settings.size).toBe(0)
  })
})

/** HTTP handler proof with FakeLibrary; this does not exercise PostgreSQL races or locks. */
describe('item metadata API', () => {
  let uploaded: Uploaded
  const path = () => `/items/${uploaded.item.id}`
  beforeEach(async () => {
    uploaded = await (
      await put(gcode('metadata'), 'original.gcode', {
        query: { ...useConnectorUpload, notes: 'Snapshot original' },
      })
    ).json<Uploaded>()
  })

  test('every farm member reads the separate metadata DTO', async () => {
    for (const as of ['owner', 'admin', 'operator', 'viewer']) {
      const response = await call('GET', path(), { as })
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.json()).toEqual({
        item: {
          id: uploaded.item.id,
          title: uploaded.item.title,
          tags: uploaded.item.tags,
          archived: uploaded.item.archived,
          createdAt: uploaded.item.createdAt,
          notes: 'Snapshot original',
          metadataRevision: 0,
        },
      })
    }
  })

  test.each([
    ['owner', 200],
    ['admin', 200],
    ['operator', 403],
    ['viewer', 403],
  ])('%s editing metadata answers %i', async (as, status) => {
    const response = await call('PATCH', path(), {
      as,
      body: {
        expectedMetadataRevision: 0,
        title: '  Novo título  ',
        tags: [' PLA ', 'PLA', 'pla', '  '],
        notes: 'Notas editadas',
      },
    })
    expect(response.status).toBe(status)
    const read = await (
      await call('GET', path())
    ).json<{ item: LibraryItemMetadata }>()
    expect(read.item).toMatchObject(
      status === 200
        ? {
            title: 'Novo título',
            tags: ['PLA', 'pla'],
            notes: 'Notas editadas',
            metadataRevision: 1,
          }
        : {
            title: 'original',
            tags: [],
            notes: 'Snapshot original',
            metadataRevision: 0,
          },
    )
    expect(store.metadataAudit).toHaveLength(status === 200 ? 1 : 0)
    expect(store.versions[0]).toMatchObject(uploaded.version)
  })

  test('strict patches refuse absent edits, immutable fields, invalid limits and revisions', async () => {
    const invalid = [
      {},
      { expectedMetadataRevision: 0 },
      { title: 'Sem revisão' },
      { expectedMetadataRevision: -1, notes: '' },
      { expectedMetadataRevision: 0.5, notes: '' },
      { expectedMetadataRevision: Number.MAX_SAFE_INTEGER + 1, notes: '' },
      { expectedMetadataRevision: '0', notes: '' },
      { expectedMetadataRevision: 0, title: ' ' },
      { expectedMetadataRevision: 0, title: 'x'.repeat(201) },
      {
        expectedMetadataRevision: 0,
        tags: Array.from({ length: 33 }, (_, i) => `t${i}`),
      },
      { expectedMetadataRevision: 0, tags: ['x'.repeat(65)] },
      { expectedMetadataRevision: 0, tags: [1] },
      { expectedMetadataRevision: 0, notes: 'x'.repeat(2001) },
      { expectedMetadataRevision: 0, notes: null },
      ...[
        'id',
        'farmId',
        'actorId',
        'role',
        'archived',
        'createdAt',
        'metadataRevision',
        'versionId',
        'sha256',
        'sizeBytes',
        'storageLocation',
        'metadata',
      ].map((field) => ({
        expectedMetadataRevision: 0,
        notes: 'refused',
        [field]: 'immutable',
      })),
    ]
    for (const body of invalid)
      expect(
        (await call('PATCH', path(), { body })).status,
        JSON.stringify(body),
      ).toBe(400)
    expect(
      (await call('PATCH', path(), { body: '{', type: 'application/json' }))
        .status,
    ).toBe(400)
    expect(
      (
        await call('PATCH', path(), {
          body: '{"expectedMetadataRevision":0,"notes":"first","notes":"second"}',
          type: 'application/json',
        })
      ).status,
    ).toBe(400)
    expect(
      (
        await call('PATCH', path(), {
          body: ' '.repeat(32769),
          type: 'application/json',
        })
      ).status,
    ).toBe(413)
    expect(
      (await call('PATCH', path(), { body: '{}', type: 'text/plain' })).status,
    ).toBe(415)
    expect(
      (
        await call('PATCH', path(), {
          body: new Uint8Array([0xff]),
          type: 'application/json',
        })
      ).status,
    ).toBe(400)
    expect(store.metadataAudit).toEqual([])
    expect(store.calls).not.toContain('updateItemMetadata')
  })

  test('accepts the existing exact field limits and empty notes or tags', async () => {
    const response = await call('PATCH', path(), {
      body: {
        expectedMetadataRevision: 0,
        title: 'x'.repeat(200),
        tags: Array.from({ length: 32 }, (_, i) => `${i}`.padEnd(64, 'x')),
        notes: 'x'.repeat(2000),
      },
    })
    expect(response.status).toBe(200)
    expect(
      (
        await call('PATCH', path(), {
          body: { expectedMetadataRevision: 1, tags: [], notes: '' },
        })
      ).status,
    ).toBe(200)
    expect((await (await call('GET', path())).json()).item).toMatchObject({
      tags: [],
      notes: '',
      metadataRevision: 2,
    })
  })

  test('a stale or competing revision answers 409 without another audit or retry', async () => {
    const results = await Promise.all(
      ['Primeiro', 'Segundo'].map((title) =>
        call('PATCH', path(), {
          body: { expectedMetadataRevision: 0, title },
        }),
      ),
    )
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect(store.metadataAudit).toEqual([
      { itemId: uploaded.item.id, fields: ['title'], prior: 0, next: 1 },
    ])
    expect(store.calls.filter((c) => c === 'updateItemMetadata')).toHaveLength(
      2,
    )
    expect(
      (
        await call('PATCH', path(), {
          body: { expectedMetadataRevision: 0, notes: 'stale' },
        })
      ).status,
    ).toBe(409)
    expect(store.metadataAudit).toHaveLength(1)
    const read = await (
      await call('GET', path())
    ).json<{ item: LibraryItemMetadata }>()
    expect(read.item.metadataRevision).toBe(1)
    expect(read.item.notes).toBe('Snapshot original')
    expect(['Primeiro', 'Segundo']).toContain(read.item.title)
  })

  test('accepted identical writes advance the revision and audit applied field names', async () => {
    expect(
      (
        await call('PATCH', path(), {
          body: { expectedMetadataRevision: 0, notes: 'Snapshot original' },
        })
      ).status,
    ).toBe(200)
    expect(
      (await (await call('GET', path())).json()).item.metadataRevision,
    ).toBe(1)
    expect(store.metadataAudit).toEqual([
      { itemId: uploaded.item.id, fields: ['notes'], prior: 0, next: 1 },
    ])
  })

  test('cross-farm, missing session and untrusted origin refuse metadata access without mutation', async () => {
    expect((await call('GET', path(), { as: 'outsider' })).status).toBe(404)
    expect(
      (
        await call('PATCH', path(), {
          as: 'outsider',
          body: { expectedMetadataRevision: 0, notes: 'x' },
        })
      ).status,
    ).toBe(403)
    expect((await call('GET', path(), { as: null })).status).toBe(401)
    expect(
      (
        await call('PATCH', path(), {
          body: { expectedMetadataRevision: 0, notes: 'x' },
          headers: { origin: 'https://evil.test' },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await call('PATCH', path(), {
          body: { expectedMetadataRevision: 0, notes: 'x' },
          headers: { origin: '' },
        })
      ).status,
    ).toBe(403)
    expect((await call('GET', '/items/not-a-uuid')).status).toBe(400)
    expect((await call('GET', `/items/${randomUUID()}`)).status).toBe(404)
    expect(store.metadataAudit).toEqual([])
  })

  test('edited tags are searchable and edits keep the existing cursor position', async () => {
    await put(gcode('newer'), 'newer.gcode', { query: useConnectorUpload })
    const page = await (
      await call('GET', '', { query: { limit: '1' } })
    ).json<{ nextCursor: string }>()
    const createdAt = uploaded.item.createdAt
    expect(
      (
        await call('PATCH', path(), {
          body: {
            expectedMetadataRevision: 0,
            title: 'Editado',
            tags: ['Buscável'],
          },
        })
      ).status,
    ).toBe(200)
    const found = await (
      await call('GET', '', { query: { tag: 'buscável' } })
    ).json()
    expect(found.items.map((i: LibraryItem) => i.id)).toEqual([
      uploaded.item.id,
    ])
    const rest = await (
      await call('GET', '', { query: { limit: '1', cursor: page.nextCursor } })
    ).json()
    expect(rest.items.map((i: LibraryItem) => i.id)).toEqual([uploaded.item.id])
    expect(rest.items[0].createdAt).toBe(createdAt)
  })

  test.each(['connector', 'server'] as const)(
    'metadata in %s mode does not access bytes or rewrite immutable versions',
    async (storageMode) => {
      await call('PUT', '/settings', { body: { storageMode } })
      const item = await (
        await put(gcode(storageMode), `${storageMode}.gcode`, {
          query: {
            ...(storageMode === 'connector' ? useConnectorUpload : {}),
            notes: 'Original da versão',
          },
        })
      ).json<Uploaded>()
      const versionsBefore = structuredClone(store.versions)
      const blobsBefore = [...store.blobs]
      const diskBefore = await files()
      const connectorBefore = [...connector.files].map(([hash, bytes]) => [
        hash,
        Buffer.from(bytes),
      ])
      const byteCalls = [
        vi.spyOn(blobs, 'put'),
        vi.spyOn(blobs, 'read'),
        vi.spyOn(blobs, 'remove'),
        vi.spyOn(connector, 'put'),
        vi.spyOn(connector, 'read'),
        vi.spyOn(connector, 'discard'),
      ]
      const target = `/items/${item.item.id}`
      expect(
        (
          await call('PATCH', target, {
            body: { expectedMetadataRevision: 0, notes: 'Editado' },
          })
        ).status,
      ).toBe(200)
      expect((await call('GET', target)).status).toBe(200)
      for (const spy of byteCalls) expect(spy).not.toHaveBeenCalled()
      for (const spy of byteCalls) spy.mockRestore()
      expect(store.versions).toEqual(versionsBefore)
      expect([...store.blobs]).toEqual(blobsBefore)
      expect(await files()).toEqual(diskBefore)
      expect([...connector.files]).toEqual(connectorBefore)
      const added = await put(gcode(`${storageMode}-v2`), 'v2.gcode', {
        query: {
          itemId: item.item.id,
          ...(storageMode === 'connector' ? useConnectorUpload : {}),
          notes: 'Snapshot da nova versão',
        },
      })
      expect(added.status).toBe(201)
      expect((await (await call('GET', target)).json()).item).toMatchObject({
        notes: 'Editado',
        metadataRevision: 1,
      })
      expect(store.versions.find((v) => v.id === item.version.id)?.notes).toBe(
        'Original da versão',
      )
    },
  )
})

/**
 * Unit mock of the postgres.js transaction contract: the begin callback's
 * resolution commits, its rejection rolls back. This proves the callback's
 * control flow only; actual PostgreSQL rollback and locking are not exercised.
 */
describe('PostgresLibrary authority recheck after a mutation', () => {
  const session = {
    id: 'sess_1',
    accountId: 'acct_1',
    accountVersion: 1,
    createdAt: 1_000,
    lastSeenAt: 1_000,
    absoluteExpiresAt: 10_000,
    revokedAt: null,
  }
  const versionId = '44444444-4444-4444-8444-444444444444'
  const itemId = '55555555-5555-4555-8555-555555555555'
  const authority = {
    sessionRecordId: session.id,
    policy: { idleTimeoutMs: 100 },
    farmId: farmA,
    versionId,
  }

  function stubSql(
    failVersionUpdate = false,
    options: {
      role?: string
      missing?: boolean
      unauthorized?: boolean
      failAudit?: boolean
    } = {},
  ) {
    const queries: string[] = []
    const settled: ('resolved' | 'rejected')[] = []
    const statements: { query: string; values: unknown[] }[] = []
    const committedAudits: unknown[][] = []
    let pendingAudits: unknown[][] = []
    let deleted = false
    const tx = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join('?')
      queries.push(query)
      statements.push({ query, values })
      if (query.includes('FROM farm.session_accounts'))
        return [{ id: 'acct_1', sessionVersion: 1, disabled: false }]
      if (query.includes('FROM farm.account_sessions'))
        return options.unauthorized ? [] : [session]
      if (query.includes('FROM farm.memberships'))
        return [{ role: options.role ?? 'owner', revoked_at: null }]
      if (query.includes('UPDATE farm.library_versions')) {
        if (failVersionUpdate) throw new Error('connection reset')
        if (options.missing || deleted) return []
        return [{ id: versionId, itemId, deletedAt: 1_050 }]
      }
      if (query.includes('INSERT INTO farm.library_version_delete_audit')) {
        if (options.failAudit) throw new Error('audit unavailable')
        pendingAudits.push(values)
      }
      return []
    }
    const sql = {
      begin: async (callback: (t: typeof tx) => Promise<unknown>) => {
        pendingAudits = []
        try {
          const result = await callback(tx)
          committedAudits.push(...pendingAudits)
          if (pendingAudits.length) deleted = true
          settled.push('resolved')
          return result
        } catch (error) {
          settled.push('rejected')
          throw error
        }
      },
    } as unknown as Sql
    return { sql, queries, settled, statements, committedAudits }
  }
  /** First reading authorizes; the second is taken after the action ran. */
  const clockOf = (...times: number[]) => {
    const queue = [...times]
    return () => queue.shift() ?? Number.NaN
  }

  test('a session still valid after the delete resolves the callback and touches the session', async () => {
    const { sql, queries, settled } = stubSql()
    const library = new PostgresLibrary(sql, clockOf(1_050, 1_060))
    const result = await library.softDeleteVersion(authority)
    expect(result).toEqual({ ok: true, deletedAt: 1_050 })
    expect(settled).toEqual(['resolved'])
    expect(queries.at(-1)).toContain('UPDATE farm.account_sessions')
  })

  test('a session that idles out during the delete rejects the callback and answers unauthorized', async () => {
    const { sql, queries, settled, committedAudits } = stubSql()
    // 1_100 - lastSeenAt 1_000 reaches the 100 ms idle timeout.
    const library = new PostgresLibrary(sql, clockOf(1_050, 1_100))
    const result = await library.softDeleteVersion(authority)
    expect(result).toEqual({ ok: false, reason: 'unauthorized' })
    expect(settled).toEqual(['rejected'])
    expect(queries.join('\n')).toContain('UPDATE farm.library_versions')
    expect(queries.join('\n')).not.toContain('UPDATE farm.account_sessions')
    expect(queries.join('\n')).toContain(
      'INSERT INTO farm.library_version_delete_audit',
    )
    expect(committedAudits).toEqual([])
  })

  test('a clock that moves backwards during the delete rejects the callback and answers unauthorized', async () => {
    const { sql, settled, queries, committedAudits } = stubSql()
    // 1_040 still passes the session policy alone; only the regression refuses it.
    const library = new PostgresLibrary(sql, clockOf(1_050, 1_040))
    const result = await library.softDeleteVersion(authority)
    expect(result).toEqual({ ok: false, reason: 'unauthorized' })
    expect(settled).toEqual(['rejected'])
    expect(queries.join('\n')).toContain(
      'INSERT INTO farm.library_version_delete_audit',
    )
    expect(committedAudits).toEqual([])
  })

  test('a failing SQL statement still answers storage-unavailable', async () => {
    const { sql, settled } = stubSql(true)
    const library = new PostgresLibrary(sql, clockOf(1_050, 1_060))
    const result = await library.softDeleteVersion(authority)
    expect(result).toEqual({ ok: false, reason: 'storage-unavailable' })
    expect(settled).toEqual(['rejected'])
  })

  test('successful deletion records trusted identity, actor and time in the same callback', async () => {
    const stub = stubSql()
    const library = new PostgresLibrary(
      stub.sql,
      clockOf(1_050, 1_060, 1_070, 1_080),
    )
    // Extra client properties cannot supply the actor or deletion time.
    const input = { ...authority, accountId: 'forged', now: 999_999 }
    expect(await library.softDeleteVersion(input)).toEqual({
      ok: true,
      deletedAt: 1_050,
    })
    const update = stub.statements.find(({ query }) =>
      query.includes('UPDATE farm.library_versions'),
    )
    // The session route binds no item, so the optional item filter is null.
    expect(update?.values).toEqual([1_050, versionId, farmA, null, null])
    expect(update?.query).toContain(
      'AND deleted_at IS NULL RETURNING id, item_id AS "itemId"',
    )
    expect(stub.committedAudits).toEqual([
      [farmA, versionId, itemId, 'acct_1', 1_050],
    ])
    expect(
      stub.queries.filter((query) =>
        query.includes('INSERT INTO farm.library_version_delete_audit'),
      ),
    ).toHaveLength(1)
    expect(stub.settled).toEqual(['resolved'])
    expect(stub.queries.at(-1)).toContain('UPDATE farm.account_sessions')

    expect(await library.softDeleteVersion(authority)).toEqual({
      ok: false,
      reason: 'not-found',
    })
    expect(stub.committedAudits).toHaveLength(1)
    expect(
      stub.queries.filter((query) =>
        query.includes('INSERT INTO farm.library_version_delete_audit'),
      ),
    ).toHaveLength(1)
  })

  test.each([
    [{ role: 'operator' }, 'denied'],
    [{ missing: true }, 'not-found'],
    [{ unauthorized: true }, 'unauthorized'],
  ] as const)(
    'refused deletion %j creates no success receipt',
    async (options, reason) => {
      const stub = stubSql(false, options)
      const library = new PostgresLibrary(stub.sql, clockOf(1_050, 1_060))
      expect(await library.softDeleteVersion(authority)).toEqual({
        ok: false,
        reason,
      })
      expect(stub.committedAudits).toEqual([])
      expect(stub.queries.join('\n')).not.toContain(
        'INSERT INTO farm.library_version_delete_audit',
      )
    },
  )

  test('audit SQL failure rejects the callback before storage-unavailable translation', async () => {
    const stub = stubSql(false, { failAudit: true })
    const library = new PostgresLibrary(stub.sql, clockOf(1_050, 1_060))
    expect(await library.softDeleteVersion(authority)).toEqual({
      ok: false,
      reason: 'storage-unavailable',
    })
    expect(stub.settled).toEqual(['rejected'])
    expect(stub.committedAudits).toEqual([])
    expect(stub.queries.join('\n')).toContain('UPDATE farm.library_versions')
    expect(stub.queries.join('\n')).toContain(
      'INSERT INTO farm.library_version_delete_audit',
    )
    expect(stub.queries.join('\n')).not.toContain(
      'UPDATE farm.account_sessions',
    )
  })
})

/** Production store SQL/callback unit proof only; no PostgreSQL server or locking is exercised. */
describe('PostgresLibrary metadata transaction', () => {
  const itemId = '44444444-4444-4444-8444-444444444444'
  const item: LibraryItemMetadata = {
    id: itemId,
    title: 'Original',
    tags: ['PLA'],
    archived: false,
    createdAt: 900,
    notes: 'Snapshot',
    metadataRevision: 0,
  }
  const authority = {
    sessionRecordId: 'sess_1',
    policy: { idleTimeoutMs: 100 },
    farmId: farmA,
    itemId,
  }
  function stubMetadataSql(
    options: {
      role?: string
      revision?: number
      fail?: 'update' | 'audit'
      conditionalMiss?: boolean
    } = {},
  ) {
    const queries: { query: string; values: unknown[] }[] = []
    const settled: ('resolved' | 'rejected')[] = []
    const committedAudits: unknown[][] = []
    let pendingAudits: unknown[][] = []
    const tx = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join('?')
      queries.push({ query, values })
      if (query.includes('FROM farm.session_accounts'))
        return [{ id: 'acct_1', sessionVersion: 1, disabled: false }]
      if (query.includes('FROM farm.account_sessions'))
        return [
          {
            id: 'sess_1',
            accountId: 'acct_1',
            accountVersion: 1,
            createdAt: 1_000,
            lastSeenAt: 1_000,
            absoluteExpiresAt: 10_000,
            revokedAt: null,
          },
        ]
      if (query.includes('FROM farm.memberships'))
        return [{ role: options.role ?? 'owner', revoked_at: null }]
      if (query.includes('FROM farm.library_items'))
        return [{ ...item, metadataRevision: options.revision ?? 0 }]
      if (query.includes('UPDATE farm.library_items')) {
        if (options.fail === 'update') throw new Error('database unavailable')
        if (options.conditionalMiss) return []
        return [
          {
            ...item,
            title: 'Novo',
            tags: ['PLA', 'pla'],
            notes: 'Snapshot',
            metadataRevision: 1,
          },
        ]
      }
      if (query.includes('INSERT INTO farm.library_item_metadata_audit')) {
        if (options.fail === 'audit')
          throw new Error('audit storage unavailable')
        pendingAudits.push(values)
      }
      return []
    }
    const sql = {
      begin: async (callback: (t: typeof tx) => Promise<unknown>) => {
        pendingAudits = []
        try {
          const result = await callback(tx)
          committedAudits.push(...pendingAudits)
          settled.push('resolved')
          return result
        } catch (error) {
          settled.push('rejected')
          throw error
        }
      },
    } as unknown as Sql
    return { sql, queries, settled, committedAudits }
  }
  function libraryWithClock(sql: Sql, second = 1_060) {
    const times = [1_050, second]
    return new PostgresLibrary(sql, () => times.shift() ?? Number.NaN)
  }
  const metadata = {
    expectedMetadataRevision: 0,
    title: '  Novo  ',
    tags: [' PLA ', 'PLA', 'pla'],
  }

  test.each(['owner', 'admin'])(
    '%s uses row lock, conditional revision and trusted actor audit in one callback',
    async (role) => {
      const stub = stubMetadataSql({ role })
      const result = await libraryWithClock(stub.sql).updateItemMetadata({
        ...authority,
        metadata,
      })
      expect(result).toEqual({
        ok: true,
        item: {
          ...item,
          title: 'Novo',
          tags: ['PLA', 'pla'],
          metadataRevision: 1,
        },
      })
      expect(stub.settled).toEqual(['resolved'])
      expect(
        stub.queries.some(
          ({ query }) =>
            query.includes('FROM farm.library_items') &&
            query.includes('FOR UPDATE'),
        ),
      ).toBe(true)
      const update = stub.queries.find(({ query }) =>
        query.includes('UPDATE farm.library_items'),
      )!
      expect(update.query).toContain('metadata_revision=metadata_revision+1')
      expect(update.query).toContain('AND metadata_revision=')
      expect(update.query).not.toContain('created_at=')
      expect(update.values).toContain('Novo')
      expect(update.values).toContainEqual(['PLA', 'pla'])
      expect(stub.committedAudits).toHaveLength(1)
      expect(stub.committedAudits[0]).toEqual([
        farmA,
        itemId,
        'acct_1',
        0,
        1,
        ['title', 'tags'],
        1_050,
      ])
      expect(stub.queries.map(({ query }) => query).join('\n')).not.toMatch(
        /(?:UPDATE|INSERT INTO) farm\.library_(?:versions|blobs)/,
      )
    },
  )

  test.each(['operator', 'viewer'])(
    '%s cannot reach item update or audit',
    async (role) => {
      const stub = stubMetadataSql({ role })
      expect(
        await libraryWithClock(stub.sql).updateItemMetadata({
          ...authority,
          metadata,
        }),
      ).toEqual({ ok: false, reason: 'denied' })
      expect(
        stub.queries.some(({ query }) =>
          query.includes('UPDATE farm.library_items'),
        ),
      ).toBe(false)
      expect(stub.committedAudits).toEqual([])
    },
  )

  test.each([{ revision: 1 }, { conditionalMiss: true }])(
    'stale or missed conditional update has no audit: %j',
    async (options) => {
      const stub = stubMetadataSql(options)
      expect(
        await libraryWithClock(stub.sql).updateItemMetadata({
          ...authority,
          metadata,
        }),
      ).toEqual({ ok: false, reason: 'stale-revision' })
      expect(stub.committedAudits).toEqual([])
      expect(
        stub.queries.some(({ query }) =>
          query.includes('INSERT INTO farm.library_item_metadata_audit'),
        ),
      ).toBe(false)
    },
  )

  test.each([1_100, 1_040])(
    'lost authority at %i rejects the callback after metadata and audit statements',
    async (second) => {
      const stub = stubMetadataSql()
      expect(
        await libraryWithClock(stub.sql, second).updateItemMetadata({
          ...authority,
          metadata,
        }),
      ).toEqual({ ok: false, reason: 'unauthorized' })
      expect(stub.settled).toEqual(['rejected'])
      expect(
        stub.queries.some(({ query }) =>
          query.includes('UPDATE farm.library_items'),
        ),
      ).toBe(true)
      expect(
        stub.queries.some(({ query }) =>
          query.includes('INSERT INTO farm.library_item_metadata_audit'),
        ),
      ).toBe(true)
      expect(stub.committedAudits).toEqual([])
      expect(
        stub.queries.some(({ query }) =>
          query.includes('UPDATE farm.account_sessions'),
        ),
      ).toBe(false)
    },
  )

  test.each(['update', 'audit'] as const)(
    'a SQL %s failure remains storage-unavailable and rejects the callback',
    async (fail) => {
      const stub = stubMetadataSql({ fail })
      expect(
        await libraryWithClock(stub.sql).updateItemMetadata({
          ...authority,
          metadata,
        }),
      ).toEqual({ ok: false, reason: 'storage-unavailable' })
      expect(stub.settled).toEqual(['rejected'])
      expect(stub.committedAudits).toEqual([])
    },
  )
})

/** HTTP handler proof with FakeLibrary; this does not exercise PostgreSQL locks or collation. */
describe('tag suggestions API', () => {
  /** One item carries every case tag; a second item repeats 'PLA' exactly. */
  async function seed() {
    await put(gcode('tags'), 'tags.gcode', {
      query: {
        title: 'Tags',
        tag: ['PLA', 'pla', 'PLASTIC', 'ABS', '%wild', '_under', 'a%b'],
        ...useConnectorUpload,
      },
    })
    await put(gcode('tags-again'), 'tags-again.gcode', {
      query: { title: 'Tags again', tag: ['PLA'], ...useConnectorUpload },
    })
  }
  const suggestions = async (
    query: Record<string, string> = {},
    as = 'owner',
  ) =>
    (await (await call('GET', '/tags', { as, query })).json()) as {
      tags: string[]
    }

  test('every farm member reads the same bounded suggestions', async () => {
    await seed()
    for (const as of ['owner', 'admin', 'operator', 'viewer']) {
      const response = await call('GET', '/tags', { as })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        tags: ['%wild', '_under', 'a%b', 'ABS', 'PLA', 'pla', 'PLASTIC'],
      })
    }
  })

  test('another farm, a missing session and a bad farm id are refused', async () => {
    await seed()
    const outsider = await call('GET', '/tags', { as: 'outsider' })
    expect(outsider.status).toBe(404)
    expect(JSON.stringify(await outsider.json())).not.toContain('PLA')
    expect((await call('GET', '/tags', { as: 'stranger' })).status).toBe(404)
    expect((await call('GET', '/tags', { as: null })).status).toBe(401)
    expect((await call('GET', '/tags', { farm: 'not-a-uuid' })).status).toBe(
      400,
    )
  })

  test('the default count is bounded and the limit is strict', async () => {
    await put(gcode('many'), 'many.gcode', {
      query: {
        title: 'Many',
        tag: Array.from(
          { length: 22 },
          (_, i) => `tag-${String(i).padStart(2, '0')}`,
        ),
        ...useConnectorUpload,
      },
    })
    expect((await suggestions()).tags).toHaveLength(20)
    expect((await suggestions()).tags[0]).toBe('tag-00')
    expect((await suggestions({ limit: '1' })).tags).toEqual(['tag-00'])
    expect((await suggestions({ limit: '50' })).tags).toHaveLength(22)
    for (const limit of ['0', '51', 'abc', '1.5', ''])
      expect((await call('GET', '/tags', { query: { limit } })).status).toBe(
        400,
      )
  })

  test('unknown, repeated and oversized query fields are refused', async () => {
    expect(
      (await call('GET', '/tags', { query: { color: 'red' } })).status,
    ).toBe(400)
    expect(
      (await call('GET', '/tags', { query: { limit: ['1', '2'] } })).status,
    ).toBe(400)
    expect(
      (await call('GET', '/tags', { query: { prefix: ['a', 'b'] } })).status,
    ).toBe(400)
    expect(
      (await call('GET', '/tags', { query: { prefix: 'x'.repeat(65) } }))
        .status,
    ).toBe(400)
    expect(
      (await call('GET', '/tags', { query: { prefix: 'a\nb' } })).status,
    ).toBe(400)
  })

  test('the prefix matches from the beginning, ignores case and stays literal', async () => {
    await seed()
    expect((await suggestions({ prefix: 'pl' })).tags).toEqual([
      'PLA',
      'pla',
      'PLASTIC',
    ])
    expect((await suggestions({ prefix: 'PL' })).tags).toEqual([
      'PLA',
      'pla',
      'PLASTIC',
    ])
    expect((await suggestions({ prefix: '  pl  ' })).tags).toEqual([
      'PLA',
      'pla',
      'PLASTIC',
    ])
    expect((await suggestions({ prefix: 'abs' })).tags).toEqual(['ABS'])
    // '%' and '_' are ordinary text, never wildcard syntax.
    expect((await suggestions({ prefix: '%' })).tags).toEqual(['%wild'])
    expect((await suggestions({ prefix: '_' })).tags).toEqual(['_under'])
    expect((await suggestions({ prefix: 'a%' })).tags).toEqual(['a%b'])
    expect((await suggestions({ prefix: 'z' })).tags).toEqual([])
  })

  test('an edited tag is suggested and the replaced one stops', async () => {
    const uploaded = await (
      await put(gcode('edit'), 'edit.gcode', {
        query: { title: 'Editável', tag: ['antigo'], ...useConnectorUpload },
      })
    ).json<Uploaded>()
    expect((await suggestions()).tags).toEqual(['antigo'])
    const patched = await call('PATCH', `/items/${uploaded.item.id}`, {
      body: { expectedMetadataRevision: 0, tags: ['novo'] },
    })
    expect(patched.status).toBe(200)
    expect((await suggestions()).tags).toEqual(['novo'])
  })

  test('an item whose versions are all deleted suggests nothing', async () => {
    const uploaded = await (
      await put(gcode('gone'), 'gone.gcode', {
        query: { title: 'Sumido', tag: ['sumido'], ...useConnectorUpload },
      })
    ).json<Uploaded>()
    expect((await suggestions()).tags).toEqual(['sumido'])
    await call('DELETE', `/versions/${uploaded.version.id}`)
    expect((await suggestions()).tags).toEqual([])
  })

  test('the read touches no file bytes, no relay and no other store call', async () => {
    await seed()
    const blobRead = vi.spyOn(blobs, 'read')
    const relayRead = vi.spyOn(connector, 'read')
    const calls = store.calls.length
    const response = await call('GET', '/tags')
    expect(response.status).toBe(200)
    expect(store.calls.slice(calls)).toEqual(['getTagSuggestions'])
    expect(blobRead).not.toHaveBeenCalled()
    expect(relayRead).not.toHaveBeenCalled()
  })
})

/** Production store SQL/callback unit proof only; no PostgreSQL server or locking is exercised. */
describe('PostgresLibrary tag suggestions SQL', () => {
  const authority = {
    sessionRecordId: 'sess_1',
    policy: { idleTimeoutMs: 100 },
    farmId: farmA,
  }
  function stubTagSql(
    options: { member?: boolean; tags?: string[]; fail?: boolean } = {},
  ) {
    const queries: { query: string; values: unknown[] }[] = []
    const settled: ('resolved' | 'rejected')[] = []
    const tx = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join('?')
      queries.push({ query, values })
      if (query.includes('FROM farm.session_accounts'))
        return [{ id: 'acct_1', sessionVersion: 1, disabled: false }]
      if (query.includes('FROM farm.account_sessions'))
        return [
          {
            id: 'sess_1',
            accountId: 'acct_1',
            accountVersion: 1,
            createdAt: 1_000,
            lastSeenAt: 1_000,
            absoluteExpiresAt: 10_000,
            revokedAt: null,
          },
        ]
      if (query.includes('FROM farm.memberships'))
        return options.member === false
          ? []
          : [{ role: 'owner', revoked_at: null }]
      if (query.includes('unnest(i.tags)')) {
        if (options.fail) throw new Error('connection reset')
        return (options.tags ?? []).map((tag) => ({ tag }))
      }
      return []
    }
    const sql = {
      begin: async (callback: (t: typeof tx) => Promise<unknown>) => {
        try {
          const result = await callback(tx)
          settled.push('resolved')
          return result
        } catch (error) {
          settled.push('rejected')
          throw error
        }
      },
    } as unknown as Sql
    return { sql, queries, settled }
  }
  function libraryWithClock(sql: Sql) {
    const times = [1_050, 1_060]
    return new PostgresLibrary(sql, () => times.shift() ?? Number.NaN)
  }
  const suggestionQuery = (queries: ReturnType<typeof stubTagSql>['queries']) =>
    queries.find(({ query }) => query.includes('unnest(i.tags)'))

  test('the query stays inside the farm and the visible-item joins', async () => {
    const stub = stubTagSql({ tags: ['PLA'] })
    const result = await libraryWithClock(stub.sql).getTagSuggestions({
      ...authority,
      prefix: 'prefijo-x',
      limit: 5,
    })
    expect(result).toEqual({ ok: true, tags: ['PLA'] })
    expect(stub.settled).toEqual(['resolved'])
    const query = suggestionQuery(stub.queries)!
    // The farm, the live version and its item are the same tenant scope.
    expect(query.query).toContain('i.farm_id=?::uuid')
    expect(query.query).toContain('v.farm_id=i.farm_id')
    expect(query.query).toContain('v.deleted_at IS NULL')
    expect(query.query).toContain('v.item_id=i.id')
    // Exact duplicates collapse in SQL and the stored casing stays.
    expect(query.query).toContain('SELECT DISTINCT g AS tag')
    // The prefix is literal text matched from the beginning.
    expect(query.query).toContain('position(lower(?) in lower(g)) = 1')
    expect(query.query).not.toContain('prefijo-x')
    expect(query.values).toContain('prefijo-x')
    expect(query.values).toContain(5)
    // A deterministic order and the bound applied in SQL.
    expect(query.query).toContain(
      'ORDER BY lower(s.tag) COLLATE "C", s.tag COLLATE "C"',
    )
    expect(query.query).toContain('LIMIT ?')
    // The blob join is the one the version columns use.
    const blobJoin = stub.queries.find(({ query }) =>
      query.includes('b.farm_id=v.farm_id'),
    )!
    expect(blobJoin.query).toContain('b.sha256=v.sha256')
    expect(blobJoin.query).toContain('b.storage_location=v.storage_location')
    expect(blobJoin.query).toContain('b.location_agent_id=v.location_agent_id')
    // A read writes no library row and no audit row.
    expect(stub.queries.map(({ query }) => query).join('\n')).not.toMatch(
      /(?:UPDATE|INSERT INTO) farm\.library_/,
    )
  })

  test('a farm the caller is not in reads no suggestion', async () => {
    const stub = stubTagSql({ member: false })
    const result = await libraryWithClock(stub.sql).getTagSuggestions(authority)
    expect(result).toEqual({ ok: false, reason: 'forbidden' })
    expect(suggestionQuery(stub.queries)).toBeUndefined()
  })

  test('addVersion refuses NUL notes before any query and lets other notes through', async () => {
    let begun = 0
    const sql = {
      begin: async () => {
        begun++
        throw new Error('no database in this test')
      },
    } as unknown as Sql
    const library = new PostgresLibrary(sql, () => 1_050)
    const add = (notes?: string) =>
      library.addVersion({
        sessionRecordId: 'sess_1',
        policy: { idleTimeoutMs: 100 },
        farmId: farmA,
        version: {
          title: 'Peça',
          sha256: 'a'.repeat(64),
          sizeBytes: 1,
          location: 'server',
          originalName: 'p.gcode',
          kind: 'gcode',
          plateCount: 1,
          metadata: {},
          ...(notes === undefined ? {} : { notes }),
        },
      })
    for (const notes of ['\u0000', 'linha\n\u0000'])
      expect(await add(notes)).toEqual({ ok: false, reason: 'invalid-input' })
    expect(begun).toBe(0)
    for (const notes of [undefined, '', 'linha 1\n\tlinha 2\u0007'])
      await add(notes).catch(() => undefined)
    expect(begun).toBe(3)
  })

  test('a bad prefix or count is refused before any query', async () => {
    const stub = stubTagSql()
    const library = libraryWithClock(stub.sql)
    const refused = { ok: false, reason: 'invalid-input' }
    expect(
      await library.getTagSuggestions({ ...authority, prefix: 'x'.repeat(65) }),
    ).toEqual(refused)
    expect(
      await library.getTagSuggestions({ ...authority, prefix: 'a\nb' }),
    ).toEqual(refused)
    expect(await library.getTagSuggestions({ ...authority, limit: 0 })).toEqual(
      refused,
    )
    expect(
      await library.getTagSuggestions({ ...authority, limit: 51 }),
    ).toEqual(refused)
    expect(
      await library.getTagSuggestions({ ...authority, limit: 1.5 }),
    ).toEqual(refused)
    expect(stub.queries).toEqual([])
  })

  test('a failing SQL statement still answers storage-unavailable', async () => {
    const stub = stubTagSql({ fail: true })
    const result = await libraryWithClock(stub.sql).getTagSuggestions(authority)
    expect(result).toEqual({ ok: false, reason: 'storage-unavailable' })
    expect(stub.settled).toEqual(['rejected'])
  })
})

/** Real library session route and store callback. No PostgreSQL or printer is run. */
describe('requested replay receipt session route and transaction', () => {
  const versionId = '44444444-4444-4444-8444-444444444444'
  const itemId = '55555555-5555-4555-8555-555555555555'
  const printerAssignmentId = '66666666-6666-4666-8666-666666666666'
  const sha256 = 'a'.repeat(64)
  const body = { versionId, sha256, printerAssignmentId, plate: 2 }
  function fixture(
    options: {
      role?: string
      member?: boolean
      unauthorized?: boolean
      missing?: boolean
      fail?: 'source' | 'audit' | 'touch' | 'commit'
      second?: number
    } = {},
  ) {
    const statements: { query: string; values: unknown[] }[] = []
    const settled: string[] = []
    const committed: unknown[][] = []
    const tx = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join('?')
      statements.push({ query, values })
      if (query.includes('FROM farm.session_accounts'))
        return [{ id: 'stored-account', sessionVersion: 1, disabled: false }]
      if (query.includes('FROM farm.account_sessions'))
        return options.unauthorized
          ? []
          : [
              {
                id: 'owner',
                accountId: 'stored-account',
                accountVersion: 1,
                createdAt: 1000,
                lastSeenAt: 1000,
                absoluteExpiresAt: 10000,
                revokedAt: null,
              },
            ]
      if (query.includes('FROM farm.memberships'))
        return options.member === false
          ? []
          : [{ role: options.role ?? 'owner', revoked_at: null }]
      if (query.includes('FROM farm.library_versions')) {
        if (options.fail === 'source') throw new Error('read failed')
        return options.missing
          ? []
          : [{ versionId, itemId, sha256, printerAssignmentId }]
      }
      if (
        query.includes('INSERT INTO farm.library_replay_requests') &&
        options.fail === 'audit'
      )
        throw new Error('audit failed')
      if (
        query.includes('UPDATE farm.account_sessions') &&
        options.fail === 'touch'
      )
        throw new Error('touch failed')
      return []
    }
    const sql = {
      begin: async (callback: (transaction: typeof tx) => Promise<unknown>) => {
        try {
          const value = await callback(tx)
          if (options.fail === 'commit') throw new Error('commit failed')
          committed.push(
            ...statements
              .filter(({ query }) =>
                query.includes('INSERT INTO farm.library_replay_requests'),
              )
              .map(({ values }) => values),
          )
          settled.push('resolved')
          return value
        } catch (error) {
          settled.push('rejected')
          throw error
        }
      },
    } as unknown as Sql
    const times = [1050, options.second ?? 1060]
    const store = new PostgresLibrary(sql, () => times.shift() ?? Number.NaN)
    async function request(
      overrides: {
        body?: unknown
        farmId?: string
        cookie?: string | null
        headers?: Record<string, string>
        method?: string
      } = {},
    ) {
      const headers = new Headers({
        origin,
        cookie: 'session=owner',
        'content-type': 'application/json',
        ...overrides.headers,
      })
      if (overrides.cookie === null) headers.delete('cookie')
      else if (overrides.cookie) headers.set('cookie', overrides.cookie)
      const event = {
        req: new Request(
          `${origin}/api/farms/${overrides.farmId ?? farmA}/library/replay-requests`,
          {
            method: overrides.method ?? 'POST',
            headers,
            body: JSON.stringify(overrides.body ?? body),
          },
        ),
        res: { headers: new Headers() },
      } as unknown as Parameters<typeof libraryRoutes>[0]
      return libraryRoutes(
        event,
        'replay-request',
        { farmId: overrides.farmId ?? farmA },
        { auth, runtime: { store } },
      )
    }
    return { request, statements, settled, committed, store }
  }
  test.each(['owner', 'admin', 'operator'])(
    'existing start policy allows %s and records trusted values',
    async (role) => {
      const f = fixture({ role })
      const receipt = await f.request()
      expect(receipt).toEqual({
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        ...body,
        outcome: 'requested',
      })
      expect(f.settled).toEqual(['resolved'])
      expect(f.committed).toEqual([
        [
          expect.any(String),
          farmA,
          versionId,
          itemId,
          sha256,
          printerAssignmentId,
          2,
          'stored-account',
          1050,
        ],
      ])
      const source = f.statements.find(({ query }) =>
        query.includes('FROM farm.library_versions'),
      )!
      expect(source.values).toEqual([
        expect.anything(),
        printerAssignmentId,
        farmA,
        versionId,
        sha256,
        2,
      ])
      for (const predicate of [
        'p.farm_id=v.farm_id',
        'p.revoked_at IS NULL',
        'e.agent_id=p.agent_id',
        'e.farm_id=p.farm_id',
        "e.status='approved'",
        'v.deleted_at IS NULL',
        'b.purged_at IS NULL',
        'v.plate_count >= ?',
      ])
        expect(source.query).toContain(predicate)
      expect(
        f.statements.some(({ query }) =>
          /(?:INSERT|UPDATE).*farm\.printer_assignments/.test(query),
        ),
      ).toBe(false)
    },
  )
  test.each([
    [{ role: 'viewer' }, 403],
    [{ member: false }, 403],
    [{ unauthorized: true }, 401],
    [{ missing: true }, 404],
  ] as const)(
    'stored refusal %j writes no success receipt',
    async (options, status) => {
      const f = fixture(options)
      await expect(f.request()).rejects.toMatchObject({ status })
      expect(f.committed).toEqual([])
      expect(
        f.statements.some(({ query }) =>
          query.includes('INSERT INTO farm.library_replay_requests'),
        ),
      ).toBe(false)
    },
  )
  test.each([
    [{ versionId: 'bad', sha256, printerAssignmentId, plate: 2 }, 400],
    [{ ...body, sha256: 'A'.repeat(64) }, 400],
    [{ ...body, printerAssignmentId: 'bad' }, 400],
    [{ versionId, sha256, printerAssignmentId }, 400],
    [{ ...body, plate: 0 }, 400],
    [{ ...body, plate: 1001 }, 400],
    [{ ...body, plate: 1.5 }, 400],
    [{ ...body, actorAccountId: 'forged' }, 400],
    [{ ...body, outcome: 'accepted' }, 400],
    [{ ...body, padding: 'x'.repeat(4096) }, 413],
  ])(
    'strict bounded JSON refuses %j before SQL',
    async (invalidBody, status) => {
      const f = fixture()
      await expect(f.request({ body: invalidBody })).rejects.toMatchObject({
        status,
      })
      expect(f.statements).toEqual([])
    },
  )
  test.each([
    [{ headers: { origin: 'https://foreign.test' } }, 403],
    [{ headers: { 'content-type': 'text/plain' } }, 415],
    [{ headers: { 'content-encoding': 'gzip' } }, 415],
    [{ headers: { 'content-length': '4097' } }, 413],
    [{ cookie: null }, 401],
    [{ farmId: 'bad' }, 400],
    [{ method: 'PUT' }, 405],
  ] as const)(
    'boundary refusal %j never reaches SQL',
    async (overrides, status) => {
      const f = fixture()
      await expect(f.request(overrides)).rejects.toMatchObject({ status })
      expect(f.statements).toEqual([])
    },
  )
  test('foreign farm remains scoped to stored membership lookup', async () => {
    const f = fixture({ member: false })
    await expect(f.request({ farmId: farmB })).rejects.toMatchObject({
      status: 403,
    })
    expect(
      f.statements.find(({ query }) => query.includes('FROM farm.memberships'))
        ?.values,
    ).toEqual([farmB, 'stored-account'])
    expect(f.committed).toEqual([])
  })
  test.each(['source', 'audit', 'touch', 'commit'] as const)(
    'SQL %s failure rejects callback and returns no success receipt',
    async (fail) => {
      const f = fixture({ fail })
      await expect(f.request()).rejects.toMatchObject({ status: 503 })
      expect(f.settled).toEqual(['rejected'])
      expect(f.committed).toEqual([])
    },
  )
  test.each([1100, 1040])(
    'authority loss at %s rejects after insert before commit',
    async (second) => {
      const f = fixture({ second })
      await expect(f.request()).rejects.toMatchObject({ status: 401 })
      expect(
        f.statements.some(({ query }) =>
          query.includes('INSERT INTO farm.library_replay_requests'),
        ),
      ).toBe(true)
      expect(f.settled).toEqual(['rejected'])
      expect(f.committed).toEqual([])
    },
  )
  test('store rejects invalid plate before opening transaction', async () => {
    const f = fixture()
    expect(
      await f.store.requestReplay({
        sessionRecordId: 'owner',
        farmId: farmA,
        policy: { idleTimeoutMs: 100 },
        ...body,
        plate: 0,
      }),
    ).toEqual({ ok: false, reason: 'invalid-input' })
    expect(f.statements).toEqual([])
  })
})
