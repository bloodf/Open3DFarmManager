import { expect, test, vi } from 'vitest'
import {
  MoonrakerSpoolmanAbsent,
  readMoonrakerActiveSpoolId,
} from '../../packages/connector/src/moonraker/active-spool.ts'
import { createActiveSpoolReader } from '../../packages/connector/src/spoolman/filament-run-tracker.ts'

// In-process fake transport only: nothing here opens a socket.
const origin = 'http://moonraker.invalid'

function read(
  fetcher: typeof fetch,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
) {
  return readMoonrakerActiveSpoolId({
    origin,
    timeoutMs: options.timeoutMs ?? 5000,
    signal: options.signal ?? new AbortController().signal,
    fetch: fetcher,
  })
}

const answer = (body: string, status = 200) =>
  read(async () => new Response(body, { status }))

/** The rejection itself, so its class can be checked. */
async function failure(pending: Promise<unknown>): Promise<unknown> {
  return pending.then(
    (value) => {
      throw new Error(`Expected a rejection, resolved ${String(value)}`)
    },
    (error: unknown) => error,
  )
}

async function expectUncertain(pending: Promise<unknown>) {
  const error = await failure(pending)
  expect(error).toBeInstanceOf(Error)
  expect(error).not.toBeInstanceOf(MoonrakerSpoolmanAbsent)
}

/** A body that delivers `chunks`, then closes, fails or stays open. */
function body(
  chunks: Uint8Array[],
  end: 'close' | 'open' | 'error' = 'open',
  cancel: () => Promise<void> = async () => {},
) {
  const cancelled = vi.fn(cancel)
  let next = 0
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const chunk = chunks[next++]
        if (chunk) controller.enqueue(chunk)
        else if (end === 'close') controller.close()
        else if (end === 'error') controller.error(new Error('stream reset'))
      },
      cancel: cancelled,
    },
    { highWaterMark: 0 },
  )
  return { stream, cancelled }
}

/** A valid answer padded with JSON whitespace to exactly `length` bytes. */
const padded = (length: number) =>
  new TextEncoder().encode('{"result":{"spool_id":42}}'.padEnd(length, ' '))

test.each([
  ['a numeric string', '"42"'],
  ['an empty string', '""'],
  ['a negative integer', '-1'],
  ['a fraction', '1.5'],
  ['an unsafe integer', '9007199254740993'],
  ['an overflowing number', '1e400'],
  ['a boolean', 'false'],
  ['an array', '[42]'],
  ['an object', '{"id":42}'],
])('%s as the spool identity is unknown, not “no spool”', async (_, id) => {
  await expectUncertain(answer(`{"result":{"spool_id":${id}}}`))
})

test('only an explicit null means no spool, and safe positive ids are kept', async () => {
  await expect(answer('{"result":{"spool_id":null}}')).resolves.toBeNull()
  await expect(answer('{"result":{"spool_id":1}}')).resolves.toBe(1)
  await expect(
    answer(`{"result":{"spool_id":${Number.MAX_SAFE_INTEGER}}}`),
  ).resolves.toBe(Number.MAX_SAFE_INTEGER)
})

test.each([
  '',
  '{"result":{"spool_id":4',
  'null',
  '42',
  '"result"',
  '[]',
  '{}',
  '{"spool_id":42}',
  '{"result":null}',
  '{"result":42}',
  '{"result":[]}',
  '{"result":{}}',
])('a 200 answer without a spool field is unknown: %j', async (text) => {
  await expectUncertain(answer(text))
})

test('a malformed identity never falls back to the operator’s assignments', async () => {
  const listForPrinter = vi.fn(async () => [
    { printerKey: 'p', slot: 'T0', spoolId: 7 },
  ])
  const reader = createActiveSpoolReader({
    moonraker: new Map([['p', { origin, headers: async () => ({}) }]]),
    assignments: { listForPrinter },
    fetch: async () => Response.json({ result: { spool_id: '42' } }),
  })

  await expectUncertain(reader('p', new AbortController().signal))
  expect(listForPrinter).not.toHaveBeenCalled()
})

test('the read is one bodyless GET that carries only the given headers', async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ result: { spool_id: 42 } }),
  )
  await readMoonrakerActiveSpoolId({
    origin: `${origin}/ignored/path?query=1`,
    headers: { 'X-Api-Key': 'test-key' },
    timeoutMs: 5000,
    signal: new AbortController().signal,
    fetch: fetcher,
  })

  expect(fetcher).toHaveBeenCalledTimes(1)
  const [url, init] = fetcher.mock.calls[0]!
  expect(String(url)).toBe(`${origin}/server/spoolman/spool_id`)
  expect(init).toEqual({
    headers: { 'X-Api-Key': 'test-key' },
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: expect.any(AbortSignal),
  })
})

test.each([
  ['cancels cleanly', async () => {}],
  ['fails to cancel', async () => Promise.reject(new Error('cancel failed'))],
])('a 404 means the component is absent when its body %s', async (_, end) => {
  const { stream, cancelled } = body([], 'open', end)

  await expect(
    read(async () => new Response(stream, { status: 404 })),
  ).rejects.toBeInstanceOf(MoonrakerSpoolmanAbsent)
  expect(cancelled).toHaveBeenCalledTimes(1)
})

test.each([401, 403, 405, 410, 429, 500, 502, 503])(
  'status %i is uncertain, not absent, and releases its body',
  async (status) => {
    const { stream, cancelled } = body([])

    await expectUncertain(read(async () => new Response(stream, { status })))
    expect(cancelled).toHaveBeenCalledTimes(1)
  },
)

test('a refused connection or a missing body is uncertain', async () => {
  await expectUncertain(
    read(async () => {
      throw new TypeError('fetch failed')
    }),
  )
  await expectUncertain(read(async () => new Response(null)))
})

test('a body of exactly 4096 bytes is read', async () => {
  const bytes = padded(4096)
  const { stream } = body(
    [bytes.slice(0, 10), bytes.slice(10, 4000), bytes.slice(4000)],
    'close',
  )

  await expect(read(async () => new Response(stream))).resolves.toBe(42)
})

test.each([
  ['cancels cleanly', async () => {}],
  ['fails to cancel', async () => Promise.reject(new Error('cancel failed'))],
])('the 4097th byte stops an unfinished body that %s', async (_, end) => {
  const bytes = padded(4097)
  // The stream never closes: only the bound can end this read.
  const { stream, cancelled } = body(
    [bytes.slice(0, 4096), bytes.slice(4096)],
    'open',
    end,
  )

  await expect(read(async () => new Response(stream))).rejects.toThrow(
    'Moonraker active spool bound',
  )
  expect(cancelled).toHaveBeenCalledTimes(1)
  expect(stream.locked).toBe(true)
})

test('a stream that fails midway is uncertain even after a complete answer', async () => {
  const { stream } = body([padded(40)], 'error')

  await expect(read(async () => new Response(stream))).rejects.toThrow(
    'stream reset',
  )
})

/** Like `fetch`: aborting the request signal errors the stalled body. */
function stalled(onRead: () => void): typeof fetch {
  return async (_, init) => {
    const signal = init!.signal!
    return new Response(
      new ReadableStream<Uint8Array>(
        {
          start(controller) {
            controller.enqueue(padded(40))
            signal.addEventListener('abort', () =>
              controller.error(signal.reason),
            )
          },
          pull: onRead,
        },
        { highWaterMark: 0 },
      ),
    )
  }
}

test('the caller’s abort ends a stalled body as uncertain', async () => {
  const controller = new AbortController()
  const reason = new Error('connector stopping')
  // `pull` runs once the reader has drained the chunk and is waiting.
  const pending = read(
    stalled(() => controller.abort(reason)),
    { signal: controller.signal, timeoutMs: 60_000 },
  )

  await expect(pending).rejects.toBe(reason)
})

test('the read timeout ends a stalled body as uncertain', async () => {
  await expect(
    read(
      stalled(() => {}),
      { timeoutMs: 20 },
    ),
  ).rejects.toMatchObject({ name: 'TimeoutError' })
})
