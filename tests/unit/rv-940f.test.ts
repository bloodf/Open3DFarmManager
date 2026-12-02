/**
 * #941: the #940 follow-ups, one test per item. No printer is involved and no
 * command is sent.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import postgres, { type Sql } from 'postgres'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

const state = vi.hoisted(() => ({ directory: '', session: '' }))

vi.mock('nuxt/server', () => ({
  useRuntimeConfig: () => ({
    library: {
      enabled: true,
      // Never dialled: storing bytes only touches the blob directory.
      databaseUrl: 'postgres://fixture:fixture@127.0.0.1:1/fixture',
      directory: state.directory,
    },
  }),
  createError: (input: { status: number; message: string }) =>
    Object.assign(new Error(input.message), input),
}))
// The farm upload route behind a session that is already authenticated.
vi.mock('../../apps/farm/server/services/authenticated-session.ts', () => ({
  authResponse: () => {},
  authenticatedSession: async () => {},
  sealedSessionRecordId: async () => state.session,
}))

import { seedSandbox } from '../../scripts/sandbox-seed.ts'
import {
  loadMigrationCatalog,
  runMigrations,
} from '../../scripts/db/migrations.ts'
import {
  IntegrationLibraryService,
  type IntegrationLibraryUploads,
} from '../../apps/farm/server/services/integration-library.ts'
import { MAX_THUMBNAIL_BASE64_CHARS } from '../../packages/shared/src/print-file/schema.ts'
import { PostgresIntegrationLibrary } from '../../apps/farm/server/storage/integration-library-postgres.ts'
import type { AuthRuntime } from '../../apps/farm/server/utils/auth/runtime.ts'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'
import { connectorLibraryRelay } from '../../apps/farm/server/utils/library/connector-relay.ts'
import { libraryRoutes } from '../../apps/farm/server/utils/library/routes.ts'
import { libraryRuntime } from '../../apps/farm/server/utils/library/runtime.ts'
import { PostgresLibrary } from '../../apps/farm/server/utils/library/store.ts'
import {
  disposablePostgres,
  findPostgresBin,
} from '../helpers/disposable-postgres.ts'
import { vitestPostgresOptions } from '../helpers/vitest-postgres.ts'

let postgresReady = false
try {
  if (process.env.OPENFARM_PG !== 'docker') findPostgresBin()
  postgresReady = true
} catch {
  // The unit suite also runs on hosts with no PostgreSQL executable.
}

const sha = (data: Uint8Array) =>
  createHash('sha256').update(data).digest('hex')
const gcode = (label: string) =>
  Buffer.from(`; ${label}\nG28\n${'G1 X10 Y10\n'.repeat(20)}`)

const directory = await mkdtemp(join(tmpdir(), 'rv-940f-'))
state.directory = directory
afterAll(() => rm(directory, { recursive: true, force: true }))

/** Each Connector's library directory, behind the relay the server uses. */
const disks = new Map<string, Map<string, Buffer>>()
const disk = (agentId: string) => {
  let files = disks.get(agentId)
  if (!files) disks.set(agentId, (files = new Map()))
  return files
}
/** Runs after a relayed file is on the Connector, before the caller resumes. */
let afterPut: (agentId: string) => Promise<void> = async () => {}

beforeEach(() => {
  disks.clear()
  afterPut = async () => {}
  vi.spyOn(connectorLibraryRelay, 'put').mockImplementation(async (input) => {
    const parts: Buffer[] = []
    for await (const part of input.body) parts.push(Buffer.from(part))
    const bytes = Buffer.concat(parts)
    const created = !disk(input.agentId).has(sha(bytes))
    disk(input.agentId).set(sha(bytes), bytes)
    await afterPut(input.agentId)
    return { sha256: sha(bytes), size: bytes.length, created }
  })
  vi.spyOn(connectorLibraryRelay, 'read').mockImplementation(async (input) => {
    const bytes = disk(input.agentId).get(input.sha256)
    if (!bytes) throw new Error('not found')
    return bytes.subarray(input.offset, input.offset + input.length)
  })
  vi.spyOn(connectorLibraryRelay, 'discard').mockImplementation(
    async (input) => void disk(input.agentId).delete(input.sha256),
  )
})
afterEach(() => vi.restoreAllMocks())

it.skipIf(!postgresReady)(
  '#941: the sandbox seed grants the library scopes farm-wide',
  async () => {
    const pg = disposablePostgres({
      ...vitestPostgresOptions('openfarm-rv-940f-sandbox'),
      isolated: true,
      through: false,
    })
    const sandbox = await mkdtemp(join(tmpdir(), 'rv-940f-sandbox-'))
    try {
      const sql = await pg.start()
      await runMigrations(sql, await loadMigrationCatalog(), { kind: 'up' })
      await seedSandbox(
        sql,
        new URL(`postgres://fixture:fixture@127.0.0.1:${pg.port}/fixture`),
        sandbox,
        {
          local: true,
          origin: 'https://127.0.0.1:3000',
          moonraker: 'http://127.0.0.1:7125',
        },
      )
      const grants = await sql<{ scopes: string[]; printer: string | null }[]>`
        SELECT g.scopes, g.printer_assignment_id AS printer
        FROM farm.integration_app_grants g
        JOIN farm.integration_apps a ON a.id = g.app_id
        WHERE a.name = 'Sandbox'`
      expect(grants).toHaveLength(1)
      expect(grants[0]!.printer).toBeNull()
      expect(grants[0]!.scopes).toEqual(
        expect.arrayContaining(['library:read', 'library:write']),
      )
      // #994: one demo version whose thumbnail reads from metadata while its
      // file is recorded as purged, so it never prints.
      const demo = await sql<
        { id: string; mimeType: string; purged: boolean }[]
      >`
        SELECT v.id::text AS id, v.metadata->'thumbnail'->>'mimeType' AS "mimeType",
          b.purged_at IS NOT NULL AS purged
        FROM farm.library_versions v
        JOIN farm.library_blobs b ON b.farm_id = v.farm_id AND b.sha256 = v.sha256
          AND b.storage_location = v.storage_location AND b.location_agent_id = v.location_agent_id
        WHERE v.original_name = 'sandbox-thumbnail.gcode' AND v.deleted_at IS NULL`
      expect(demo).toEqual([
        { id: expect.any(String), mimeType: 'image/png', purged: true },
      ])
      const store = new PostgresIntegrationLibrary(sql)
      expect(await store.version(demo[0]!.id)).toBeNull()
      expect(await store.thumbnail(demo[0]!.id)).toMatchObject({
        thumbnail: { mimeType: 'image/png' },
      })
    } finally {
      await pg.stop()
      await rm(sandbox, { recursive: true, force: true })
    }
  },
  120_000,
)

describe.skipIf(!postgresReady)('with PostgreSQL', () => {
  const database = postgresReady
    ? disposablePostgres({
        ...vitestPostgresOptions('openfarm-rv-940f'),
        isolated: true,
      })
    : undefined
  let root: Sql
  /** A login with only the integration role and no lock_timeout of its own. */
  let api: Sql

  beforeAll(async () => {
    root = await database!.start()
    await root.unsafe(
      `CREATE ROLE rv_940f_api LOGIN PASSWORD 'rv-940f-fixture' IN ROLE farm_integration_jobs`,
    )
    const url = new URL(database!.connectionString)
    url.username = 'rv_940f_api'
    url.password = 'rv-940f-fixture'
    api = postgres(url.toString(), { max: 3, onnotice: () => {} })
  }, 60_000)
  afterAll(async () => {
    await api?.end({ timeout: 3 })
    await database?.stop()
  })

  async function farmFixture() {
    const owner = `owner_${randomUUID().replaceAll('-', '')}`
    const farm = randomUUID()
    const [first, second] = [randomUUID(), randomUUID()]
    await root`INSERT INTO farm.session_accounts (id) VALUES (${owner})`
    await root`INSERT INTO farm.farms (id, sandbox) VALUES (${farm}, false)`
    await root`INSERT INTO farm.memberships (farm_id, account_id, role) VALUES (${farm}, ${owner}, 'owner')`
    for (const agent of [first, second]) {
      await root`INSERT INTO farm.connector_enrollments (agent_id, farm_id, public_key_spki, fingerprint)
        VALUES (${agent}, ${farm}, ${'k'.repeat(59)}, ${agent.padEnd(50, 'f')})`
      await root`UPDATE farm.connector_enrollments SET status = 'approved' WHERE agent_id = ${agent}`
    }
    await root`INSERT INTO farm.printer_assignments (id, farm_id, agent_id, printer_key, created_at, created_by)
      VALUES (${randomUUID()}, ${farm}, ${first}, 'rv-940f', 1, ${owner})`
    const app = randomUUID()
    await root`INSERT INTO farm.integration_apps (id, farm_id, name, sandbox, created_at, created_by)
      VALUES (${app}, ${farm}, 'rv 940f', false, 1, ${owner})`
    const principal: IntegrationPrincipal = {
      appId: app,
      scopes: ['library:read', 'library:write'],
      grants: [
        {
          id: randomUUID(),
          appId: app,
          farmId: farm,
          printerAssignmentId: null,
          scopes: ['library:read', 'library:write'],
          requiresApproval: false,
          createdAt: 1,
          disabledAt: null,
          disabledReason: null,
        },
      ],
    }
    const upload = (
      library: IntegrationLibraryService,
      bytes: Buffer,
      name = 'part.gcode',
    ) => library.upload(principal, { farmId: farm, name, bytes }, 1 << 20)
    return { owner, farm, first, second, principal, upload }
  }

  it('#941: a server-mode upload writes once and answers library-busy, not a long wait, while the farm is locked', async () => {
    const f = await farmFixture()
    const library = new IntegrationLibraryService(
      new PostgresIntegrationLibrary(api),
    )
    await library.setSettings(f.principal, f.farm, 'server')
    const { blobs } = await libraryRuntime()
    const put = vi.spyOn(blobs!, 'put')
    const bytes = gcode(`busy ${f.farm}`)

    // Another upload of this farm holds its lock.
    let locked!: () => void
    let release!: () => void
    const isLocked = new Promise<void>((resolve) => (locked = resolve))
    const released = new Promise<void>((resolve) => (release = resolve))
    const holder = root.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${'library:' + f.farm}, 0))`
      locked()
      await released
    })
    await isLocked
    // Without a lock_timeout the upload would only finish after this release.
    const fallback = setTimeout(release, 5000)
    try {
      expect(await f.upload(library, bytes)).toEqual({
        ok: false,
        problem: 'service-unavailable',
        reason: 'library-busy',
      })
    } finally {
      clearTimeout(fallback)
      release()
      await holder
    }

    put.mockClear()
    expect(await f.upload(library, bytes)).toMatchObject({ ok: true })
    // The file is not written a second time while the locks are held.
    expect(put).toHaveBeenCalledTimes(1)
    ;(await blobs!.read(sha(bytes))).stream.destroy()
  })

  it('#994: a new upload stores its ingest thumbnail and the integration read serves it from metadata', async () => {
    const f = await farmFixture()
    const store = new PostgresIntegrationLibrary(api)
    const library = new IntegrationLibraryService(store)
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from([0, 0, 0, 13]),
      Buffer.from('IHDR', 'latin1'),
      Buffer.from([0, 0, 0, 32, 0, 0, 0, 24]),
      Buffer.alloc(41, 7),
    ])
    const b64 = png.toString('base64')
    const bytes = Buffer.from(
      [
        '; generated by OrcaSlicer 2.1',
        `; thumbnail begin 32x24 ${b64.length}`,
        ...(b64.match(/.{1,76}/g) ?? []).map((row) => `; ${row}`),
        '; thumbnail end',
        `; printer_model = rv-994 ${f.farm}`,
        '; layer_height = 0.2',
        'G1 X1',
        '',
      ].join('\n'),
      'latin1',
    )
    const uploaded = await f.upload(library, bytes, 'thumb.gcode')
    if (!uploaded.ok) throw new Error(uploaded.problem)
    const { version } = uploaded.value
    // The public view keeps its shape.
    expect(Object.keys(version).sort()).toEqual([
      'createdAt',
      'id',
      'itemId',
      'kind',
      'originalName',
      'plateCount',
      'sha256',
      'sizeBytes',
      'storageLocation',
      'versionNumber',
    ])
    const [stored] = await root<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM farm.library_versions WHERE id = ${version.id}`
    expect(stored!.metadata).toMatchObject({
      printerModel: `rv-994 ${f.farm}`,
      layerHeight: 0.2,
      thumbnail: { mimeType: 'image/png', data: b64 },
    })
    expect(stored!.metadata).not.toHaveProperty('resinProfile')

    const read = await library.thumbnail(f.principal, version.id)
    expect(read).toMatchObject({
      ok: true,
      value: { sha256: sha(bytes), mimeType: 'image/png' },
    })
    if (!read.ok) throw new Error(read.problem)
    expect(Buffer.from(read.value.bytes)).toEqual(png)

    // A purged file keeps the metadata read; the print paths stay refused.
    await root`UPDATE farm.library_blobs SET purged_at = ${Date.now()}
      WHERE farm_id = ${f.farm} AND sha256 = ${sha(bytes)}`
    expect(await store.version(version.id)).toBeNull()
    expect(await library.thumbnail(f.principal, version.id)).toMatchObject({
      ok: true,
    })

    // Another farm's grant, a deleted version and an old version without one.
    const foreign = {
      ...f.principal,
      grants: f.principal.grants.map((grant) => ({
        ...grant,
        farmId: randomUUID(),
      })),
    }
    expect(await library.thumbnail(foreign, version.id)).toEqual({
      ok: false,
      problem: 'not-found',
    })
    const old = await f.upload(library, gcode(`old ${f.farm}`), 'old.gcode')
    if (!old.ok) throw new Error(old.problem)
    expect(await library.thumbnail(f.principal, old.value.version.id)).toEqual({
      ok: false,
      problem: 'not-found',
    })
    await root`UPDATE farm.library_versions SET deleted_at = ${Date.now()} WHERE id = ${version.id}`
    expect(await store.thumbnail(version.id)).toBeNull()
    expect(await library.thumbnail(f.principal, version.id)).toEqual({
      ok: false,
      problem: 'not-found',
    })
  })

  it('#994: the stored thumbnail read is bounded and keeps the resin profile key', async () => {
    const f = await farmFixture()
    const store = new PostgresIntegrationLibrary(api)
    const resin = {
      id: randomUUID(),
      itemId: randomUUID(),
      farmId: f.farm,
      title: 'resin',
      originalName: 'resin.ctb',
      kind: 'resin' as const,
      resinProfile: 'rv-994-profile',
      sha256: 'a'.repeat(64),
      sizeBytes: 16,
      plateCount: 1,
      storageLocation: 'connector' as const,
      agentId: f.first,
      createdAt: Date.now(),
      versionNumber: 1,
      metadata: {
        thumbnail: {
          mimeType: 'image/jpeg' as const,
          data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString(
            'base64',
          ),
        },
      },
    }
    const item = await store.addVersion(resin)
    expect(item.latest).toMatchObject({
      kind: 'resin',
      resinProfile: 'rv-994-profile',
    })
    const [stored] = await root<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM farm.library_versions WHERE id = ${resin.id}`
    expect(stored!.metadata).toEqual({
      resinProfile: 'rv-994-profile',
      thumbnail: resin.metadata.thumbnail,
    })
    expect(await store.thumbnail(resin.id)).toEqual({
      farmId: f.farm,
      sha256: resin.sha256,
      thumbnail: resin.metadata.thumbnail,
    })

    // Versions are immutable, so an oversized payload is a separate version.
    // It is not selected and is refused.
    const oversized = {
      ...resin,
      id: randomUUID(),
      itemId: randomUUID(),
      sha256: 'b'.repeat(64),
      metadata: {
        thumbnail: {
          mimeType: 'image/jpeg' as const,
          data: 'A'.repeat(MAX_THUMBNAIL_BASE64_CHARS + 4),
        },
      },
    }
    await store.addVersion(oversized)
    expect(await store.thumbnail(oversized.id)).toEqual({
      farmId: f.farm,
      sha256: oversized.sha256,
      thumbnail: { mimeType: 'image/jpeg', data: '' },
    })
    expect(
      await new IntegrationLibraryService(store).thumbnail(
        f.principal,
        oversized.id,
      ),
    ).toEqual({ ok: false, problem: 'not-found' })
  })

  it.each(['farm route', 'integration'] as const)(
    '#941: a refused copy never leaves a %s upload of the same file without it',
    async (path) => {
      const f = await farmFixture()
      const bytes = gcode(`copy race ${f.farm}`)
      const source = await f.upload(
        new IntegrationLibraryService(new PostgresIntegrationLibrary(api)),
        bytes,
      )
      if (!source.ok) throw new Error(source.problem)

      // The upload has written its bytes but not recorded them yet.
      let written!: () => void
      let copied!: () => void
      const isWritten = new Promise<void>((resolve) => (written = resolve))
      const isCopied = new Promise<void>((resolve) => (copied = resolve))
      const pause = async () => {
        written()
        await isCopied
      }

      let upload: () => Promise<number>
      if (path === 'integration') {
        class Paused extends PostgresIntegrationLibrary {
          override async agentFor() {
            return f.second
          }
          override async retain(
            ...args: Parameters<PostgresIntegrationLibrary['retain']>
          ) {
            await super.retain(...args)
            await pause()
          }
        }
        // The earlier item is archived, so no live version dedupes this
        // upload; its version can still be copied.
        await root`UPDATE farm.library_items SET archived = true
          WHERE id = ${source.value.item.id}`
        const library = new IntegrationLibraryService(new Paused(api))
        upload = async () =>
          (await f.upload(library, bytes)).ok ? 201 : (503 as number)
      } else {
        const now = Date.now()
        state.session = randomUUID()
        await root`INSERT INTO farm.account_sessions (id, account_id, account_version, created_at, last_seen_at, absolute_expires_at)
          VALUES (${state.session}, ${f.owner}, 0, ${now}, ${now}, ${now + 3_600_000})`
        await root`INSERT INTO farm.library_settings (farm_id, storage_mode, quota_bytes, retention_days, updated_by, updated_at)
          VALUES (${f.farm}, 'connector', 1000000, 30, ${f.owner}, ${now})`
        const auth = {
          origin: 'https://farm.test',
          idleTimeoutMs: 3_600_000,
          credentials: { consumeLimit: async () => true },
        } as unknown as AuthRuntime
        class Paused extends PostgresLibrary {
          override async addVersion(
            ...args: Parameters<PostgresLibrary['addVersion']>
          ) {
            await pause()
            return super.addVersion(...args)
          }
        }
        upload = async () => {
          const req = new Request(
            `https://farm.test/api/library?name=part.gcode&agentId=${f.second}`,
            {
              method: 'POST',
              headers: {
                origin: auth.origin,
                'content-type': 'application/octet-stream',
              },
              body: bytes,
              duplex: 'half',
            } as RequestInit,
          )
          const res = { headers: new Headers(), status: 200 }
          try {
            await libraryRoutes(
              { req, res } as never,
              'upload',
              { farmId: f.farm },
              {
                auth,
                runtime: {
                  store: new Paused(root),
                  relay: connectorLibraryRelay,
                },
              },
            )
          } catch (error) {
            return (error as { status: number }).status
          }
          return res.status
        }
      }

      // Room for the copy when it starts, none once it has arrived.
      await root`INSERT INTO farm.library_connector_storage (farm_id, agent_id, quota_bytes, used_bytes, reported_at)
        VALUES (${f.farm}, ${f.second}, ${bytes.length}, 0, ${Date.now()})`
      let uploading: Promise<number> | undefined
      afterPut = async () => {
        afterPut = async () => {}
        await root`INSERT INTO farm.library_blobs (farm_id, sha256, size_bytes, storage_location, agent_id, created_at)
          VALUES (${f.farm}, ${'0'.repeat(64)}, 1, 'connector', ${f.second}, ${Date.now()})`
        uploading = upload()
        await isWritten
      }
      const placing = new PostgresIntegrationLibrary(api)
      expect(await placing.placeOn(source.value.version.id, f.second)).toBe(
        'quota-exceeded',
      )
      expect(disk(f.second).has(sha(bytes))).toBe(false)
      copied()
      const status = await uploading!

      const recorded = () => root`
        SELECT 1 FROM farm.library_blobs
        WHERE farm_id = ${f.farm} AND sha256 = ${sha(bytes)} AND agent_id = ${f.second} AND purged_at IS NULL`
      if (path === 'integration') {
        // The bytes are at hand, so they are written again.
        expect(status).toBe(201)
      } else {
        // The route streamed its bytes away: nothing is recorded, retry.
        expect(status).toBe(503)
        expect(await recorded()).toHaveLength(0)
        expect(await upload()).toBe(201)
      }
      expect(await recorded()).toHaveLength(1)
      expect(disk(f.second).has(sha(bytes))).toBe(true)
    },
  )

  it('#994: a repeated upload resolves to the oldest matching version past the first page and revives it on its own Connector', async () => {
    const f = await farmFixture()
    const library = new IntegrationLibraryService(
      new PostgresIntegrationLibrary(api),
    )
    const bytes = gcode(`historical ${f.farm}`)
    const original = await f.upload(library, bytes)
    if (!original.ok) throw new Error(original.problem)
    expect(disk(f.first).has(sha(bytes))).toBe(true)

    // Its item has a newer version with other bytes, and 100 newer items
    // fill the first list page.
    const later = Date.now() + 1000
    const store = new PostgresIntegrationLibrary(api)
    await root`INSERT INTO farm.library_blobs (farm_id, sha256, size_bytes, storage_location, agent_id, created_at)
      VALUES (${f.farm}, ${'c'.repeat(64)}, 16, 'connector', ${f.first}, ${later})`
    await root`INSERT INTO farm.library_versions (id, farm_id, item_id, version_number, sha256, size_bytes, storage_location, agent_id, original_name, kind, plate_count, metadata, notes, uploaded_by, created_at)
      VALUES (${randomUUID()}, ${f.farm}, ${original.value.item.id}, 2, ${'c'.repeat(64)}, 16, 'connector', ${f.first}, 'newer.gcode', 'gcode', 1, '{}', '', 'integration', ${later})`
    for (let n = 1; n <= 100; n += 1)
      await store.addVersion({
        id: randomUUID(),
        itemId: randomUUID(),
        farmId: f.farm,
        title: `filler ${n}`,
        originalName: `filler-${n}.gcode`,
        kind: 'gcode',
        sha256: sha(Buffer.from(`filler ${n} ${f.farm}`)),
        sizeBytes: 16,
        plateCount: 1,
        storageLocation: 'connector',
        agentId: f.first,
        createdAt: later + n,
        versionNumber: 1,
      })
    expect(
      (await store.list(f.farm, null, 100)).map((item) => item.id),
    ).not.toContain(original.value.item.id)

    // Retention purged its file; uploads now go to another Connector.
    await root`UPDATE farm.library_blobs SET purged_at = ${Date.now()}
      WHERE farm_id = ${f.farm} AND sha256 = ${sha(bytes)}`
    disk(f.first).delete(sha(bytes))
    expect(await store.version(original.value.version.id)).toBeNull()
    class Rewired extends PostgresIntegrationLibrary {
      override async agentFor() {
        return f.second
      }
    }
    const [before] = await root`
      SELECT row_to_json(v)::text AS row FROM farm.library_versions v WHERE id = ${original.value.version.id}`

    const repeated = await f.upload(
      new IntegrationLibraryService(new Rewired(api)),
      bytes,
      'renamed.gcode',
    )
    if (!repeated.ok) throw new Error(repeated.problem)
    expect(repeated.value).toEqual({
      item: original.value.item,
      version: original.value.version,
      storageMode: 'connector',
      deduplicated: true,
    })
    // Back on its own Connector, recorded there and playable again.
    expect(disk(f.first).has(sha(bytes))).toBe(true)
    expect(disk(f.second).has(sha(bytes))).toBe(false)
    expect(
      await root`SELECT agent_id::text AS agent, purged_at FROM farm.library_blobs
        WHERE farm_id = ${f.farm} AND sha256 = ${sha(bytes)}`,
    ).toEqual([{ agent: f.first, purged_at: null }])
    expect(await store.version(original.value.version.id)).toMatchObject({
      id: original.value.version.id,
      agentId: f.first,
    })
    // Nothing new, and the matched version is unchanged.
    expect(
      await root`SELECT 1 FROM farm.library_versions WHERE farm_id = ${f.farm}`,
    ).toHaveLength(102)
    expect(
      await root`
        SELECT row_to_json(v)::text AS row FROM farm.library_versions v WHERE id = ${original.value.version.id}`,
    ).toEqual([before])
  })

  // #994: the durable library.version.created capture of migration 0133.
  describe('#994: library.version.created webhook capture', () => {
    const EVENT = 'library.version.created'
    const CAPTURE = '0133_library_version_created_webhook'

    /** An app with one webhook subscription and one grant, as the owner made it. */
    async function subscriber(
      f: { farm: string; owner: string },
      grant: {
        farmId?: string
        printer?: string
        scope?: string
        event?: string
      } = {},
    ) {
      const app = randomUUID()
      const grantId = randomUUID()
      const hook = randomUUID()
      await root`INSERT INTO farm.integration_apps (id, farm_id, name, sandbox, created_at, created_by)
        VALUES (${app}, ${f.farm}, 'rv 994 hook', false, 1, ${f.owner})`
      await root`INSERT INTO farm.integration_app_grants (id, app_id, farm_id, printer_assignment_id, scopes, created_at, created_by)
        VALUES (${grantId}, ${app}, ${grant.farmId ?? f.farm}, ${grant.printer ?? null},
          ARRAY[${grant.scope ?? 'events:subscribe'}]::text[], 1, ${f.owner})`
      await root`INSERT INTO farm.integration_webhooks (id, app_id, url, events, signing_secret, created_at)
        VALUES (${hook}, ${app}, 'https://example.invalid/rv-994', ARRAY[${grant.event ?? EVENT}]::text[], 'rv-994-secret', 1)`
      return { app, grant: grantId, hook }
    }

    /** The farm's queued library.version.created rows, one per subscription. */
    const queued = (farm: string) =>
      root<
        {
          subscription: string
          event: string
          printer: string | null
          status: string
          body: Record<string, unknown>
        }[]
      >`
        SELECT subscription_id::text AS subscription, event_id::text AS event,
          printer_id::text AS printer, status, body
        FROM farm.integration_webhook_outbox
        WHERE farm_id = ${farm} AND body->>'type' = ${EVENT}
        ORDER BY subscription_id`.then((rows) => [...rows])

    const printerOf = async (farm: string) => {
      const [row] = await root<{ id: string }[]>`
        SELECT id::text AS id FROM farm.printer_assignments WHERE farm_id = ${farm}`
      return row!.id
    }

    /**
     * A blob, item and version row, as the integration upload inserts them.
     * Each statement binds only the values it uses.
     */
    const versionRow = (farm: string, agent: string) => {
      const item = randomUUID()
      const version = randomUUID()
      const digest = sha(Buffer.from(randomUUID()))
      const insert = (uploadedBy: string): [string, string[]][] => [
        [
          `INSERT INTO farm.library_items (id, farm_id, title, tags, created_by, created_at)
            VALUES ($1::uuid, $2::uuid, 'rv 994 row', '{}', $3, 1)`,
          [item, farm, uploadedBy],
        ],
        [
          `INSERT INTO farm.library_blobs (farm_id, sha256, size_bytes, storage_location, agent_id, created_at)
            VALUES ($1::uuid, $2, 16, 'connector', $3::uuid, 1)`,
          [farm, digest, agent],
        ],
        [
          `INSERT INTO farm.library_versions (id, farm_id, item_id, version_number, sha256, size_bytes, storage_location, agent_id, original_name, kind, plate_count, metadata, notes, uploaded_by, created_at)
            VALUES ($1::uuid, $2::uuid, $3::uuid, 1, $4, 16, 'connector', $5::uuid, 'row.gcode', 'gcode', 1, '{}', '', $6, 1)`,
          [version, farm, item, digest, agent, uploadedBy],
        ],
      ]
      return { version, insert }
    }

    it('#994: a new integration upload queues one exact event for each farm-wide subscriber only', async () => {
      const f = await farmFixture()
      const other = randomUUID()
      await root`INSERT INTO farm.farms (id, sandbox) VALUES (${other}, false)`
      const farmWide = await subscriber(f)
      const second = await subscriber(f)
      const printerOnly = await subscriber(f, {
        printer: await printerOf(f.farm),
      })
      const foreign = await subscriber(f, { farmId: other })
      const unscoped = await subscriber(f, { scope: 'library:read' })
      const unsubscribed = await subscriber(f, { event: 'inventory.changed' })
      const disabled = await subscriber(f)
      await root`UPDATE farm.integration_app_grants SET disabled_at = 2, disabled_reason = 'revoked'
        WHERE id = ${disabled.grant}`
      const revoked = await subscriber(f)
      await root`UPDATE farm.integration_apps SET revoked_at = 2 WHERE id = ${revoked.app}`

      const library = new IntegrationLibraryService(
        new PostgresIntegrationLibrary(api),
      )
      const bytes = gcode(`created ${f.farm}`)
      const uploaded = await f.upload(library, bytes)
      if (!uploaded.ok) throw new Error(uploaded.problem)
      expect(uploaded.value.deduplicated).toBe(false)

      const rows = await queued(f.farm)
      expect(rows.map(({ subscription }) => subscription).sort()).toEqual(
        [farmWide.hook, second.hook].sort(),
      )
      for (const ineligible of [
        printerOnly,
        foreign,
        unscoped,
        unsubscribed,
        disabled,
        revoked,
      ])
        expect(rows.map(({ subscription }) => subscription)).not.toContain(
          ineligible.hook,
        )
      // One event id for the one inserted version, shared by its subscribers.
      expect(new Set(rows.map(({ event }) => event)).size).toBe(1)
      for (const row of rows) {
        expect(row.printer).toBeNull()
        expect(row.status).toBe('pending')
        // Exactly the advertised envelope and five data fields.
        expect(row.body).toEqual({
          id: row.event,
          type: EVENT,
          occurredAt: expect.any(Number),
          data: {
            farmId: f.farm,
            itemId: uploaded.value.item.id,
            versionId: uploaded.value.version.id,
            storageMode: uploaded.value.storageMode,
            sha256: sha(bytes),
          },
        })
      }
      // Nothing for another farm's subscribers.
      expect(await queued(other)).toEqual([])

      // A repeated upload returns the existing version and queues nothing new.
      const repeated = await f.upload(library, bytes)
      if (!repeated.ok) throw new Error(repeated.problem)
      expect(repeated.value.deduplicated).toBe(true)
      expect(repeated.value.version.id).toBe(uploaded.value.version.id)
      expect(await queued(f.farm)).toEqual(rows)

      // A version deletion is an update, never a creation event.
      await root`UPDATE farm.library_versions SET deleted_at = ${Date.now()}
        WHERE id = ${uploaded.value.version.id}`
      expect(await queued(f.farm)).toEqual(rows)
    })

    it('#994: a rolled-back integration version leaves no queued event', async () => {
      const f = await farmFixture()
      const hook = await subscriber(f)
      const row = versionRow(f.farm, f.first)
      const rollback = new Error('rv-994 rollback')
      let inside: { subscription: string }[] = []
      await expect(
        root.begin(async (tx) => {
          // The inherited integration login role, as the upload path runs.
          await tx`SET LOCAL ROLE rv_940f_api`
          for (const [statement, values] of row.insert('integration'))
            await tx.unsafe(statement, values)
          await tx`RESET ROLE`
          const captured = await tx`
            SELECT subscription_id::text AS subscription
            FROM farm.integration_webhook_outbox
            WHERE farm_id = ${f.farm} AND body #>> '{data,versionId}' = ${row.version}`
          inside = captured.map(({ subscription }) => ({
            subscription: String(subscription),
          }))
          throw rollback
        }),
      ).rejects.toBe(rollback)
      // Captured in the version's own transaction, and gone with it.
      expect(inside).toEqual([{ subscription: hook.hook }])
      expect(await queued(f.farm)).toEqual([])
      expect(
        await root`SELECT 1 FROM farm.library_versions WHERE id = ${row.version}`,
      ).toHaveLength(0)
    })

    it('#994: session, seed and marker-only versions queue no event', async () => {
      const f = await farmFixture()
      await subscriber(f)

      // The farm library role, even with the integration marker: the marker
      // alone never authorizes the capture.
      const marked = versionRow(f.farm, f.first)
      await root.begin(async (tx) => {
        await tx`SET LOCAL ROLE farm_library`
        for (const [statement, values] of marked.insert('integration'))
          await tx.unsafe(statement, values)
      })
      // A session upload (account uploader) and a sandbox seed row.
      for (const uploadedBy of [f.owner, 'sandbox']) {
        const other = versionRow(f.farm, f.first)
        await root.begin(async (tx) => {
          for (const [statement, values] of other.insert(uploadedBy))
            await tx.unsafe(statement, values)
        })
      }
      // The integration role without the marker.
      const unmarked = versionRow(f.farm, f.first)
      await root.begin(async (tx) => {
        await tx`SET LOCAL ROLE rv_940f_api`
        for (const [statement, values] of unmarked.insert('sandbox'))
          await tx.unsafe(statement, values)
      })
      expect(
        await root`SELECT 1 FROM farm.library_versions WHERE farm_id = ${f.farm}`,
      ).toHaveLength(4)
      expect(await queued(f.farm)).toEqual([])
    })

    it('#994: concurrent uploads of one file add one version and queue one event', async () => {
      const f = await farmFixture()
      await subscriber(f)
      // Both uploads pass the unlocked lookup before either is recorded, so
      // only the check under the farm lock can tell them apart.
      const plain = new PostgresIntegrationLibrary(api)
      let looked = 0
      let release!: () => void
      const both = new Promise<void>((resolve) => (release = resolve))
      class Gated extends PostgresIntegrationLibrary {
        override readonly uploads: IntegrationLibraryUploads = {
          find: async (identity) => {
            const found = await plain.uploads.find(identity)
            if (++looked === 2) release()
            await both
            return found
          },
          findOrCreate: (input) => plain.uploads.findOrCreate(input),
        }
      }
      const library = new IntegrationLibraryService(new Gated(api))
      const bytes = gcode(`concurrent ${f.farm}`)
      const results = await Promise.all([
        f.upload(library, bytes),
        f.upload(library, bytes),
      ])
      const values = results.map((result) => {
        if (!result.ok) throw new Error(result.problem)
        return result.value
      })
      expect(values.map((value) => value.deduplicated).sort()).toEqual([
        false,
        true,
      ])
      expect(values[1]!.version).toEqual(values[0]!.version)
      expect(values[1]!.item).toEqual(values[0]!.item)
      expect(
        await root`SELECT 1 FROM farm.library_versions WHERE farm_id = ${f.farm}`,
      ).toHaveLength(1)
      expect(library.events).toHaveLength(1)
      const rows = await queued(f.farm)
      expect(rows).toHaveLength(1)
      expect(rows[0]!.body).toMatchObject({
        data: { versionId: values[0]!.version.id, sha256: sha(bytes) },
      })
    })

    // Last in this database: rolls 0133 back, then forward again.
    it('#994: rolling 0133 back removes only its capture and keeps queued events', async () => {
      const f = await farmFixture()
      await subscriber(f)
      const library = new IntegrationLibraryService(
        new PostgresIntegrationLibrary(api),
      )
      const before = await f.upload(library, gcode(`before down ${f.farm}`))
      if (!before.ok) throw new Error(before.problem)
      const kept = await queued(f.farm)
      expect(kept).toHaveLength(1)
      const triggers = () =>
        root<{ table: string; name: string }[]>`
          SELECT c.relname AS table, t.tgname AS name
          FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'farm' AND NOT t.tgisinternal
          ORDER BY c.relname, t.tgname`.then((rows) => [...rows])
      const all = await triggers()
      expect(all).toContainEqual({
        table: 'library_versions',
        name: 'integration_library_version_created',
      })

      const catalog = await loadMigrationCatalog()
      const position = catalog.findIndex(({ id }) => id === CAPTURE)
      expect(position).toBeGreaterThanOrEqual(0)
      const through = (index: number) => catalog.slice(0, index + 1)
      for (let index = catalog.length - 1; index >= position; index--)
        await runMigrations(root, through(index), {
          kind: 'down',
          expectedLastId: catalog[index]!.id,
        })
      try {
        if (position === catalog.length - 1)
          // Every other trigger, including the existing capture, is kept.
          expect(await triggers()).toEqual(
            all.filter(
              ({ name }) => name !== 'integration_library_version_created',
            ),
          )
        expect(
          await root`SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'farm' AND p.proname = 'integration_library_version_capture'`,
        ).toHaveLength(0)
        expect(await queued(f.farm)).toEqual(kept)
        const after = await f.upload(library, gcode(`after down ${f.farm}`))
        if (!after.ok) throw new Error(after.problem)
        expect(await queued(f.farm)).toEqual(kept)
      } finally {
        await runMigrations(root, catalog, { kind: 'up' })
      }
      expect(await triggers()).toEqual(all)
    })
  })
})
