import { beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => vi.fn())
// The real runtime opens a database pool; only the handler boundary is under test.
vi.mock('../../apps/farm/server/utils/integration-jobs-runtime.ts', () => ({
  integrationLibraryDeletionRuntime: runtime,
}))

import {
  IntegrationLibraryDeletionService,
  type LibraryVersionDeletionStore,
} from '../../apps/farm/server/services/integration-library-deletion.ts'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'
import { deleteIntegrationLibraryVersion } from '../../apps/farm/server/utils/integration-library-deletion-http.ts'

const FARM_A = 'aaaaaaaa-1111-4111-8111-111111111111'
const FARM_B = 'bbbbbbbb-2222-4222-8222-222222222222'
const APP = 'cccccccc-3333-4333-8333-333333333333'
const ITEM = 'dddddddd-4444-4444-8444-444444444444'
const VERSION = 'eeeeeeee-5555-4555-8555-555555555555'

const principal = {
  appId: APP,
  scopes: ['library:read', 'library:write'],
  grants: [
    { farmId: FARM_A, printerAssignmentId: null, scopes: ['library:write'] },
    { farmId: FARM_B, printerAssignmentId: null, scopes: ['library:read'] },
  ],
} as unknown as IntegrationPrincipal

const farmOf = vi.fn<LibraryVersionDeletionStore['farmOf']>()
const softDelete = vi.fn<LibraryVersionDeletionStore['softDelete']>()

beforeEach(() => {
  farmOf.mockReset().mockResolvedValue(FARM_A)
  softDelete.mockReset().mockResolvedValue('deleted')
  runtime.mockReset().mockResolvedValue({
    service: new IntegrationLibraryDeletionService(
      { farmOf, softDelete },
      () => 7,
    ),
  })
})

function remove(body?: BodyInit, { itemId = ITEM, versionId = VERSION } = {}) {
  const request = new Request(
    `https://farm.invalid/api/integrations/v1/library/items/${itemId}/versions/${versionId}`,
    {
      method: 'DELETE',
      ...(body === undefined ? {} : { body, duplex: 'half' }),
    } as RequestInit,
  )
  return deleteIntegrationLibraryVersion(
    request,
    principal,
    itemId,
    versionId,
    { 'ratelimit-remaining': '9' },
  )
}

const streamOf = (...chunks: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })

async function expectRefused(response: Response) {
  expect(response.status).toBe(400)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('ratelimit-remaining')).toBe('9')
  expect(await response.json()).toMatchObject({ code: 'invalid-request' })
  expect(runtime).not.toHaveBeenCalled()
  expect(farmOf).not.toHaveBeenCalled()
  expect(softDelete).not.toHaveBeenCalled()
}

describe('library version deletion takes no request body', () => {
  it.each<[string, () => BodyInit]>([
    [
      'JSON naming another version',
      () => JSON.stringify({ versionId: FARM_B }),
    ],
    ['an empty JSON object', () => '{}'],
    ['whitespace', () => ' '],
    ['bytes that are not UTF-8', () => new Uint8Array([0xff, 0xfe])],
    [
      'content after an empty chunk',
      () => streamOf(new Uint8Array(), new Uint8Array([0])),
    ],
  ])('refuses %s before any delete', async (_name, body) => {
    await expectRefused(await remove(body()))
  })

  it('refuses a body that cannot be read, without a delete', async () => {
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('aborted'))
      },
    })
    await expectRefused(await remove(broken))
  })

  // A Node server may expose a stream even for a DELETE that sent no bytes.
  it.each<[string, () => BodyInit | undefined]>([
    ['no body', () => undefined],
    ['an empty stream', () => streamOf()],
    ['only empty chunks', () => streamOf(new Uint8Array())],
  ])('still deletes with %s', async (_name, body) => {
    const response = await remove(body())
    expect(response.status).toBe(204)
    expect(softDelete).toHaveBeenCalledOnce()
  })
})

describe('library version deletion binding', () => {
  it('binds the lowercased item and version, the app and the version farm', async () => {
    const response = await remove(undefined, {
      itemId: ITEM.toUpperCase(),
      versionId: VERSION.toUpperCase(),
    })
    expect(response.status).toBe(204)
    expect(farmOf).toHaveBeenCalledWith(VERSION)
    expect(softDelete).toHaveBeenCalledExactlyOnceWith({
      farmId: FARM_A,
      itemId: ITEM,
      versionId: VERSION,
      appId: APP,
      now: 7,
    })
  })

  it('does not lend a write grant of one farm to a read-only grant of another', async () => {
    farmOf.mockResolvedValue(FARM_B)
    const response = await remove()
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ code: 'not-found' })
    expect(softDelete).not.toHaveBeenCalled()
  })
})
