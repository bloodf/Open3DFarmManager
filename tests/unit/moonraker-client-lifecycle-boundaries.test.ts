// Client boundaries only, with a fake fetch and an in-process socket stub.
// Nothing here opens a socket or reaches a printer.
import { EventEmitter, getEventListeners } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  openMoonrakerClient,
  readMoonrakerReady,
  validateMoonrakerInput,
  type MoonrakerLimits,
} from '../../packages/connector/src/moonraker/client.ts'

const createSocket = vi.hoisted(() => vi.fn())
vi.mock('../../packages/connector/src/moonraker/socket.ts', () => ({
  createMoonrakerSocket: createSocket,
}))

const origin = 'http://127.0.0.1:7125'
const baseLimits: MoonrakerLimits = {
  maxMessageBytes: 256,
  connectTimeoutMs: 1000,
  requestTimeoutMs: 1000,
  staleAfterMs: 1000,
  reconnectMinMs: 10,
  reconnectMaxMs: 20,
}
const readyWire = JSON.stringify({
  result: { klippy_connected: true, klippy_state: 'ready' },
})

const fetchStub = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>()
const directories: string[] = []

/** A socket whose `close` event the test delivers itself. */
function fakeSocket() {
  return Object.assign(new EventEmitter(), {
    send: vi.fn(),
    terminate: vi.fn(),
    bufferedAmount: 0,
  })
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  fetchStub.mockReset()
  createSocket.mockReset()
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true })
})

/** Limits bound to a synthetic username/password credential. */
function sessionLimits(): MoonrakerLimits {
  const directory = mkdtempSync(join(tmpdir(), 'moonraker-boundaries-'))
  directories.push(directory)
  const file = join(directory, 'credential.json')
  writeFileSync(
    file,
    JSON.stringify({ origin, username: 'user', password: 'synthetic' }),
    { mode: 0o600 },
  )
  return validateMoonrakerInput({
    assignment: { printerKey: 'p', origin, apiKeyFile: file },
    allowedOrigins: [origin],
    limits: baseLimits,
  }).limits
}

/** Holds the login until `release`; every other request succeeds at once. */
function heldLogin() {
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const exp = Math.floor(Date.now() / 1000) + 3600
  const token = `e30.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`
  fetchStub.mockImplementation(async (url) => {
    if (url.pathname === '/access/login') {
      await held
      return Response.json({ result: { token, refresh_token: 'refresh' } })
    }
    if (url.pathname === '/access/oneshot_token')
      return Response.json({ result: 'oneshot' })
    return new Response(readyWire)
  })
  return { release }
}

const requestedPaths = () => fetchStub.mock.calls.map(([url]) => url.pathname)

test.each(['caller abort', 'request timeout'])(
  'a credential wait ends on %s without cancelling the shared login',
  async (end) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const limits = sessionLimits()
    const login = heldLogin()
    const caller = new AbortController()
    const abandoned = expect(
      readMoonrakerReady({ origin, limits, signal: caller.signal }),
    ).rejects.toMatchObject({ reason: 'offline' })
    if (end === 'caller abort') caller.abort()
    else await vi.advanceTimersByTimeAsync(limits.requestTimeoutMs)
    await abandoned
    expect(requestedPaths()).toEqual(['/access/login'])

    const next = readMoonrakerReady({
      origin,
      limits,
      signal: new AbortController().signal,
    })
    login.release()
    await next
    expect(requestedPaths()).toEqual(['/access/login', '/server/info'])
    expect(vi.getTimerCount()).toBe(0)
  },
)

/** A body delivered in chunks and left open, so only the reader can end it. */
function openBody(chunks: string[]) {
  const cancel = vi.fn()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks)
        controller.enqueue(new TextEncoder().encode(chunk))
    },
    cancel,
  })
  return { body, cancel }
}

const readInput = () => ({
  origin,
  limits: baseLimits,
  signal: new AbortController().signal,
})

test('the body limit is inclusive and counts every chunk', async () => {
  const exact = readyWire.padEnd(baseLimits.maxMessageBytes, ' ')
  fetchStub.mockResolvedValueOnce(new Response(exact))
  await readMoonrakerReady(readInput())

  // Each chunk fits alone; together they exceed the limit by one byte.
  const over = openBody([exact.slice(0, 200), `${exact.slice(200)} `])
  fetchStub.mockResolvedValueOnce(new Response(over.body))
  await expect(readMoonrakerReady(readInput())).rejects.toMatchObject({
    reason: 'invalid-response',
  })
  expect(over.cancel).toHaveBeenCalledOnce()
  expect(over.body.locked).toBe(false)
  expect(fetchStub.mock.calls[1]![1].signal!.aborted).toBe(true)
})

test('a refused response releases its unread body', async () => {
  const refused = openBody(['denied'])
  fetchStub.mockResolvedValueOnce(new Response(refused.body, { status: 401 }))
  await expect(readMoonrakerReady(readInput())).rejects.toMatchObject({
    reason: 'offline',
  })
  expect(refused.cancel).toHaveBeenCalledOnce()
  expect(fetchStub.mock.calls[0]![1].signal!.aborted).toBe(true)
})

function openClient(signal: AbortSignal, limits: MoonrakerLimits = baseLimits) {
  const client = openMoonrakerClient({
    origin,
    limits,
    signal,
    onStatus: () => {},
  })
  const rejected = client.snapshot.catch((error: unknown) => error)
  return { client, rejected }
}

test.each(['anonymous', 'password'])(
  'an already aborted %s client starts no login and no socket',
  async (credential) => {
    createSocket.mockImplementation(fakeSocket)
    const limits = credential === 'password' ? sessionLimits() : baseLimits
    heldLogin()
    const signal = AbortSignal.abort()
    const { client, rejected } = openClient(signal, limits)
    // Both would start synchronously, before the client could be closed.
    expect(createSocket).not.toHaveBeenCalled()
    expect(fetchStub).not.toHaveBeenCalled()
    await expect(client.closed).resolves.toBe('offline')
    await expect(rejected).resolves.toMatchObject({ reason: 'offline' })
    expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  },
)

test('a socket that cannot be created leaves no listener on the caller', async () => {
  createSocket.mockImplementation(() => {
    throw new Error('synthetic')
  })
  const { signal } = new AbortController()
  const { client, rejected } = openClient(signal)
  await expect(client.closed).resolves.toBe('offline')
  await expect(rejected).resolves.toMatchObject({ reason: 'offline' })
  expect(getEventListeners(signal, 'abort')).toHaveLength(0)
})

test.each(['caller abort', 'connect timeout'])(
  'a late credential opens no socket after %s',
  async (end) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    createSocket.mockImplementation(fakeSocket)
    const limits = sessionLimits()
    const login = heldLogin()
    const caller = new AbortController()
    const { client, rejected } = openClient(caller.signal, limits)
    if (end === 'caller abort') caller.abort()
    else await vi.advanceTimersByTimeAsync(limits.connectTimeoutMs)
    await expect(client.closed).resolves.toBe('offline')
    await expect(rejected).resolves.toMatchObject({ reason: 'offline' })

    login.release()
    await vi.waitFor(() =>
      expect(requestedPaths()).toContain('/access/oneshot_token'),
    )
    // Let the credential continuation run to its end.
    await new Promise((resolve) => setImmediate(resolve))
    expect(createSocket).not.toHaveBeenCalled()
    expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0)
  },
)

test('closed waits for the socket to be destroyed and absorbs its late error', async () => {
  const socket = fakeSocket()
  createSocket.mockReturnValue(socket)
  const caller = new AbortController()
  const { client, rejected } = openClient(caller.signal)
  const settled = vi.fn()
  void client.closed.then(settled)

  caller.abort()
  client.close()
  await expect(rejected).resolves.toMatchObject({ reason: 'offline' })
  await new Promise((resolve) => setImmediate(resolve))
  expect(socket.terminate).toHaveBeenCalledOnce()
  expect(settled).not.toHaveBeenCalled()

  // Terminating during a handshake reports an error before the close.
  socket.emit('error', new Error('synthetic'))
  socket.emit('close')
  await expect(client.closed).resolves.toBe('offline')
  expect(socket.eventNames()).toEqual([])
  expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0)
})
