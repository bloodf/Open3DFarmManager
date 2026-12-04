/**
 * Boundaries of the Spoolman feed hooks, with fake peers and fake storage:
 * what a peer hears, and what it stops hearing after refusal or teardown.
 * Credential revocation is covered by `spoolman-feed-revocation.test.ts`.
 */
import { expect, test } from 'vitest'
import {
  issueLegacyToken,
  parseLegacyToken,
} from '../../apps/farm/server/storage/spool-library-credential.ts'
import {
  buildFeedEvent,
  MAX_FEEDS_PER_FARM,
  SpoolFeedBus,
} from '../../apps/farm/server/utils/spool-library/events.ts'
import type { SpoolLibraryStorage } from '../../apps/farm/server/utils/spool-library/scope.ts'
import {
  createSpoolFeedHooks,
  type FeedPeer,
} from '../../apps/farm/server/utils/spool-library/ws-feed.ts'

const FARM_A = '11111111-1111-4111-8111-111111111111'
const FARM_B = '22222222-2222-4222-8222-222222222222'

const event = (resource: 'spool' | 'vendor', id: string) =>
  buildFeedEvent('updated', resource, id, { id: Number(id) }, 0)

function fixture() {
  const bus = new SpoolFeedBus()
  const farms = new Map<string, string>()
  const storage = {
    async withScope(authority, work) {
      const parsed =
        authority.kind === 'legacy-credential'
          ? parseLegacyToken(authority.token)
          : undefined
      const farmId = parsed && farms.get(parsed.credentialId)
      if (!farmId) return { ok: false, reason: 'unauthorized' }
      return work({ farmId } as Parameters<typeof work>[0])
    },
  } as SpoolLibraryStorage
  const hooks = createSpoolFeedHooks({ storage: async () => storage, bus })
  const token = (farmId: string) => {
    const issued = issueLegacyToken()
    farms.set(issued.credentialId, farmId)
    return issued.token
  }

  /**
   * A peer that, like a real socket, only records `close`: the `close` hook
   * arrives later, so a test decides when (and whether) it fires.
   */
  const connect = async (
    credential: string,
    path = '/api/v1/',
    headers: Record<string, string> = { host: 'localhost' },
  ) => {
    const context: Record<string, unknown> = {}
    await hooks.upgrade({
      url: `http://localhost/spoolman/${credential}${path}`,
      headers: new Headers(headers),
      context,
    })
    const heard: string[] = []
    const closed: [number | undefined, string | undefined][] = []
    const peer: FeedPeer = {
      context,
      send: (data) => heard.push(data),
      close: (code, reason) => closed.push([code, reason]),
    }
    hooks.open(peer)
    return { peer, heard, closed }
  }

  return { bus, hooks, token, connect }
}

test('a feed hears only its own farm and its own pool', async () => {
  const { bus, token, connect } = fixture()
  const a = token(FARM_A)
  const b = token(FARM_B)
  const rootA = await connect(a)
  const spoolA = await connect(a, '/api/v1/spool/7')
  const scanA = await connect(a, '/api/v1/tag/scan')
  const rootB = await connect(b)
  const spoolB = await connect(b, '/api/v1/spool/7')

  const own = event('spool', '7')
  const sibling = event('spool', '8')
  const otherResource = event('vendor', '7')
  bus.publish(FARM_A, [own, sibling, otherResource])

  expect(rootA.heard).toEqual([own.text, sibling.text, otherResource.text])
  expect(spoolA.heard).toEqual([own.text])
  expect(scanA.heard).toEqual([])
  expect(rootB.heard).toEqual([])
  expect(spoolB.heard).toEqual([])
})

test.each(['close', 'error'] as const)(
  'the %s hook ends delivery and releases only that peer',
  async (hook) => {
    const { bus, hooks, token, connect } = fixture()
    const credential = token(FARM_A)
    const leaving = await connect(credential, '/api/v1/spool')
    const staying = await connect(credential, '/api/v1/spool')

    // crossws may report `error` and then `close` for the same socket.
    hooks[hook](leaving.peer)
    hooks.error(leaving.peer)
    hooks.close(leaving.peer)

    const change = event('spool', '1')
    bus.publish(FARM_A, [change])
    expect(leaving.heard).toEqual([])
    expect(staying.heard).toEqual([change.text])
    expect(bus.hasSubscribers(FARM_A)).toBe(true)

    hooks[hook](staying.peer)
    expect(bus.hasSubscribers(FARM_A)).toBe(false)
  },
)

test.each([
  ['an untrusted origin', 4403, 'Untrusted origin', 'https://other.invalid'],
  ['a missing host', 4400, 'Untrusted host', undefined],
])(
  'a handshake with %s never subscribes, even before its close arrives',
  async (_case, code, reason, origin) => {
    const { bus, token, connect } = fixture()
    const refused = await connect(
      token(FARM_A),
      '/api/v1/',
      origin ? { host: 'localhost', origin } : {},
    )

    bus.publish(FARM_A, [event('spool', '1')])
    expect(refused.closed).toEqual([[code, reason]])
    expect(refused.heard).toEqual([])
    expect(bus.hasSubscribers(FARM_A)).toBe(false)
  },
)

test('the per-farm limit refuses without taking or freeing another slot', async () => {
  const { bus, hooks, token, connect } = fixture()
  const a = token(FARM_A)
  const admitted = []
  for (let i = 0; i < MAX_FEEDS_PER_FARM; i++) admitted.push(await connect(a))
  expect(admitted.flatMap((feed) => feed.closed)).toEqual([])

  const refused = await connect(a)
  expect(refused.closed).toEqual([[1013, 'Too many feeds']])
  const otherFarm = await connect(token(FARM_B))
  expect(otherFarm.closed).toEqual([])

  // The refused socket's own close must not make room.
  hooks.close(refused.peer)
  const stillRefused = await connect(a)
  expect(stillRefused.closed).toEqual([[1013, 'Too many feeds']])

  // One admitted feed leaving, reported twice, makes room for exactly one.
  hooks.error(admitted[0]!.peer)
  hooks.close(admitted[0]!.peer)
  const replacement = await connect(a)
  expect(replacement.closed).toEqual([])
  const overflow = await connect(a)
  expect(overflow.closed).toEqual([[1013, 'Too many feeds']])

  const change = event('spool', '1')
  bus.publish(FARM_A, [change])
  expect(replacement.heard).toEqual([change.text])
  for (const feed of [refused, stillRefused, overflow, admitted[0]!, otherFarm])
    expect(feed.heard).toEqual([])
})

test('a failed upgrade leaves no session that could be opened', async () => {
  const known = issueLegacyToken().token
  const failing = (error: unknown) =>
    createSpoolFeedHooks({
      storage: async () => {
        throw error
      },
      bus: new SpoolFeedBus(),
    })
  const { bus, hooks } = fixture()

  for (const [subject, status] of [
    [hooks, 401], // a well-formed credential the storage does not know
    [failing({ statusCode: 404 }), 404],
    [failing(new Error('connection lost: internal detail')), 503],
  ] as const) {
    const context: Record<string, unknown> = {}
    const rejection: unknown = await subject
      .upgrade({
        url: `http://localhost/spoolman/${known}/api/v1/`,
        headers: new Headers({ host: 'localhost' }),
        context,
      })
      .catch((thrown: unknown) => thrown)
    expect(rejection).toBeInstanceOf(Response)
    const response = rejection as Response
    expect(response.status).toBe(status)
    expect(await response.text()).not.toContain('internal detail')
    expect(context).toEqual({})
  }

  const closed: [number | undefined, string | undefined][] = []
  hooks.open({
    context: {},
    send() {},
    close: (code, reason) => closed.push([code, reason]),
  })
  expect(closed).toEqual([[1011, 'Internal error']])
  expect(bus.hasSubscribers(FARM_A)).toBe(false)
})
