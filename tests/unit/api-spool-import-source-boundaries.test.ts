/**
 * Boundary behavior of the Spoolman source reader against an in-process fake
 * transport: bounded bodies, interrupted reads, pagination and partial failure.
 * Happy-path paging, the token header and the basic failure classes are covered
 * by spool-library-import.test.ts.
 */
import { afterEach, expect, test, vi } from 'vitest'
import {
  readSpoolmanLibrary,
  SourceError,
} from '../../apps/farm/server/utils/spool-library-import/spoolman-source.ts'

const origin = 'http://spoolman.example.invalid:7912'

afterEach(() => {
  vi.restoreAllMocks()
})

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json', ...headers },
  })

/** A complete, empty Spoolman; `override` replaces the answer for chosen requests. */
function source(
  override: (
    url: URL,
    init: RequestInit,
  ) => Response | Promise<Response> | undefined = () => undefined,
) {
  const calls: { url: URL; init: RequestInit }[] = []
  const fake = (async (input: string, init: RequestInit) => {
    const url = new URL(input)
    calls.push({ url, init })
    const replaced = override(url, init)
    if (replaced) return replaced
    return json(
      url.pathname === '/api/v1/info' || url.pathname === '/api/v1/setting/'
        ? {}
        : [],
    )
  }) as typeof fetch
  return { calls, fetch: fake }
}

async function reasonOf(read: Promise<unknown>) {
  const error = await read.then(
    () => null,
    (thrown: unknown) => thrown,
  )
  expect(error).toBeInstanceOf(SourceError)
  return (error as SourceError).reason
}

const rows = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: i + 1 }))

test('a body declared over the limit is refused unread and released', async () => {
  const cancel = vi.fn()
  const fake = source(
    () =>
      new Response(new ReadableStream({ cancel }), {
        headers: {
          'content-type': 'application/json',
          'content-length': String(1024 ** 3),
        },
      }),
  )
  expect(
    await reasonOf(readSpoolmanLibrary({ origin, fetch: fake.fetch })),
  ).toBe('source-too-large')
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(fake.calls).toHaveLength(1)
})

test('an undeclared endless body is cut off and released', async () => {
  const chunk = new Uint8Array(1024 * 1024).fill(0x20)
  let pulled = 0
  const cancel = vi.fn()
  const fake = source(
    () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            pulled += 1
            // Ends eventually so a missing cap fails instead of hanging.
            if (pulled > 64) controller.close()
            else controller.enqueue(chunk)
          },
          cancel,
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
  )
  expect(
    await reasonOf(readSpoolmanLibrary({ origin, fetch: fake.fetch })),
  ).toBe('source-too-large')
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(pulled).toBeLessThan(32)
})

test('a connection lost in the middle of a body is unavailable, not invalid', async () => {
  const fake = source(() => {
    let sent = false
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (sent)
            controller.error(new TypeError(`terminated reading ${origin}`))
          else controller.enqueue(new TextEncoder().encode('{"version":'))
          sent = true
        },
      }),
      { headers: { 'content-type': 'application/json' } },
    )
  })
  expect(
    await reasonOf(readSpoolmanLibrary({ origin, fetch: fake.fetch })),
  ).toBe('source-unavailable')
})

test('the request timeout cancels a stalled source before or after its headers', async () => {
  const aborted = (signal: AbortSignal, reject: (reason: unknown) => void) =>
    signal.addEventListener('abort', () => reject(signal.reason), {
      once: true,
    })
  const silent = source(
    (_url, init) =>
      new Promise<Response>((_, reject) => aborted(init.signal!, reject)),
  )
  const stalled = source(
    (_url, init) =>
      new Response(
        new ReadableStream({
          start(controller) {
            aborted(init.signal!, (reason) => controller.error(reason))
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
  )
  for (const fake of [silent, stalled]) {
    expect(
      await reasonOf(
        readSpoolmanLibrary({ origin, fetch: fake.fetch, timeoutMs: 20 }),
      ),
    ).toBe('source-unavailable')
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.init.signal?.aborted).toBe(true)
  }
})

test('the overall deadline stops further requests even when each one is fast', async () => {
  let now = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const fake = source(() => {
    now += 10 * 60_000
    return undefined
  })
  expect(
    await reasonOf(readSpoolmanLibrary({ origin, fetch: fake.fetch })),
  ).toBe('source-unavailable')
  expect(fake.calls).toHaveLength(1)
})

test('without a token no Authorization header is sent', async () => {
  const fake = source()
  await readSpoolmanLibrary({ origin, fetch: fake.fetch })
  expect(fake.calls.length).toBeGreaterThan(0)
  for (const { init } of fake.calls)
    expect(new Headers(init.headers).has('authorization')).toBe(false)
})

test('an origin carrying credentials, a path or a query is refused before any request', async () => {
  const fake = source()
  for (const bad of [
    'http://user:secret@spoolman.example.invalid',
    'http://spoolman.example.invalid/api',
    'http://spoolman.example.invalid?token=secret',
  ])
    expect(
      await reasonOf(readSpoolmanLibrary({ origin: bad, fetch: fake.fetch })),
    ).toBe('source-invalid')
  expect(fake.calls).toEqual([])
})

test('the total header ends paging only when it is a plain count', async () => {
  for (const [total, requests] of [
    ['200', 1],
    ['200, 200', 2],
    ['-1', 2],
    ['2e2', 2],
  ] as const) {
    const fake = source((url) =>
      url.pathname === '/api/v1/vendor'
        ? url.searchParams.get('offset') === '0'
          ? json(rows(200), { 'x-total-count': total })
          : json([])
        : undefined,
    )
    const library = await readSpoolmanLibrary({ origin, fetch: fake.fetch })
    expect(library['vendors']).toHaveLength(200)
    expect(
      fake.calls.filter(({ url }) => url.pathname === '/api/v1/vendor'),
    ).toHaveLength(requests)
  }
})

test('a source that never returns a short page is abandoned', async () => {
  const page = JSON.stringify(rows(200))
  const fake = source((url) =>
    url.pathname === '/api/v1/vendor'
      ? new Response(page, { headers: { 'content-type': 'application/json' } })
      : undefined,
  )
  expect(
    await reasonOf(readSpoolmanLibrary({ origin, fetch: fake.fetch })),
  ).toBe('source-too-large')
  expect(fake.calls.some(({ url }) => url.pathname === '/api/v1/spool')).toBe(
    false,
  )
})

test('a failing later page yields no partial library', async () => {
  const fake = source((url) =>
    url.pathname === '/api/v1/spool'
      ? url.searchParams.get('offset') === '0'
        ? json(rows(200))
        : new Response('', { status: 502 })
      : undefined,
  )
  expect(
    await reasonOf(readSpoolmanLibrary({ origin, fetch: fake.fetch })),
  ).toBe('source-unavailable')
})

test('a JSON answer of the wrong shape is invalid at every endpoint', async () => {
  for (const [path, body] of [
    ['/api/v1/info', []],
    ['/api/v1/field/filament', {}],
    ['/api/v1/setting/', null],
    ['/api/v1/filament', { items: [] }],
  ] as const) {
    const fake = source((url) =>
      url.pathname === path ? json(body) : undefined,
    )
    expect(
      await reasonOf(readSpoolmanLibrary({ origin, fetch: fake.fetch })),
    ).toBe('source-invalid')
    expect(fake.calls.at(-1)?.url.pathname).toBe(path)
  }
})
