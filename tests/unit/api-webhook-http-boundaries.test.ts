import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// No DNS or socket may leave this file: both are replaced before the import.
const network = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }))
vi.mock('node:dns/promises', () => ({ lookup: network.lookup }))
vi.mock('node:https', () => ({ request: network.request }))

import { webhookRequest } from '../../apps/farm/server/services/webhook-http.ts'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'

type Store = Parameters<typeof webhookRequest>[2]

const url = 'https://farm.example/api/integrations/v1/webhooks'
const publicTarget = 'https://8.8.8.8/hook'
const owner = randomUUID()
const stranger = randomUUID()
const signingSecret = 'unit-test-signing-secret'.repeat(2)

function principal(
  appId = owner,
  grantScopes: IntegrationPrincipal['scopes'] = ['events:subscribe'],
): IntegrationPrincipal {
  return {
    appId,
    scopes: ['events:subscribe'],
    grants: [
      {
        id: randomUUID(),
        appId,
        farmId: randomUUID(),
        printerAssignmentId: null,
        scopes: [...grantScopes],
        requiresApproval: false,
        createdAt: 1,
        disabledAt: null,
        disabledReason: null,
      },
    ],
  }
}

/** In-memory double that, like the real store, matches rows by owner. */
function fakeStore() {
  const subscription = randomUUID()
  const rows = new Map<string, string>([[subscription, owner]])
  const store = {
    list: vi.fn<Store['list']>(async () => ({ data: [], nextCursor: null })),
    sandbox: vi.fn<Store['sandbox']>(async () => false),
    create: vi.fn<Store['create']>(async (_, input) => ({
      id: randomUUID(),
      ...input,
      createdAt: 100,
      signingSecret,
    })),
    delete: vi.fn<Store['delete']>(
      async (appId, id) => rows.get(id) === appId && rows.delete(id),
    ),
    queueTest: vi.fn<Store['queueTest']>(async (appId, id) =>
      rows.get(id) === appId ? { eventId: randomUUID() } : null,
    ),
  }
  const untouched = () => {
    for (const method of Object.values(store))
      expect(method).not.toHaveBeenCalled()
  }
  return { store, rows, subscription, untouched }
}

function post(
  body: BodyInit,
  headers: Record<string, string> = {},
  target = url,
) {
  return new Request(target, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
    duplex: 'half',
  } as RequestInit)
}

const valid = { url: publicTarget, events: ['job.ended'] }

async function problem(response: Response, status: number, code: string) {
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const text = await response.text()
  expect(JSON.parse(text)).toMatchObject({ code })
  expect(text).not.toContain(signingSecret)
}

beforeEach(() => {
  network.lookup.mockReset().mockRejectedValue(new Error('no DNS in tests'))
  network.request.mockReset()
})

describe('webhook HTTP owner and grant boundaries', () => {
  it('refuses every operation when no grant carries events:subscribe', async () => {
    const { store, subscription, untouched } = fakeStore()
    // The token claims the scope, but no effective grant backs it.
    const ungranted = principal(owner, ['printers:read'])
    const calls: [Request, string?][] = [
      [new Request(url)],
      [post(JSON.stringify(valid))],
      [new Request(url, { method: 'DELETE' }), subscription],
      [new Request(url, { method: 'POST' }), subscription],
      // The scope refusal precedes id validation.
      [new Request(url, { method: 'DELETE' }), 'not-a-uuid'],
    ]
    for (const [request, id] of calls) {
      await problem(
        await webhookRequest(request, ungranted, store, {}, id),
        403,
        'insufficient-scope',
      )
      expect(request.bodyUsed).toBe(false)
    }
    untouched()
  })

  it('never reaches the store for a malformed subscription id', async () => {
    const { store, subscription, untouched } = fakeStore()
    for (const id of ['', subscription + "' OR 1=1", subscription + '/test'])
      for (const method of ['DELETE', 'POST'])
        await problem(
          await webhookRequest(
            new Request(url, { method }),
            principal(),
            store,
            {},
            id,
          ),
          400,
          'invalid-request',
        )
    untouched()
  })

  it('hides another app’s subscription and leaves it in place', async () => {
    const { store, rows, subscription } = fakeStore()
    // A caller-chosen app id in the query has no effect on the owner.
    const target = `${url}/${subscription}?appId=${owner}`
    for (const method of ['POST', 'DELETE'])
      await problem(
        await webhookRequest(
          new Request(target, { method }),
          principal(stranger),
          store,
          {},
          subscription,
        ),
        404,
        'not-found',
      )
    expect(store.queueTest).toHaveBeenCalledExactlyOnceWith(
      stranger,
      subscription,
    )
    expect(store.delete).toHaveBeenCalledExactlyOnceWith(stranger, subscription)
    expect(rows.get(subscription)).toBe(owner)

    const removed = await webhookRequest(
      new Request(url, { method: 'DELETE' }),
      principal(),
      store,
      {},
      subscription,
    )
    expect(removed.status).toBe(204)
    expect(rows.has(subscription)).toBe(false)
  })

  it('queues a test only for an empty body and answers with the event id alone', async () => {
    const { store, subscription } = fakeStore()
    for (const body of [JSON.stringify({ url: publicTarget }), ' ', '{}'])
      await problem(
        await webhookRequest(post(body), principal(), store, {}, subscription),
        400,
        'invalid-request',
      )
    expect(store.queueTest).not.toHaveBeenCalled()

    const queued = await webhookRequest(
      post(''),
      principal(),
      store,
      {},
      subscription,
    )
    expect(queued.status).toBe(202)
    expect(Object.keys((await queued.json()) as object)).toEqual(['eventId'])
    expect(network.request).not.toHaveBeenCalled()
  })

  it('refuses ambiguous or non-canonical pagination before listing', async () => {
    const { store, untouched } = fakeStore()
    const after = randomUUID()
    const cursor = Buffer.from(after).toString('base64url')
    for (const query of [
      'limit=1&limit=2',
      `cursor=${cursor}&cursor=${cursor}`,
      'limit=101',
      'limit=1.5',
      'limit=1e1',
      'limit=',
      'cursor=',
      `cursor=${cursor}%3D%3D`,
      `cursor=${Buffer.from('not-a-uuid').toString('base64url')}`,
      `cursor=${'A'.repeat(513)}`,
    ])
      await problem(
        await webhookRequest(
          new Request(`${url}?${query}`),
          principal(),
          store,
          {},
        ),
        400,
        'invalid-request',
      )
    untouched()

    const page = await webhookRequest(
      new Request(`${url}?limit=100&cursor=${cursor}&appId=${stranger}`),
      principal(),
      store,
      {},
    )
    expect(page.status).toBe(200)
    expect(store.list).toHaveBeenCalledExactlyOnceWith(owner, after, 100)
  })
})

describe('webhook HTTP settings boundaries', () => {
  it('refuses malformed settings without a store call or outgoing request', async () => {
    const { store, untouched } = fakeStore()
    const bodies: unknown[] = [
      null,
      [valid],
      publicTarget,
      { events: valid.events },
      { url: publicTarget },
      { ...valid, url: [publicTarget] },
      { ...valid, events: 'job.ended' },
      { ...valid, events: [] },
      { ...valid, events: ['job.ended', 'job.ended'] },
      { ...valid, events: ['job.ended', 'unknown.event'] },
      // Server-owned fields cannot be chosen by the caller.
      { ...valid, appId: stranger },
      { ...valid, id: randomUUID() },
      { ...valid, signingSecret },
      { ...valid, sandbox: true },
      { ...valid, description: null },
      { ...valid, description: 7 },
      { ...valid, description: 'a\0b' },
      { ...valid, description: '🖨'.repeat(256) },
      // A good event list does not rescue a bad URL.
      { ...valid, url: 'http://8.8.8.8/hook' },
      { ...valid, url: 'https://user:password@8.8.8.8/hook' },
      { ...valid, url: publicTarget + '#fragment' },
      { ...valid, url: publicTarget + ' ' },
      { ...valid, url: 'https://8.8.8.8\\@127.0.0.1/hook' },
      { ...valid, url: publicTarget + '/' + 'a'.repeat(2048) },
    ]
    for (const body of bodies)
      await problem(
        await webhookRequest(
          post(JSON.stringify(body)),
          principal(),
          store,
          {},
        ),
        422,
        'validation-failed',
      )
    untouched()
    expect(network.lookup).not.toHaveBeenCalled()
    expect(network.request).not.toHaveBeenCalled()
  })

  it('refuses encoded, undecodable and oversized streamed bodies', async () => {
    const { store, untouched } = fakeStore()
    const json = JSON.stringify(valid)
    await problem(
      await webhookRequest(
        post(json, { 'content-encoding': 'identity' }),
        principal(),
        store,
        {},
      ),
      415,
      'unsupported-media-type',
    )
    await problem(
      await webhookRequest(
        post(new Uint8Array([0x7b, 0xff, 0x7d])),
        principal(),
        store,
        {},
      ),
      400,
      'invalid-request',
    )
    // No content-length: the limit applies to the bytes actually read.
    const chunk = new TextEncoder().encode(' '.repeat(9 * 1024))
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(chunk)
        controller.enqueue(chunk)
        controller.close()
      },
    })
    await problem(
      await webhookRequest(post(stream), principal(), store, {}),
      413,
      'payload-too-large',
    )
    untouched()
  })

  it('fails closed when the target cannot be vetted', async () => {
    const { store } = fakeStore()
    const named = JSON.stringify({
      ...valid,
      url: 'https://hooks.example.invalid/hook',
    })
    for (const answer of [
      () => network.lookup.mockRejectedValueOnce(new Error('ENOTFOUND')),
      () => network.lookup.mockResolvedValueOnce([]),
      () =>
        network.lookup.mockResolvedValueOnce([
          { address: '8.8.8.8', family: 4 },
          { address: '10.0.0.1', family: 4 },
        ]),
    ]) {
      answer()
      await problem(
        await webhookRequest(post(named), principal(), store, {}),
        422,
        'unsafe-target',
      )
    }
    expect(network.lookup).toHaveBeenCalledTimes(3)
    expect(store.create).not.toHaveBeenCalled()
    expect(network.request).not.toHaveBeenCalled()
  })

  it('stops before resolving or creating when the app is gone', async () => {
    const { store } = fakeStore()
    store.sandbox.mockResolvedValueOnce(undefined)
    await problem(
      await webhookRequest(post(JSON.stringify(valid)), principal(), store, {}),
      401,
      'invalid-token',
    )
    expect(store.sandbox).toHaveBeenCalledExactlyOnceWith(owner)
    expect(store.create).not.toHaveBeenCalled()
    expect(network.lookup).not.toHaveBeenCalled()
  })

  it.each([
    ['insufficient-scope', 403],
    ['webhook-limit-reached', 409],
  ] as const)(
    'reports the store refusal %s without a location or secret',
    async (refusal, status) => {
      const { store } = fakeStore()
      store.create.mockResolvedValueOnce(refusal)
      const response = await webhookRequest(
        post(JSON.stringify(valid)),
        principal(),
        store,
        {},
      )
      expect(response.headers.has('location')).toBe(false)
      await problem(response, status, refusal)
    },
  )

  it('returns the secret once, uncacheable, for exactly the accepted settings', async () => {
    const { store } = fakeStore()
    const headers = new Headers({ 'cache-control': 'public, max-age=600' })
    const description = '🖨'.repeat(255)
    const response = await webhookRequest(
      post(
        JSON.stringify({
          description,
          events: ['webhook.test', 'job.ended'],
          url: publicTarget,
        }),
        { 'content-type': 'Application/JSON; charset=utf-8' },
      ),
      principal(),
      store,
      headers,
    )
    expect(response.status).toBe(201)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(headers.get('cache-control')).toBe('public, max-age=600')
    expect(headers.has('location')).toBe(false)
    expect(await response.json()).toMatchObject({ signingSecret })
    expect(store.create).toHaveBeenCalledExactlyOnceWith(owner, {
      url: publicTarget,
      events: ['job.ended', 'webhook.test'],
      description,
    })
    // Subscribing never contacts the target.
    expect(network.request).not.toHaveBeenCalled()
  })
})
