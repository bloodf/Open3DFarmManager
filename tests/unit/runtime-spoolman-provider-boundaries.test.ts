import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
vi.mock('ws', () => ({
  default: class extends EventEmitter {
    static CLOSED = 3
    readyState = 1
    terminate() {}
    ping() {}
  },
}))
import {
  createSpoolmanProvider,
  type SpoolmanSnapshot,
} from '../../packages/connector/src/runtime/spoolman-provider.ts'
type SocketFactory = NonNullable<
  NonNullable<
    Parameters<typeof createSpoolmanProvider>[0]['transport']
  >['socket']
>
const { default: WebSocket } = await vi.importMock<{
  default: new (url: string) => ReturnType<SocketFactory>
}>('ws')

// In-process only: fetch and socket are fakes, nothing leaves the test.
const config = {
  origin: 'http://spoolman.invalid:7912',
  farmId: '00000000-0000-4000-8000-000000000001',
  serviceId: '00000000-0000-4000-8000-000000000002',
  limit: 200,
}
const abort = new Set<AbortController>()
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  for (const controller of abort) controller.abort()
  abort.clear()
  vi.useRealTimers()
})

function response(id: number) {
  return new Response(
    JSON.stringify([{ id, filament: { id: 1 }, archived: false }]),
    { headers: { 'content-type': 'application/json' } },
  )
}
function deferred() {
  let resolve!: (value: Response) => void
  const promise = new Promise<Response>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function start(request: typeof fetch, now: () => number = () => Date.now()) {
  const controller = new AbortController()
  abort.add(controller)
  const sockets: ReturnType<SocketFactory>[] = []
  const published: SpoolmanSnapshot[] = []
  const provider = createSpoolmanProvider({
    config,
    signal: controller.signal,
    onSnapshot: (value) => published.push(value),
    transport: {
      fetch: request,
      socket: () => {
        const socket = new WebSocket('ws://unused')
        sockets.push(socket)
        return socket
      },
      now,
    },
  })
  return { provider, sockets, published }
}
const ids = (value: SpoolmanSnapshot) =>
  value.inventory?.items.map((item) => item.id)

test('a failed refresh keeps the last inventory visible as stale until a retry succeeds', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response(1))
    .mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockResolvedValueOnce(response(2))
  const { provider, sockets, published } = start(request)
  sockets[0]!.emit('open')
  await vi.advanceTimersByTimeAsync(0)
  expect(published.map((value) => value.kind)).toEqual(['observed'])

  // The periodic refresh fails while the socket stays healthy.
  sockets[0]!.emit('pong')
  await vi.advanceTimersByTimeAsync(10_000)
  sockets[0]!.emit('pong')
  await vi.advanceTimersByTimeAsync(5000)
  expect(request).toHaveBeenCalledTimes(2)
  expect(published.map((value) => value.kind)).toEqual(['observed', 'stale'])
  expect(ids(published[1]!)).toEqual([1])
  expect(provider.snapshot().kind).toBe('stale')
  expect(ids(provider.snapshot())).toEqual([1])

  // First backoff step, not an immediate retry.
  await vi.advanceTimersByTimeAsync(1999)
  expect(request).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(request).toHaveBeenCalledTimes(3)
  expect(provider.snapshot().kind).toBe('observed')
  expect(ids(provider.snapshot())).toEqual([2])
})

test('an observation expires at 30 seconds and consumers cannot rewrite it', async () => {
  let clock = 1000
  const request = vi.fn<typeof fetch>().mockResolvedValue(response(1))
  const { provider, sockets, published } = start(request, () => clock)
  sockets[0]!.emit('open')
  await vi.advanceTimersByTimeAsync(0)

  published[0]!.inventory!.items.length = 0
  provider.snapshot().inventory!.items.length = 0

  clock += 29_999
  expect(provider.snapshot()).toMatchObject({
    kind: 'observed',
    ageMs: 29_999,
  })
  clock += 1
  expect(provider.snapshot()).toMatchObject({ kind: 'stale', ageMs: 30_000 })
  expect(ids(provider.snapshot())).toEqual([1])
})

test('a socket without pongs turns the observation stale after 15 seconds', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(response(1))
  const { provider, sockets } = start(request)
  const terminate = vi.spyOn(sockets[0]!, 'terminate')
  sockets[0]!.emit('open')
  await vi.advanceTimersByTimeAsync(14_999)
  expect(provider.snapshot().kind).toBe('observed')
  expect(terminate).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(terminate).toHaveBeenCalledTimes(1)
  expect(provider.snapshot().kind).toBe('stale')
  expect(ids(provider.snapshot())).toEqual([1])
})

test('reconnecting during a read starts no second traversal and discards the old one', async () => {
  const first = deferred()
  const request = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue(response(2))
  const { provider, sockets, published } = start(request)
  sockets[0]!.emit('open')
  await vi.advanceTimersByTimeAsync(0)

  sockets[0]!.emit('close')
  await vi.advanceTimersByTimeAsync(2000)
  expect(sockets).toHaveLength(2)
  sockets[1]!.emit('open')
  await vi.advanceTimersByTimeAsync(2000)
  expect(request).toHaveBeenCalledTimes(1)

  first.resolve(response(1))
  await vi.advanceTimersByTimeAsync(0)
  expect(published).toEqual([])
  expect(provider.snapshot().kind).toBe('unavailable')

  await vi.advanceTimersByTimeAsync(2000)
  expect(request).toHaveBeenCalledTimes(2)
  expect(published.map((value) => value.kind)).toEqual(['observed'])
  expect(ids(published[0]!)).toEqual([2])
})

test('closing cancels the in-flight read and settles done only after it ends', async () => {
  const first = deferred()
  const request = vi.fn<typeof fetch>().mockReturnValue(first.promise)
  const { provider, sockets, published } = start(request)
  sockets[0]!.emit('open')
  await vi.advanceTimersByTimeAsync(0)
  const signal = request.mock.calls[0]![1]!.signal!
  expect(signal.aborted).toBe(false)
  let settled = false
  void provider.done.then(() => {
    settled = true
  })

  provider.close()
  expect(signal.aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(false)

  // A transport that ignores the abort still cannot deliver an observation.
  first.resolve(response(1))
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(true)
  expect(published).toEqual([])
  expect(provider.snapshot()).toEqual({
    kind: 'unavailable',
    inventory: null,
    ageMs: null,
  })
  expect(request).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})
