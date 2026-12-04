import { describe, expect, it } from 'vitest'
import type {
  ImportOptions,
  ImportReport,
  ImportResult,
} from '../../apps/farm/server/storage/postgres-spool-library-import.ts'
import type { ImportBundle } from '../../apps/farm/server/utils/spool-library-import/bundle.ts'
import {
  runSpoolLibraryImport,
  spoolLibraryImportBody,
  type PipelineDependencies,
} from '../../apps/farm/server/utils/spool-library-import/pipeline.ts'

const spoolman = 'http://spoolman.example.invalid:7912'
const token = 'synthetic-upstream-token-0123456789'
const authority = {
  sessionRecordId: 'pipeline-session',
  policy: { idleTimeoutMs: 60_000 },
  farmId: '11111111-1111-4111-8111-111111111111',
}
const zero = {
  created: 0,
  updated: 0,
  unchanged: 0,
  adopted: 0,
  conflicts: 0,
}
const report: ImportReport = {
  runId: 'run',
  dryRun: true,
  sourceKey: 'shelf-a',
  vendors: { ...zero, adopted: 1 },
  filaments: { ...zero, unchanged: 2 },
  spools: { ...zero, created: 3, updated: 1, conflicts: 1 },
  fields: zero,
  settings: zero,
  truncated: 2,
  skippedSettings: ['base_url'],
  conflicts: [{ kind: 'spool', id: '4' }],
}

type Reply = (url: URL) => Response

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

/** A complete, empty Spoolman. */
const emptyLibrary: Reply = (url) =>
  json(
    url.pathname === '/api/v1/info' || url.pathname === '/api/v1/setting/'
      ? {}
      : [],
  )

function fixture(
  reply: Reply = emptyLibrary,
  allowedOrigins: readonly string[] = [spoolman],
) {
  const imports: { bundle: ImportBundle; options: ImportOptions }[] = []
  const fetched: string[] = []
  const state: { result: ImportResult } = { result: { ok: true, report } }
  const deps: PipelineDependencies = {
    allowedOrigins,
    importer: {
      async importBundle(_authority, bundle, options) {
        imports.push({ bundle, options })
        return state.result
      },
    },
    fetch: (async (url: string) => {
      fetched.push(url)
      return reply(new URL(url))
    }) as typeof fetch,
  }
  const run = (body: unknown) =>
    runSpoolLibraryImport(authority, spoolLibraryImportBody.parse(body), deps)
  return { run, imports, fetched, state }
}

describe('spool import pipeline boundaries', () => {
  it('imports none of a JSON or CSV payload when one record is invalid', async () => {
    for (const [body, path] of [
      [
        {
          format: 'json',
          data: { vendors: [{ id: 1, name: 'Valid' }, { id: 2 }] },
        },
        'vendors[1].name',
      ],
      [
        { format: 'csv', entity: 'vendors', csv: 'id,name\n1,Valid\n2,\n' },
        'vendors[1].name',
      ],
      // Refused by the CSV reader, before normalization.
      [
        { format: 'csv', entity: 'vendors', csv: 'id,name\n1,Valid\n2,a,b\n' },
        'csv.row[2]',
      ],
    ] as const) {
      const f = fixture()
      const result = await f.run(body)
      expect(result).toMatchObject({ ok: false, reason: 'invalid-input' })
      expect(result.ok ? [] : result.problems?.map((p) => p.path)).toEqual([
        path,
      ])
      expect(f.imports).toEqual([])
    }
  })

  it('imports nothing when a later spool page fails after earlier reads succeeded', async () => {
    const spools = Array.from({ length: 200 }, (_, i) => ({
      id: i + 1,
      filament_id: 1,
    }))
    for (const [status, reason] of [
      [500, 'source-unavailable'],
      [401, 'source-unauthorized'],
    ] as const) {
      const f = fixture((url) => {
        if (url.pathname === '/api/v1/vendor')
          return json([{ id: 1, name: 'V' }])
        if (url.pathname === '/api/v1/filament')
          return json([{ id: 1, density: 1.2, diameter: 1.75 }])
        if (url.pathname !== '/api/v1/spool') return emptyLibrary(url)
        return url.searchParams.get('offset') === '0'
          ? json(spools)
          : json({}, status)
      })
      await expect(
        f.run({
          format: 'spoolman-api',
          origin: spoolman,
          bearerToken: token,
        }),
      ).resolves.toStrictEqual({ ok: false, reason })
      expect(f.fetched.at(-1)).toContain('/api/v1/spool?limit=200&offset=200')
      expect(f.imports).toEqual([])
    }
  })

  it('keeps one default source identity per origin, however the origin is spelled', async () => {
    const other = 'http://spoolman.example.invalid:7913'
    const f = fixture(emptyLibrary, [spoolman, other])
    for (const origin of [
      spoolman,
      `${spoolman}/`,
      'HTTP://Spoolman.Example.Invalid:7912',
      other,
    ])
      expect((await f.run({ format: 'spoolman-api', origin })).ok).toBe(true)
    const keys = f.imports.map((i) => i.options.sourceKey)
    expect(new Set(keys.slice(0, 3)).size).toBe(1)
    // A different library must not inherit the first one's record identities.
    expect(keys[3]).not.toBe(keys[0])
  })

  it('reads nothing from an origin differing from the allowlist by scheme or port, or with no allowlist', async () => {
    for (const [origin, allowed] of [
      ['https://spoolman.example.invalid:7912', [spoolman]],
      ['http://spoolman.example.invalid', [spoolman]],
      [spoolman, []],
    ] as const) {
      const f = fixture(emptyLibrary, allowed)
      await expect(
        f.run({ format: 'spoolman-api', origin, bearerToken: token }),
      ).resolves.toStrictEqual({ ok: false, reason: 'source-not-allowed' })
      expect(f.fetched).toEqual([])
      expect(f.imports).toEqual([])
    }
  })

  it('gives CSV imports their own default source and format', async () => {
    const f = fixture()
    await f.run({
      format: 'csv',
      entity: 'spools',
      csv: 'id,filament.id,filament.density,filament.diameter\n7,3,1.24,1.75\n',
    })
    expect(f.imports[0]?.options).toEqual({
      sourceKey: 'csv-default',
      format: 'csv',
      dryRun: false,
      onCollision: 'adopt',
      onConflict: 'keep-local',
    })
    expect(f.imports[0]?.bundle.spools).toMatchObject([
      { upstreamId: '7', filamentUpstreamId: '3' },
    ])
  })

  it('forwards the chosen source and options and returns the store report unchanged', async () => {
    const f = fixture()
    const chosen = {
      dryRun: true,
      onCollision: 'create',
      onConflict: 'overwrite',
    } as const
    for (const body of [
      { format: 'json', data: {} },
      { format: 'csv', entity: 'vendors', csv: 'id,name\n1,V\n' },
      { format: 'spoolman-api', origin: spoolman },
    ]) {
      const result = await f.run({ ...body, ...chosen, source: 'shelf-a' })
      expect(result).toStrictEqual({ ok: true, report })
      expect(f.imports.at(-1)?.options).toEqual({
        ...chosen,
        sourceKey: 'shelf-a',
        format: body.format,
      })
    }
  })

  it('reports a store refusal as a failure even for a dry run, adding no problem list', async () => {
    const f = fixture()
    f.state.result = { ok: false, reason: 'busy' }
    await expect(
      f.run({ format: 'json', data: {}, dryRun: true }),
    ).resolves.toStrictEqual({ ok: false, reason: 'busy' })
    expect(f.imports).toHaveLength(1)
  })
})
