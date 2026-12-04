/**
 * Connector side of the library relay (#576, #668): malformed operations,
 * per-operation limits, response correlation and the stop lifecycle. The HTTPS
 * transport and the store are in-process doubles; nothing is bound or dialled.
 */
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createLibraryRelay,
  type LibraryRelayConfig,
} from '../../packages/connector/src/runtime/library-relay.ts'
import {
  LibraryStoreError,
  type LibraryStoreErrorCode,
} from '../../packages/connector/src/runtime/library-store.ts'
import {
  LIBRARY_RELAY_MAX_PURGE,
  LIBRARY_RELAY_MAX_READ,
  LIBRARY_RELAY_MAX_SWEEP,
  LIBRARY_RELAY_POLL_PATH,
  LIBRARY_RELAY_STORAGE_PATH,
  libraryRelayBodyPath,
  libraryRelayResultPath,
} from '../../packages/farm-protocol/src/library-relay.ts'

const transport = vi.hoisted(() => ({
  request: undefined as unknown as (...args: any[]) => unknown,
}))
vi.mock('node:https', () => ({
  request: (...args: unknown[]) => transport.request(...args),
}))

const ORIGIN = 'https://farm.invalid'
const opId = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const hash = (n: number) => n.toString(16).padStart(64, '0')

interface Sent {
  method: string
  path: string
  headers: Record<string, string>
  body: Buffer | undefined
}
type Reply = Readable & { statusCode: number }

function reply(status: number, body: string | Buffer[] = ''): Reply {
  const chunks = typeof body === 'string' ? [Buffer.from(body)] : body
  return Object.assign(Readable.from(chunks.filter((c) => c.length > 0)), {
    statusCode: status,
  })
}
const operation = (op: object) => reply(200, JSON.stringify({ op }))

/**
 * The farm double: polls are answered from `polls` and then held open, as an
 * idle server holds them, until the request signal aborts.
 */
function farm() {
  const sent: Sent[] = []
  const polls: (() => Reply)[] = []
  const bodies = new Map<string, () => Reply>()
  transport.request = (
    url: URL,
    init: {
      method: string
      headers: Record<string, string>
      signal: AbortSignal
    },
    respond: (response: Reply) => void,
  ) => {
    expect(url.origin).toBe(ORIGIN)
    let onError: (error: unknown) => void = () => {}
    return {
      on(_event: 'error', listener: (error: unknown) => void) {
        onError = listener
      },
      end(body?: Buffer) {
        const fail = () => onError(init.signal.reason)
        if (init.signal.aborted) return queueMicrotask(fail)
        const entry = {
          method: init.method,
          path: url.pathname,
          headers: init.headers,
          body,
        }
        sent.push(entry)
        let answer: (() => Reply) | undefined
        if (url.pathname === LIBRARY_RELAY_POLL_PATH) answer = polls.shift()
        else if (init.method === 'GET') answer = bodies.get(url.pathname)
        else answer = () => reply(204)
        if (!answer)
          return init.signal.addEventListener('abort', fail, { once: true })
        queueMicrotask(() => respond(answer()))
      },
    }
  }
  return {
    sent,
    polls,
    bodies,
    of: (path: string) => sent.filter((entry) => entry.path === path),
    result: (n: number) =>
      sent.filter((entry) => entry.path === libraryRelayResultPath(opId(n))),
    json: (n: number) =>
      JSON.parse(
        sent
          .find((entry) => entry.path === libraryRelayResultPath(opId(n)))!
          .body!.toString('utf8'),
      ) as unknown,
  }
}

function fakeStore() {
  return {
    put: vi.fn<LibraryRelayConfig['store']['put']>(async (source) => {
      let size = 0
      for await (const chunk of source) size += chunk.byteLength
      return {
        sha256: hash(1),
        size,
        created: true,
        deduplicated: false,
        repaired: false,
        evicted: [],
      }
    }),
    readRange: vi.fn<LibraryRelayConfig['store']['readRange']>(async () =>
      Buffer.from('range'),
    ),
    purge: vi.fn<LibraryRelayConfig['store']['purge']>(async (shas) => [
      ...shas,
    ]),
    sweep: vi.fn<LibraryRelayConfig['store']['sweep']>(async () => [hash(9)]),
    report: vi.fn<LibraryRelayConfig['store']['report']>(async () => ({
      type: 'library.storage.report',
      quota_bytes: 10,
      used_bytes: 1,
      retention_days: 30,
      keep_versions: null,
      reported_at: 0,
    })),
  }
}

const controllers: AbortController[] = []
function relay(overrides: Partial<LibraryRelayConfig> = {}) {
  const abort = new AbortController()
  controllers.push(abort)
  const store = fakeStore()
  const diagnostics: string[] = []
  let signed = 0
  const headers = vi.fn(() => ({ 'x-proof': String(++signed) }))
  const instance = createLibraryRelay({
    baseUrl: ORIGIN,
    headers,
    store,
    signal: abort.signal,
    onDiagnostic: (event) => diagnostics.push(event.reason),
    ...overrides,
  })
  return { abort, store, diagnostics, headers, run: () => instance.run() }
}

/** Lets queued microtasks and stream events run without moving timers. */
async function settle() {
  for (let i = 0; i < 20; i++)
    await new Promise<void>((resolve) => setImmediate(resolve))
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  })
})
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort()
  await settle()
  vi.useRealTimers()
})

describe('server URL', () => {
  it.each([
    'http://farm.invalid',
    'https://user@farm.invalid',
    'https://:secret@farm.invalid',
  ])('refuses %s', (baseUrl) => {
    expect(() => relay({ baseUrl })).toThrow('Invalid library server URL')
  })
})

describe('malformed operations', () => {
  const read = {
    type: 'read',
    op_id: opId(1),
    sha256: hash(1),
    offset: 0,
    length: 1,
  }
  const put = { type: 'put', op_id: opId(1), max_bytes: 1 }
  const bad: [string, () => Reply][] = [
    ['unknown type', () => operation({ type: 'format', op_id: opId(1) })],
    ['extra key', () => operation({ ...read, path: '/etc/passwd' })],
    ['op id with a path', () => operation({ ...read, op_id: '../../storage' })],
    ['negative max_bytes', () => operation({ ...put, max_bytes: -1 })],
    ['hash with a path', () => operation({ ...read, sha256: '../index' })],
    ['negative offset', () => operation({ ...read, offset: -1 })],
    ['empty read', () => operation({ ...read, length: 0 })],
    [
      'read over the limit',
      () => operation({ ...read, length: LIBRARY_RELAY_MAX_READ + 1 }),
    ],
    [
      'empty purge',
      () => operation({ type: 'purge', op_id: opId(1), sha256s: [] }),
    ],
    [
      'purge over the limit',
      () =>
        operation({
          type: 'purge',
          op_id: opId(1),
          sha256s: Array(LIBRARY_RELAY_MAX_PURGE + 1).fill(hash(1)),
        }),
    ],
    [
      'sweep over the limit',
      () =>
        operation({
          type: 'sweep',
          op_id: opId(1),
          referenced: Array(LIBRARY_RELAY_MAX_SWEEP + 1).fill(hash(1)),
        }),
    ],
    ['invalid JSON', () => reply(200, '{"op":')],
    ['no operation', () => reply(200, '{}')],
    [
      'oversized answer',
      () =>
        reply(200, [Buffer.alloc(1_048_576, 0x20), Buffer.from('{"op":1}')]),
    ],
    ['refused poll', () => reply(403, JSON.stringify({ op: put }))],
  ]

  it.each(bad)(
    '%s runs nothing, reports and polls again',
    async (_, answer) => {
      const server = farm()
      server.polls.push(answer)
      const r = relay({ retryMinMs: 5 })
      const done = r.run()
      await settle()
      expect(r.diagnostics).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(5)
      await settle()
      expect(server.of(LIBRARY_RELAY_POLL_PATH)).toHaveLength(2)
      for (const method of ['put', 'readRange', 'purge', 'sweep'] as const)
        expect(r.store[method]).not.toHaveBeenCalled()
      // Only the poll and the start-up storage report ever left the Connector.
      expect(
        server.sent.filter(
          (entry) =>
            entry.path !== LIBRARY_RELAY_POLL_PATH &&
            entry.path !== LIBRARY_RELAY_STORAGE_PATH,
        ),
      ).toEqual([])
      r.abort.abort()
      await done
    },
  )

  it('backs off to the cap and starts over after a good poll', async () => {
    const server = farm()
    const fail = () => reply(500)
    server.polls.push(fail, fail, fail, () => reply(204), fail)
    const r = relay({ retryMinMs: 10, retryMaxMs: 20 })
    const done = r.run()
    const polled = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms)
      await settle()
      return server.of(LIBRARY_RELAY_POLL_PATH).length
    }
    expect(await polled(0)).toBe(1)
    expect(await polled(9)).toBe(1)
    expect(await polled(1)).toBe(2)
    expect(await polled(19)).toBe(2)
    expect(await polled(1)).toBe(3)
    // Capped at 20, then the 204 and the next failure follow without delay.
    expect(await polled(19)).toBe(3)
    expect(await polled(1)).toBe(5)
    expect(await polled(9)).toBe(5)
    expect(await polled(1)).toBe(6)
    r.abort.abort()
    await done
  })
})

describe('per-operation limits', () => {
  it('runs each operation at its largest accepted size', async () => {
    const server = farm()
    const sha256s = Array.from({ length: LIBRARY_RELAY_MAX_PURGE }, (_, i) =>
      hash(i),
    )
    const referenced = Array.from({ length: LIBRARY_RELAY_MAX_SWEEP }, (_, i) =>
      hash(i),
    )
    server.polls.push(
      () =>
        operation({
          type: 'read',
          op_id: opId(1),
          sha256: hash(1),
          offset: 7,
          length: LIBRARY_RELAY_MAX_READ,
        }),
      () => operation({ type: 'purge', op_id: opId(2), sha256s }),
      () => operation({ type: 'sweep', op_id: opId(3), referenced }),
      () => operation({ type: 'put', op_id: opId(4), max_bytes: 6 }),
    )
    server.bodies.set(libraryRelayBodyPath(opId(4)), () => reply(200, 'upload'))
    const r = relay()
    const done = r.run()
    await settle()
    expect(r.diagnostics).toEqual([])
    expect(r.store.readRange).toHaveBeenCalledWith(
      hash(1),
      7,
      LIBRARY_RELAY_MAX_READ,
    )
    expect(r.store.purge).toHaveBeenCalledWith(sha256s)
    expect(r.store.sweep).toHaveBeenCalledWith(referenced)
    expect(r.store.put).toHaveBeenCalledWith(expect.anything(), {
      maxBytes: 6,
    })
    expect(server.json(4)).toEqual({
      ok: true,
      type: 'put',
      sha256: hash(1),
      size: 6,
      created: true,
    })
    r.abort.abort()
    await done
  })

  it.each<[LibraryStoreErrorCode | 'unexpected', string]>([
    ['too-large', 'too-large'],
    ['quota-exceeded', 'quota-exceeded'],
    ['disk-full', 'disk-full'],
    ['not-found', 'not-found'],
    ['hash-mismatch', 'hash-mismatch'],
    ['invalid-hash', 'failed'],
    ['index-unreadable', 'failed'],
    ['unexpected', 'failed'],
  ])('a %s store error is reported once as %s', async (code, reason) => {
    const server = farm()
    server.polls.push(() =>
      operation({ type: 'discard', op_id: opId(1), sha256: hash(1) }),
    )
    const r = relay()
    r.store.purge.mockRejectedValue(
      code === 'unexpected'
        ? new Error('/private/host/path')
        : new LibraryStoreError(code),
    )
    const done = r.run()
    await settle()
    expect(r.store.purge).toHaveBeenCalledTimes(1)
    expect(server.result(1)).toHaveLength(1)
    expect(server.json(1)).toEqual({ ok: false, reason })
    r.abort.abort()
    await done
  })

  it('a refused upload body stores nothing', async () => {
    const server = farm()
    server.polls.push(() =>
      operation({ type: 'put', op_id: opId(1), max_bytes: 6 }),
    )
    server.bodies.set(libraryRelayBodyPath(opId(1)), () => reply(409, 'no'))
    const r = relay()
    const done = r.run()
    await settle()
    expect(r.store.put).not.toHaveBeenCalled()
    expect(server.json(1)).toEqual({ ok: false, reason: 'failed' })
    r.abort.abort()
    await done
  })

  it('closes the upload body when the store refuses before reading it', async () => {
    const server = farm()
    server.polls.push(() =>
      operation({ type: 'put', op_id: opId(1), max_bytes: 6 }),
    )
    const body = reply(200, 'upload')
    server.bodies.set(libraryRelayBodyPath(opId(1)), () => body)
    const r = relay()
    r.store.put.mockRejectedValue(new LibraryStoreError('disk-full'))
    const done = r.run()
    await settle()
    expect(server.json(1)).toEqual({ ok: false, reason: 'disk-full' })
    expect(body.destroyed).toBe(true)
    r.abort.abort()
    await done
  })
})

describe('response correlation', () => {
  it('posts each result to its own operation, out of order', async () => {
    const server = farm()
    server.polls.push(
      () => operation({ type: 'discard', op_id: opId(1), sha256: hash(1) }),
      () =>
        operation({
          type: 'read',
          op_id: opId(2),
          sha256: hash(2),
          offset: 0,
          length: 5,
        }),
    )
    const r = relay()
    let release = () => {}
    r.store.purge.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve([hash(1)])
        }),
    )
    const done = r.run()
    await settle()
    expect(server.result(1)).toHaveLength(0)
    const [read] = server.result(2)
    expect(read!.body!.toString()).toBe('range')
    expect(read!.headers).toMatchObject({
      'content-type': 'application/octet-stream',
      'content-length': '5',
    })
    release()
    await settle()
    expect(server.json(1)).toEqual({ ok: true, type: 'discard' })
    expect(server.result(1)).toHaveLength(1)
    expect(server.result(2)).toHaveLength(1)
    // Every request is signed on its own; a bodiless POST says so.
    const proofs = server.sent.map((entry) => entry.headers['x-proof'])
    expect(new Set(proofs).size).toBe(proofs.length)
    for (const poll of server.of(LIBRARY_RELAY_POLL_PATH))
      expect(poll.headers['content-length']).toBe('0')
    r.abort.abort()
    await done
  })

  it('polls no further while every slot is busy', async () => {
    const server = farm()
    server.polls.push(() =>
      operation({ type: 'discard', op_id: opId(1), sha256: hash(1) }),
    )
    const r = relay({ concurrency: 1 })
    let release = () => {}
    r.store.purge.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve([])
        }),
    )
    const done = r.run()
    await settle()
    expect(server.of(LIBRARY_RELAY_POLL_PATH)).toHaveLength(1)
    release()
    await settle()
    expect(server.of(LIBRARY_RELAY_POLL_PATH)).toHaveLength(2)
    r.abort.abort()
    await done
  })
})

describe('stop lifecycle', () => {
  it('does nothing when it is started after the stop', async () => {
    const server = farm()
    const r = relay({ storageReportMs: 100 })
    r.abort.abort()
    await r.run()
    await vi.advanceTimersByTimeAsync(300)
    await settle()
    expect(vi.getTimerCount()).toBe(0)
    expect(r.store.report).not.toHaveBeenCalled()
    expect(r.headers).not.toHaveBeenCalled()
    expect(server.sent).toEqual([])
    expect(r.diagnostics).toEqual([])
  })

  it('stops an idle poll, the storage ticker and the retry wait', async () => {
    for (const first of [undefined, () => reply(500)]) {
      const server = farm()
      if (first) server.polls.push(first)
      const r = relay({ storageReportMs: 100, retryMinMs: 60_000 })
      const done = r.run()
      await settle()
      await vi.advanceTimersByTimeAsync(100)
      await settle()
      expect(server.of(LIBRARY_RELAY_STORAGE_PATH)).toHaveLength(2)
      const before = server.sent.length
      r.abort.abort()
      await done
      await vi.advanceTimersByTimeAsync(60_000)
      await settle()
      expect(vi.getTimerCount()).toBe(0)
      expect(server.sent).toHaveLength(before)
    }
  })

  it.each([
    { type: 'discard', op_id: opId(1), sha256: hash(1) },
    { type: 'purge', op_id: opId(1), sha256s: [hash(1)] },
    { type: 'sweep', op_id: opId(1), referenced: [] },
    { type: 'put', op_id: opId(1), max_bytes: 6 },
    { type: 'read', op_id: opId(1), sha256: hash(1), offset: 0, length: 1 },
  ])(
    'does not start a $type operation that arrives with the stop',
    async (op) => {
      const server = farm()
      const r = relay()
      server.polls.push(() =>
        Object.assign(
          Readable.from(
            (async function* () {
              yield Buffer.from(JSON.stringify({ op }))
              r.abort.abort()
            })(),
          ),
          { statusCode: 200 },
        ),
      )
      await r.run()
      await settle()
      for (const method of ['put', 'readRange', 'purge', 'sweep'] as const)
        expect(r.store[method]).not.toHaveBeenCalled()
      expect(server.result(1)).toEqual([])
      expect(server.of(libraryRelayBodyPath(opId(1)))).toEqual([])
    },
  )

  it('waits for the operation in flight and sends no result after the stop', async () => {
    const server = farm()
    server.polls.push(() =>
      operation({ type: 'discard', op_id: opId(1), sha256: hash(1) }),
    )
    const r = relay()
    let release = () => {}
    r.store.purge.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve([hash(1)])
        }),
    )
    let stopped = false
    const done = r.run().then(() => {
      stopped = true
    })
    await settle()
    r.abort.abort()
    await settle()
    expect(stopped).toBe(false)
    release()
    await done
    expect(server.result(1)).toEqual([])
    expect(r.diagnostics).toEqual([])
  })
})
