/**
 * #576 / #668: refusal boundaries of the integration library HTTP handlers.
 * Request bodies are fake in-process streams. The service is the real one over
 * `MemoryLibraryStore`. No server, database, Connector or printer is involved.
 */
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  service: undefined as unknown,
  runtimeOpens: 0,
}))

vi.mock('nuxt/server', () => ({
  // A small upload limit: the body bound is then 2 * 8 + 65 536 bytes.
  useRuntimeConfig: () => ({ library: { enabled: true, maxUploadBytes: 8 } }),
}))
vi.mock('../../apps/farm/server/utils/integration-jobs-runtime.ts', () => ({
  integrationLibraryRuntime: async () => {
    state.runtimeOpens += 1
    return { service: state.service }
  },
}))

import {
  IntegrationLibraryService,
  MemoryLibraryStore,
} from '../../apps/farm/server/services/integration-library.ts'
import type { IntegrationGrant } from '../../apps/farm/server/services/integration-apps.ts'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'
import {
  listIntegrationLibrary,
  listIntegrationLibraryVersions,
  patchIntegrationLibraryItemMetadata,
  patchIntegrationLibrarySettings,
  readIntegrationLibraryItemMetadata,
  readIntegrationLibrarySettings,
  uploadIntegrationLibrary,
} from '../../apps/farm/server/utils/integration-library-http.ts'

const FARM_A = '11111111-1111-4111-8111-111111111111'
const FARM_B = '22222222-2222-4222-8222-222222222222'
const AGENT = '33333333-3333-4333-8333-333333333333'
const ITEM = '44444444-4444-4444-8444-444444444444'
const base = 'https://farm.test/api/integrations/v1/library'

type Scope = IntegrationGrant['scopes'][number]

function grant(
  farmId: string,
  scopes: Scope[],
  printerAssignmentId: string | null = null,
): IntegrationGrant {
  return {
    id: randomUUID(),
    appId: 'app',
    farmId,
    printerAssignmentId,
    scopes,
    requiresApproval: false,
    createdAt: 1,
    disabledAt: null,
    disabledReason: null,
  }
}

function principalOf(...grants: IntegrationGrant[]): IntegrationPrincipal {
  return {
    appId: 'app',
    scopes: [...new Set(grants.flatMap((entry) => entry.scopes))],
    grants,
  }
}

const owner = principalOf(
  grant(FARM_A, ['library:read', 'library:write']),
  grant(FARM_B, ['library:read', 'library:write']),
)

let store: MemoryLibraryStore
let service: IntegrationLibraryService

beforeEach(() => {
  store = new MemoryLibraryStore()
  for (const farm of [FARM_A, FARM_B]) {
    store.modes.set(farm, 'connector')
    store.agents.set(farm, AGENT)
  }
  service = new IntegrationLibraryService(store)
  state.service = service
  state.runtimeOpens = 0
})

/** A body stream that only produces a chunk when the handler asks for one. */
function fakeBody(next: (pull: number) => Uint8Array | null) {
  const seen = { pulls: 0, bytes: 0, cancelled: false }
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        seen.pulls += 1
        const chunk = next(seen.pulls)
        if (!chunk) return controller.close()
        seen.bytes += chunk.length
        controller.enqueue(chunk)
      },
      cancel() {
        seen.cancelled = true
      },
    },
    { highWaterMark: 0 },
  )
  return { stream, seen }
}

function send(
  url: string,
  method: 'POST' | 'PATCH',
  body: ReadableStream<Uint8Array> | string,
  headers: Record<string, string> = { 'content-type': 'application/json' },
) {
  return new Request(url, {
    method,
    headers,
    body,
    duplex: 'half',
  } as RequestInit)
}

const bodyRoutes = [
  {
    name: 'upload',
    method: 'POST' as const,
    url: base,
    max: 2 * 8 + 65_536,
    run: (request: Request) => uploadIntegrationLibrary(request, owner),
  },
  {
    name: 'settings change',
    method: 'PATCH' as const,
    url: `${base}/settings`,
    max: 16 * 1024,
    run: (request: Request) => patchIntegrationLibrarySettings(request, owner),
  },
  {
    name: 'metadata change',
    method: 'PATCH' as const,
    url: `${base}/${ITEM}/metadata`,
    max: 32 * 1024,
    run: (request: Request) =>
      patchIntegrationLibraryItemMetadata(request, owner, ITEM),
  },
]

async function expectProblem(
  result: Promise<unknown>,
  status: number,
  code: string,
) {
  const response = (await result) as Response
  expect(response).toBeInstanceOf(Response)
  expect(response.status).toBe(status)
  expect(await response.json()).toMatchObject({ code })
}

describe.each(bodyRoutes)('$name body boundaries', (route) => {
  it.each([
    {
      why: 'a query string naming another farm',
      query: `?farmId=${FARM_B}`,
      headers: { 'content-type': 'application/json' },
      status: 400,
      code: 'invalid-request',
    },
    {
      why: 'an encoded body',
      query: '',
      headers: {
        'content-type': 'application/json',
        'content-encoding': 'gzip',
      },
      status: 415,
      code: 'unsupported-media-type',
    },
    {
      why: 'a media type that only resembles JSON',
      query: '',
      headers: { 'content-type': 'application/json-patch+json' },
      status: 415,
      code: 'unsupported-media-type',
    },
  ])('refuses $why without reading the body', async (refusal) => {
    const { stream, seen } = fakeBody(() => new Uint8Array(1))
    await expectProblem(
      route.run(
        send(
          route.url + refusal.query,
          route.method,
          stream,
          refusal.headers as Record<string, string>,
        ),
      ),
      refusal.status,
      refusal.code,
    )
    expect(seen.pulls).toBe(0)
    expect(state.runtimeOpens).toBe(0)
  })

  it('cancels an endless body at its byte limit', async () => {
    const chunk = 4096
    const { stream, seen } = fakeBody(() => new Uint8Array(chunk).fill(0x20))
    await expectProblem(
      route.run(send(route.url, route.method, stream)),
      413,
      'payload-too-large',
    )
    expect(seen.cancelled).toBe(true)
    expect(seen.bytes).toBeGreaterThan(route.max)
    expect(seen.bytes).toBeLessThanOrEqual(route.max + chunk)
    expect(state.runtimeOpens).toBe(0)
  })

  it('never acts on a body whose stream fails part way', async () => {
    // For the settings route this first chunk is a valid change on its own.
    const first = new TextEncoder().encode(
      JSON.stringify({ farmId: FARM_A, storageMode: 'server' }),
    )
    const stream = new ReadableStream<Uint8Array>(
      {
        pull: (() => {
          let pulls = 0
          return (controller: ReadableStreamDefaultController<Uint8Array>) => {
            pulls += 1
            if (pulls === 1) controller.enqueue(first)
            else controller.error(new Error('connection reset'))
          }
        })(),
      },
      { highWaterMark: 0 },
    )
    await expectProblem(
      route.run(send(route.url, route.method, stream)),
      400,
      'invalid-request',
    )
    expect(state.runtimeOpens).toBe(0)
    expect(store.modes.get(FARM_A)).toBe('connector')
  })
})

describe('upload content', () => {
  it.each([
    ['empty', ''],
    ['non-zero trailing bits', 'QR=='],
    ['excess padding', 'QUJD==='],
    ['padding inside', 'QU=JD'],
    ['a dangling character', 'QUJDR'],
    ['whitespace', 'QU JD'],
    ['the URL-safe alphabet', 'QU-_'],
    ['a data URL', 'data:text/plain;base64,QUJD'],
  ])('refuses %s base64 before the library is opened', async (_, content) => {
    await expectProblem(
      uploadIntegrationLibrary(
        send(
          base,
          'POST',
          JSON.stringify({
            farmId: FARM_A,
            name: 'part.gcode',
            contentBase64: content,
          }),
        ),
        owner,
      ),
      400,
      'invalid-request',
    )
    expect(state.runtimeOpens).toBe(0)
  })
})

describe('ambiguous targets', () => {
  const twice = `farmId=${FARM_A}&farmId=${FARM_B}`
  it.each([
    [
      'list with two farms',
      () => listIntegrationLibrary(new Request(`${base}?${twice}`), owner),
    ],
    [
      'list with a second, differently cased farm key',
      () =>
        listIntegrationLibrary(
          new Request(`${base}?farmId=${FARM_A}&farmid=${FARM_B}`),
          owner,
        ),
    ],
    [
      'list with a printer filter it does not support',
      () =>
        listIntegrationLibrary(
          new Request(`${base}?farmId=${FARM_A}&printerId=${ITEM}`),
          owner,
        ),
    ],
    [
      'settings with two farms',
      () =>
        readIntegrationLibrarySettings(
          new Request(`${base}/settings?${twice}`),
          owner,
        ),
    ],
    [
      'versions with a farm override',
      () =>
        listIntegrationLibraryVersions(
          new Request(`${base}/${ITEM}/versions?farmId=${FARM_B}`),
          owner,
          ITEM,
        ),
    ],
    [
      'metadata read with a farm override',
      () =>
        readIntegrationLibraryItemMetadata(
          new Request(`${base}/${ITEM}/metadata?farmId=${FARM_B}`),
          owner,
          ITEM,
        ),
    ],
  ])('refuses %s instead of picking one', async (_, run) => {
    await expectProblem(run(), 400, 'invalid-request')
    expect(state.runtimeOpens).toBe(0)
  })
})

/**
 * Farm A: read farm-wide, write only for one printer. Farm B: write only,
 * farm-wide. The token holds both scopes, but no grant may lend its scope to
 * another farm or widen a printer grant.
 */
describe('grants split across farms and printers', () => {
  const split = principalOf(
    grant(FARM_A, ['library:read']),
    grant(FARM_A, ['library:write'], randomUUID()),
    grant(FARM_B, ['library:write']),
  )

  const upload = (principal: IntegrationPrincipal, farmId: string) =>
    uploadIntegrationLibrary(
      send(
        base,
        'POST',
        JSON.stringify({
          farmId,
          name: 'a.goo',
          resinProfile: 'elegoo:mars-5-ultra',
          contentBase64: Buffer.from('resin').toString('base64'),
        }),
      ),
      principal,
    ) as Promise<Response>

  it('refuses writes to farm A and stores nothing', async () => {
    const retain = vi.spyOn(store, 'retain')
    const setMode = vi.spyOn(store, 'setMode')
    await expectProblem(upload(split, FARM_A), 404, 'not-found')
    await expectProblem(
      patchIntegrationLibrarySettings(
        send(
          `${base}/settings`,
          'PATCH',
          JSON.stringify({ farmId: FARM_A, storageMode: 'server' }),
        ),
        split,
      ),
      404,
      'not-found',
    )
    expect(retain).not.toHaveBeenCalled()
    expect(setMode).not.toHaveBeenCalled()
    expect(service.events).toEqual([])
    expect(service.audits).toEqual([])
  })

  it('refuses a metadata change of a farm A item it can read', async () => {
    const created = await upload(owner, FARM_A)
    expect(created.status).toBe(201)
    const { item } = (await created.json()) as { item: { id: string } }
    const url = `${base}/${item.id}/metadata`
    const read = async () =>
      (await (
        (await readIntegrationLibraryItemMetadata(
          new Request(url),
          split,
          item.id,
        )) as Response
      ).json()) as { title: string; metadataRevision: number }
    const before = await read()
    expect(before.title).toBe('a')
    await expectProblem(
      patchIntegrationLibraryItemMetadata(
        send(
          url,
          'PATCH',
          JSON.stringify({
            expectedMetadataRevision: before.metadataRevision,
            title: 'taken over',
          }),
        ),
        split,
        item.id,
      ),
      404,
      'not-found',
    )
    expect(await read()).toEqual(before)
  })

  it('refuses farm B reads, and allows each farm its own grant', async () => {
    await expectProblem(
      listIntegrationLibrary(new Request(`${base}?farmId=${FARM_B}`), split),
      404,
      'not-found',
    )
    await expectProblem(
      readIntegrationLibrarySettings(
        new Request(`${base}/settings?farmId=${FARM_B}`),
        split,
      ),
      404,
      'not-found',
    )
    expect((await upload(split, FARM_B)).status).toBe(201)
    expect(
      await readIntegrationLibrarySettings(
        new Request(`${base}/settings?farmId=${FARM_A}`),
        split,
      ),
    ).toEqual({ farmId: FARM_A, storageMode: 'connector' })
  })
})
