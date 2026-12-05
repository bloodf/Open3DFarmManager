import { EventEmitter } from 'node:events'
import { afterEach, expect, test, vi } from 'vitest'
vi.mock('ws', () => ({
  default: class extends EventEmitter {
    terminate() {}
    ping() {}
  },
}))
import {
  createSpoolmanProvider,
  type SpoolmanProviderSnapshot,
} from '../../packages/connector/src/runtime/spoolman-provider.ts'
type SocketFactory = NonNullable<
  NonNullable<
    Parameters<typeof createSpoolmanProvider>[0]['transport']
  >['socket']
>
const { default: WebSocket } = await import('ws')
const config = {
  origin: 'http://spoolman.local:8000',
  farmId: '00000000-0000-4000-8000-000000000001',
  serviceId: '00000000-0000-4000-8000-000000000002',
  limit: 2,
}
const event = Buffer.from(
  JSON.stringify({
    type: 'updated',
    resource: 'spool',
    date: '2026-11-07T00:00:00Z',
    payload: {},
  }),
)
const row = (id: number, archived = false) => ({
  id,
  filament: { id: 1 },
  archived,
  extra: { rfid: 'tag' },
})
function response(rows: ReturnType<typeof row>[], status = 200) {
  return new Response(JSON.stringify(rows), {
    status,
    headers: { 'content-type': 'application/json', 'x-total-count': '2' },
  })
}
const owned: ReturnType<typeof createSpoolmanProvider>[] = []
afterEach(async () => {
  for (const provider of owned.splice(0)) {
    provider.close()
    await provider.done
  }
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
})
function setup(request: typeof fetch, override = config) {
  vi.useFakeTimers()
  vi.setSystemTime(1000)
  let time = 0
  const abort = new AbortController()
  const sockets: InstanceType<typeof WebSocket>[] = []
  const snapshots: SpoolmanProviderSnapshot[] = []
  const provider = createSpoolmanProvider({
    config: override,
    signal: abort.signal,
    transport: {
      fetch: request,
      now: () => time,
      socket: () => {
        const socket = new WebSocket('ws://unused')
        sockets.push(socket)
        return socket
      },
    },
    onSnapshot: (snapshot) => snapshots.push(snapshot),
  })
  owned.push(provider)
  return {
    provider,
    abort,
    sockets,
    snapshots,
    clock: (value: number) => {
      time = value
    },
  }
}
async function open(state: ReturnType<typeof setup>) {
  state.sockets[0]!.emit('open')
  await vi.advanceTimersByTimeAsync(0)
}
test('qualifies only a terminal raw traversal, preserving archived rows and the actual interval', async () => {
  let finish!: (value: Response) => void
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response([row(1), row(2, true)]))
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        finish = resolve
      }),
    )
  const state = setup(request)
  expect(state.provider.snapshot().qualification.kind).toBe('unavailable')
  await open(state)
  expect(state.provider.snapshot().inventory).toBeNull()
  state.clock(100)
  vi.setSystemTime(1100)
  finish(response([]))
  await vi.advanceTimersByTimeAsync(0)
  const saved = state.snapshots.at(-1)!
  expect(
    saved.inventory?.items.map((item) => [item.id, item.archived, item.extra]),
  ).toEqual([
    [1, false, { rfid: 'tag' }],
    [2, true, { rfid: 'tag' }],
  ])
  expect(structuredClone(saved)).not.toHaveProperty('qualification')
  expect(JSON.parse(JSON.stringify(saved))).not.toHaveProperty('qualification')
  const qualification = saved.qualification
  expect(qualification).toMatchObject({
    kind: 'observed-exhaustive',
    farmId: config.farmId,
    serviceId: config.serviceId,
    generation: 0,
    startedAt: 1000,
    finishedAt: 1100,
    startedMonotonicMs: 0,
    finishedMonotonicMs: 100,
    pagingAssumption: 'upstream-honors-requested-slices',
  })
  expect(Object.isFrozen(qualification)).toBe(true)
  expect(qualification).not.toHaveProperty('revision')
  expect(qualification).not.toHaveProperty('atomic')
  state.clock(29_999)
  expect(saved.qualification.kind).toBe('observed-exhaustive')
  state.clock(30_000)
  expect(state.provider.snapshot().kind).toBe('observed')
  expect(saved.qualification.kind).toBe('unavailable')
  if (qualification.kind !== 'observed-exhaustive')
    throw Error('missing qualification')
  expect(qualification.isCurrent()).toBe(false)
  expect(request).toHaveBeenCalledTimes(2)
})
test.each([-1, NaN, Infinity])(
  'rejects invalid monotonic age %s on a saved callback',
  async (time) => {
    const state = setup(
      vi.fn<typeof fetch>().mockImplementation(async () => response([row(1)])),
    )
    await open(state)
    const saved = state.snapshots.at(-1)!
    state.clock(time)
    expect(saved.qualification.kind).toBe('unavailable')
  },
)
test('invalidation during pagination discards the read and preserves the previous full inventory', async () => {
  let finish!: (value: Response) => void
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response([row(1, true)]))
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        finish = resolve
      }),
    )
    .mockResolvedValue(response([], 500))
  const state = setup(request)
  await open(state)
  const saved = state.snapshots.at(-1)!
  state.sockets[0]!.emit('message', event, false)
  expect(saved.qualification.kind).toBe('unavailable')
  await vi.advanceTimersByTimeAsync(15_000)
  state.sockets[0]!.emit('message', event, false)
  finish(response([row(2)]))
  await vi.advanceTimersByTimeAsync(0)
  expect(state.provider.snapshot().qualification.kind).toBe('unavailable')
  expect(
    state.provider.snapshot().inventory?.items.map((item) => item.id),
  ).toEqual([1])
  expect(state.provider.snapshot().inventory?.items[0]?.archived).toBe(true)
  expect(request).toHaveBeenCalledTimes(2)
})
test('failed later pagination cannot promote partial inventory or retain qualification', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response([row(1, true)]))
    .mockResolvedValueOnce(response([row(2), row(3)]))
    .mockResolvedValueOnce(response([], 500))
  const state = setup(request)
  await open(state)
  const saved = state.snapshots.at(-1)!
  state.sockets[0]!.emit('message', event, false)
  await vi.advanceTimersByTimeAsync(15_000)
  expect(request).toHaveBeenCalledTimes(3)
  expect(state.provider.snapshot().kind).toBe('stale')
  expect(saved.qualification.kind).toBe('unavailable')
  expect(
    state.provider.snapshot().inventory?.items.map((item) => item.id),
  ).toEqual([1])
})
test('replacement under another service has a distinct lifecycle and closes saved evidence', async () => {
  const first = setup(
    vi.fn<typeof fetch>().mockImplementation(async () => response([row(1)])),
  )
  await open(first)
  const saved = first.snapshots.at(-1)!
  const evidence = saved.qualification
  first.provider.close()
  expect(saved.qualification.kind).toBe('unavailable')
  const next = setup(
    vi.fn<typeof fetch>().mockImplementation(async () => response([row(1)])),
    {
      ...config,
      serviceId: '00000000-0000-4000-8000-000000000003',
    },
  )
  expect(next.provider.snapshot().qualification.kind).toBe('unavailable')
  await open(next)
  const replacement = next.provider.snapshot().qualification
  if (
    evidence.kind !== 'observed-exhaustive' ||
    replacement.kind !== 'observed-exhaustive'
  )
    throw Error('missing qualification')
  expect(evidence.isCurrent()).toBe(false)
  expect(replacement.lifecycle).not.toBe(evidence.lifecycle)
  expect(replacement.serviceId).toBe('00000000-0000-4000-8000-000000000003')
})
test('detached socket callbacks cannot open, invalidate or disconnect a replacement connection', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => response([row(1)]))
  const state = setup(request)
  await open(state)
  const old = state.sockets[0]!
  const callbacks = ['open', 'close', 'error', 'pong', 'message'].map(
    (name) => old.listeners(name)[0]!,
  )
  const saved = state.snapshots.at(-1)!
  old.emit('close')
  expect(saved.qualification.kind).toBe('unavailable')
  await vi.advanceTimersByTimeAsync(2000)
  state.sockets[1]!.emit('open')
  await vi.advanceTimersByTimeAsync(13_000)
  expect(state.provider.snapshot().qualification).toMatchObject({
    kind: 'observed-exhaustive',
    generation: 1,
  })
  for (const callback of callbacks) callback(event, false)
  expect(state.provider.snapshot().qualification).toMatchObject({
    kind: 'observed-exhaustive',
    generation: 1,
  })
  expect(request).toHaveBeenCalledTimes(2)
  expect(old.listenerCount('message')).toBe(0)
})
test('offset deletion can exhaust without proving atomic membership despite equal counts and pong', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response([row(1), row(2)]))
    .mockResolvedValueOnce(response([]))
  const state = setup(request)
  await open(state)
  state.sockets[0]!.emit('pong')
  expect(
    state.provider.snapshot().inventory?.items.map((item) => item.id),
  ).toEqual([1, 2])
  expect(state.provider.snapshot().qualification.kind).toBe(
    'observed-exhaustive',
  )
  expect(
    request.mock.calls.map(([url]) =>
      new URL(String(url)).searchParams.get('offset'),
    ),
  ).toEqual(['0', '2'])
  expect(request).toHaveBeenCalledTimes(2)
})

test.each(['close', 'abort'])(
  '%s revokes saved callbacks and retained descriptors',
  async (method) => {
    const state = setup(
      vi.fn<typeof fetch>().mockImplementation(async () => response([row(1)])),
    )
    await open(state)
    const saved = state.snapshots.at(-1)!
    const evidence = saved.qualification
    if (evidence.kind !== 'observed-exhaustive')
      throw Error('missing qualification')
    expect(evidence.isCurrent()).toBe(true)
    if (method === 'abort') state.abort.abort()
    else state.provider.close()
    await state.provider.done
    expect(saved.qualification.kind).toBe('unavailable')
    expect(evidence.isCurrent()).toBe(false)
    expect(
      state.provider.snapshot().inventory?.items.map((item) => item.id),
    ).toEqual([1])
    expect(state.sockets[0]!.listenerCount('message')).toBe(0)
  },
)
test.each([-1, NaN, Infinity])(
  'invalid traversal finish %s cannot qualify a successful body',
  async (time) => {
    let finish!: (value: Response) => void
    const state = setup(
      vi.fn<typeof fetch>().mockReturnValue(
        new Promise<Response>((resolve) => {
          finish = resolve
        }),
      ),
    )
    await open(state)
    state.clock(time)
    finish(response([row(1)]))
    await vi.advanceTimersByTimeAsync(0)
    expect(state.provider.snapshot().qualification.kind).toBe('unavailable')
  },
)
test('failed first traversal never exposes its partial rows', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response([row(1), row(2, true)]))
    .mockResolvedValueOnce(response([], 500))
  const state = setup(request)
  await open(state)
  expect(state.provider.snapshot()).toMatchObject({
    kind: 'unavailable',
    inventory: null,
    qualification: { kind: 'unavailable' },
  })
  expect(request).toHaveBeenCalledTimes(2)
})
