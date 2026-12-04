/**
 * #994: the optional opaque `clientReference` of integration library uploads.
 * The real upload service and HTTP handlers run over the in-process
 * `MemoryLibraryStore`. This proves the service, HTTP and Memory contract
 * only: it is not evidence of Postgres locking, the migration or webhook
 * delivery, which `library-client-reference-postgres.test.ts` covers once it
 * runs. No printer is involved and no command is sent.
 */
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ service: undefined as unknown }))

vi.mock('nuxt/server', () => ({
  useRuntimeConfig: () => ({ library: { enabled: true } }),
}))
vi.mock('../../apps/farm/server/utils/integration-jobs-runtime.ts', () => ({
  integrationLibraryRuntime: async () => ({ service: state.service }),
}))

import {
  IntegrationLibraryService,
  MAX_CLIENT_REFERENCE_BYTES,
  MemoryLibraryStore,
  isClientReference,
  type IntegrationLibraryUploads,
} from '../../apps/farm/server/services/integration-library.ts'
import type { IntegrationGrant } from '../../apps/farm/server/services/integration-apps.ts'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'
import {
  listIntegrationLibrary,
  listIntegrationLibraryVersions,
  readIntegrationLibraryItem,
  uploadIntegrationLibrary,
} from '../../apps/farm/server/utils/integration-library-http.ts'

const FARM = '11111111-1111-4111-8111-111111111111'
const OTHER_FARM = '22222222-2222-4222-8222-222222222222'
const AGENT = '33333333-3333-4333-8333-333333333333'
const APP_A = '55555555-5555-4555-8555-555555555555'
const APP_B = '66666666-6666-4666-8666-666666666666'
const APP_C = '77777777-7777-4777-8777-777777777777'

const gcode = (label: string) =>
  Buffer.from(`; ${label}\nG28\n${'G1 X10 Y10\n'.repeat(20)}`)

afterEach(() => vi.restoreAllMocks())

/** The current world's byte writes: every `retain` of the store. */
let retained: { mock: { calls: unknown[] } } | undefined
const writes = () => retained?.mock.calls.length ?? 0

function principalFor(
  appId: string,
  farms: string[],
  options: {
    printer?: string | null
    scopes?: IntegrationGrant['scopes']
  } = {},
): IntegrationPrincipal {
  const scopes: IntegrationGrant['scopes'] = options.scopes ?? [
    'library:read',
    'library:write',
  ]
  return {
    appId,
    scopes,
    grants: farms.map((farmId) => ({
      id: randomUUID(),
      appId,
      farmId,
      printerAssignmentId: options.printer ?? null,
      scopes,
      requiresApproval: false,
      createdAt: 1,
      disabledAt: null,
      disabledReason: null,
    })),
  }
}
const appA = principalFor(APP_A, [FARM])
const appB = principalFor(APP_B, [FARM])
const appC = principalFor(APP_C, [FARM])

function world() {
  const store = new MemoryLibraryStore()
  for (const farm of [FARM, OTHER_FARM]) {
    store.modes.set(farm, 'connector')
    store.agents.set(farm, AGENT)
  }
  retained = vi.spyOn(store, 'retain')
  const service = new IntegrationLibraryService(store)
  state.service = service
  return { store, service }
}

const base = 'https://farm.test/api/integrations/v1/library'

/** POST /library with an exact JSON text body. */
function postRaw(
  principal: IntegrationPrincipal,
  body: string | Uint8Array<ArrayBuffer>,
) {
  return uploadIntegrationLibrary(
    new Request(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    }),
    principal,
  ) as Promise<Response>
}

function post(
  principal: IntegrationPrincipal,
  bytes: Uint8Array,
  extra: Record<string, unknown> = {},
  farmId = FARM,
) {
  return postRaw(
    principal,
    JSON.stringify({
      farmId,
      name: 'part.gcode',
      contentBase64: Buffer.from(bytes).toString('base64'),
      ...extra,
    }),
  )
}

type VersionBody = { id: string; clientReference?: string }
type UploadBody = {
  item: { id: string }
  version: VersionBody
  deduplicated: boolean
}

async function created(response: Response): Promise<UploadBody> {
  expect(response.status).toBe(201)
  return (await response.json()) as UploadBody
}

/** A handler's JSON body, whether it answered a value or a Response. */
async function bodyOf(value: unknown) {
  return value instanceof Response ? await value.json() : value
}

type ListBody = {
  data: { id: string; latest: VersionBody }[]
  status?: number
}
type ItemBody = { latest: VersionBody; status?: number }
type VersionsBody = { data: VersionBody[]; status?: number }

async function listed(
  principal: IntegrationPrincipal,
  farmId = FARM,
): Promise<ListBody> {
  const request = new Request(`${base}?farmId=${farmId}`)
  return bodyOf(await listIntegrationLibrary(request, principal))
}

async function item(
  principal: IntegrationPrincipal,
  itemId: string,
): Promise<ItemBody> {
  return bodyOf(await readIntegrationLibraryItem(principal, itemId))
}

async function versions(
  principal: IntegrationPrincipal,
  itemId: string,
): Promise<VersionsBody> {
  const request = new Request(`${base}/${itemId}/versions`)
  return bodyOf(
    await listIntegrationLibraryVersions(request, principal, itemId),
  )
}

/** Every read view of one item, as `principal` sees it. */
async function seenBy(principal: IntegrationPrincipal, itemId: string) {
  const list = await listed(principal)
  return {
    list: list.data.find((entry) => entry.id === itemId)?.latest,
    get: (await item(principal, itemId)).latest,
    versions: (await versions(principal, itemId)).data[0],
  }
}

/** An otherwise valid upload body, still open for one more field. */
const header = JSON.stringify({
  farmId: FARM,
  name: 'part.gcode',
  contentBase64: Buffer.from(gcode('raw')).toString('base64'),
}).slice(0, -1)

describe('validation, before any bytes are written', () => {
  it.each([
    ['null', 'null'],
    ['a number', '42'],
    ['a boolean', 'true'],
    ['an object', '{"ref":"x"}'],
    ['an array', '["x"]'],
    ['NUL', '"a\\u0000b"'],
    ['an unpaired high surrogate', '"a\\ud800b"'],
    ['an unpaired low surrogate', '"\\udc00"'],
    ['reversed surrogates', '"\\udc00\\ud800"'],
    ['2049 ASCII bytes', JSON.stringify('x'.repeat(2049))],
    ['2050 UTF-8 bytes in 1025 characters', JSON.stringify('é'.repeat(1025))],
  ])('refuses %s with 400 invalid-request', async (_, value) => {
    const { store, service } = world()
    const find = vi.spyOn(store.uploads, 'find')
    const response = await postRaw(
      appA,
      `${header},"clientReference":${value}}`,
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ status: 400 })
    expect(writes()).toBe(0)
    expect(find).not.toHaveBeenCalled()
    expect((await listed(appA)).data).toEqual([])
    expect(service.events).toEqual([])
    expect(service.audits).toEqual([])
  })

  it('refuses malformed UTF-8 on the wire instead of replacing it', async () => {
    const { service } = world()
    const prefix = Buffer.from(`${header},"clientReference":"a`)
    for (const malformed of [[0xff], [0xc3], [0xed, 0xa0, 0x80]]) {
      const response = await postRaw(
        appA,
        new Uint8Array(
          Buffer.concat([prefix, Buffer.from(malformed), Buffer.from('"}')]),
        ),
      )
      expect(response.status).toBe(400)
    }
    expect(writes()).toBe(0)
    expect(service.events).toEqual([])
  })

  it('the service refuses the same values without HTTP', async () => {
    const { service } = world()
    for (const clientReference of [
      null,
      7,
      {},
      'a\u0000',
      '\ud800',
      'x'.repeat(MAX_CLIENT_REFERENCE_BYTES + 1),
    ])
      expect(
        await service.upload(
          appA,
          {
            farmId: FARM,
            name: 'part.gcode',
            bytes: gcode('svc'),
            clientReference,
          },
          1 << 20,
        ),
      ).toEqual({ ok: false, problem: 'invalid-request' })
    expect(writes()).toBe(0)
  })

  it('accepts the exact bounds and keeps every code unit', () => {
    for (const value of [
      '',
      ' ',
      '\ufffd',
      '\ud83d\ude00',
      'x'.repeat(MAX_CLIENT_REFERENCE_BYTES),
      'é'.repeat(MAX_CLIENT_REFERENCE_BYTES / 2),
    ])
      expect(isClientReference(value)).toBe(true)
    // 2047 ASCII bytes plus a 2-byte character exceeds the bound.
    expect(isClientReference('x'.repeat(2047) + 'é')).toBe(false)
  })
})

describe('opaque round trip', () => {
  it.each([
    ['the empty string', ''],
    ['whitespace and case', '  Order #42 \t\n A-b '],
    ['composed and decomposed Unicode', 'café cafe\u0301 中文 \ud83d\ude00'],
    ['a literal replacement character', 'x\ufffdy'],
    ['URL-like text, never fetched', 'https://example.invalid/order?id=1'],
    ['the full 2048 bytes', 'é'.repeat(1024)],
  ])('returns %s unchanged on every version view', async (_, reference) => {
    world()
    const fetch = vi.spyOn(globalThis, 'fetch')
    const upload = await created(
      await post(appA, gcode(`opaque ${reference.length}`), {
        clientReference: reference,
      }),
    )
    expect(upload.version.clientReference).toBe(reference)
    expect(await seenBy(appA, upload.item.id)).toEqual({
      list: { ...upload.version },
      get: { ...upload.version },
      versions: { ...upload.version },
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('omits the field when the app attached none', async () => {
    world()
    const upload = await created(await post(appA, gcode('omitted')))
    expect(upload.version).not.toHaveProperty('clientReference')
    const views = await seenBy(appA, upload.item.id)
    for (const view of Object.values(views))
      expect(view).not.toHaveProperty('clientReference')
  })

  it('never puts a reference in events or audits', async () => {
    const { service } = world()
    const reference = 'secret-order-ref-994'
    const upload = await created(
      await post(appA, gcode('private'), { clientReference: reference }),
    )
    expect(upload.version.clientReference).toBe(reference)
    expect(service.events).toHaveLength(1)
    expect(JSON.stringify(service.events)).not.toContain(reference)
    expect(JSON.stringify(service.audits)).not.toContain(reference)
    // Item metadata carries no reference.
    const metadata = await service.itemMetadata(appA, upload.item.id)
    expect(JSON.stringify(metadata)).not.toContain(reference)
  })
})

describe('first reference wins', () => {
  it('a repeated upload keeps the original reference and adds nothing', async () => {
    const { store, service } = world()
    const bytes = gcode('first wins')
    const first = await created(
      await post(appA, bytes, { clientReference: 'first' }),
    )
    const second = await created(
      await post(appA, bytes, { clientReference: 'second' }),
    )
    const third = await created(await post(appA, bytes))
    expect(second).toEqual({ ...first, deduplicated: true })
    expect(third).toEqual({ ...first, deduplicated: true })
    expect(first.version.clientReference).toBe('first')
    expect((await store.list(FARM, null, 100)).length).toBe(1)
    expect(service.events).toHaveLength(1)
    expect((await seenBy(appA, first.item.id)).get.clientReference).toBe(
      'first',
    )
  })

  it('a version uploaded without one can receive one later, once', async () => {
    const { service } = world()
    const bytes = gcode('late')
    const plain = await created(await post(appA, bytes))
    expect(plain.version).not.toHaveProperty('clientReference')
    const late = await created(
      await post(appA, bytes, { clientReference: 'late' }),
    )
    expect(late).toEqual({
      ...plain,
      version: { ...plain.version, clientReference: 'late' },
      deduplicated: true,
    })
    const ignored = await created(
      await post(appA, bytes, { clientReference: 'later' }),
    )
    expect(ignored.version.clientReference).toBe('late')
    // Attaching a reference creates no version and no event.
    expect(service.events).toHaveLength(1)
    expect((await versions(appA, plain.item.id)).data).toHaveLength(1)
  })

  it('concurrent uploads of one file agree on one first reference', async () => {
    const { store, service } = world()
    // Both uploads pass the unlocked lookup before either is recorded.
    const plain = store.uploads
    let looked = 0
    let release!: () => void
    const both = new Promise<void>((resolve) => (release = resolve))
    const gated: IntegrationLibraryUploads = {
      find: async (identity) => {
        const found = await plain.find(identity)
        if (++looked === 2) release()
        await both
        return found
      },
      findOrCreate: (input) => plain.findOrCreate(input),
      clientReferences: (query) => plain.clientReferences!(query),
    }
    Object.defineProperty(store, 'uploads', { value: gated })
    const bytes = gcode('concurrent')
    const results = await Promise.all([
      post(appA, bytes, { clientReference: 'left' }),
      post(appA, bytes, { clientReference: 'right' }),
    ])
    const bodies = await Promise.all(results.map(created))
    expect(bodies.map((body) => body.deduplicated).sort()).toEqual([
      false,
      true,
    ])
    const winner = bodies.find((body) => !body.deduplicated)!
    expect(['left', 'right']).toContain(winner.version.clientReference)
    for (const body of bodies) expect(body.version).toEqual(winner.version)
    expect(service.events).toHaveLength(1)
    expect((await store.list(FARM, null, 100)).length).toBe(1)
    expect((await item(appA, winner.item.id)).latest).toEqual(winner.version)
  })
})

describe('privacy', () => {
  it('each app sees only its own reference to a shared version', async () => {
    const { service } = world()
    const bytes = gcode('shared')
    const a = await created(await post(appA, bytes, { clientReference: 'A' }))
    const b = await created(await post(appB, bytes, { clientReference: 'B' }))
    const c = await created(await post(appC, bytes))
    // Deduplication ignores the reference: one version for every app.
    expect(b.version.id).toBe(a.version.id)
    expect(c.version.id).toBe(a.version.id)
    expect(b.deduplicated).toBe(true)
    expect(b.version.clientReference).toBe('B')
    expect(c.version).not.toHaveProperty('clientReference')
    expect(service.events).toHaveLength(1)
    for (const view of Object.values(await seenBy(appA, a.item.id)))
      expect(view?.clientReference).toBe('A')
    for (const view of Object.values(await seenBy(appB, a.item.id)))
      expect(view?.clientReference).toBe('B')
    for (const view of Object.values(await seenBy(appC, a.item.id)))
      expect(view).not.toHaveProperty('clientReference')
  })

  it('grants are checked first: foreign farms and printer-only grants see nothing', async () => {
    world()
    const upload = await created(
      await post(appA, gcode('foreign'), { clientReference: 'mine' }),
    )
    // The same app through a grant for another farm only.
    const elsewhere = principalFor(APP_A, [OTHER_FARM])
    expect((await item(elsewhere, upload.item.id)).status).toBe(404)
    expect((await versions(elsewhere, upload.item.id)).status).toBe(404)
    expect((await listed(elsewhere, OTHER_FARM)).data).toEqual([])
    expect((await listed(elsewhere)).status).toBe(404)
    // A printer-only grant of the same app.
    const printerOnly = principalFor(APP_A, [FARM], { printer: randomUUID() })
    expect((await item(printerOnly, upload.item.id)).status).toBe(404)
    expect((await versions(printerOnly, upload.item.id)).status).toBe(404)
    // library:write alone cannot read it.
    const writeOnly = principalFor(APP_A, [FARM], { scopes: ['library:write'] })
    expect((await item(writeOnly, upload.item.id)).status).toBe(403)
  })

  it('a reference in another farm is a different association', async () => {
    world()
    const both = principalFor(APP_A, [FARM, OTHER_FARM])
    const bytes = gcode('two farms')
    const here = await created(
      await post(both, bytes, { clientReference: 'here' }),
    )
    const there = await created(
      await post(both, bytes, { clientReference: 'there' }, OTHER_FARM),
    )
    expect(there.version.id).not.toBe(here.version.id)
    expect(there.deduplicated).toBe(false)
    expect(here.version.clientReference).toBe('here')
    expect(there.version.clientReference).toBe('there')
    expect((await item(both, here.item.id)).latest.clientReference).toBe('here')
  })

  it('the body cannot choose the app: an appId field is refused', async () => {
    const { service } = world()
    const response = await post(appA, gcode('spoof'), {
      clientReference: 'x',
      appId: APP_B,
    })
    expect(response.status).toBe(400)
    expect(writes()).toBe(0)
    expect(service.events).toEqual([])
  })
})

describe('a store without the reference capability', () => {
  function legacy() {
    const { store } = world()
    const memory = store.uploads
    const uploads: IntegrationLibraryUploads = {
      find: (identity) => memory.find(identity),
      findOrCreate: (input) => memory.findOrCreate(input),
    }
    Object.defineProperty(store, 'uploads', { value: uploads })
    const find = vi.spyOn(uploads, 'find')
    const findOrCreate = vi.spyOn(uploads, 'findOrCreate')
    return { store, find, findOrCreate }
  }

  it('answers 503 for a named reference before any bytes are written', async () => {
    const { find, findOrCreate } = legacy()
    for (const clientReference of ['x', '']) {
      const response = await post(appA, gcode('legacy ref'), {
        clientReference,
      })
      expect(response.status).toBe(503)
    }
    expect(writes()).toBe(0)
    expect(find).not.toHaveBeenCalled()
    expect(findOrCreate).not.toHaveBeenCalled()
    expect((await listed(appA)).data).toEqual([])
  })

  it('still stores an upload without one, with no client input or field', async () => {
    const { findOrCreate } = legacy()
    const upload = await created(await post(appA, gcode('legacy plain')))
    expect(upload.version).not.toHaveProperty('clientReference')
    expect(findOrCreate).toHaveBeenCalledTimes(1)
    expect(findOrCreate.mock.calls[0]![0]).not.toHaveProperty('client')
    for (const view of Object.values(await seenBy(appA, upload.item.id)))
      expect(view).not.toHaveProperty('clientReference')
  })
})
