import test from 'node:test'
import assert from 'node:assert/strict'
import { createBoundedSpoolmanReader } from '../../packages/connector/src/spoolman/bounded-read.ts'

const PAGE_BYTES = 256 * 1024
const TOTAL_BYTES = 4 * 1024 * 1024
const ORIGIN = 'http://spoolman.invalid'
const FAILURE = /^Error: Local Spoolman read failed$/
const context = {
  farmId: '00000000-0000-4000-8000-000000000001',
  serviceId: '00000000-0000-4000-8000-000000000002',
  limit: 1,
}

/** One spool (or an empty page) padded with JSON whitespace to an exact size. */
function page(id: number | null, size?: number) {
  const wire =
    id === null
      ? '[]'
      : JSON.stringify([{ id, filament: { id: 1 }, archived: false }])
  return new TextEncoder().encode(wire.padEnd(size ?? wire.length, ' '))
}

type Step = Uint8Array | 'end' | 'hang'

/**
 * In-process response honoring the fetch abort contract: aborting the request
 * signal errors its body. A zero high-water mark makes every pull one read.
 */
function synthetic(
  signal: AbortSignal,
  next: (pull: number) => Step,
  headers: Record<string, string> = {},
  status = 200,
) {
  const stats = { pulls: 0, aborted: false }
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const abort = () => {
          stats.aborted = true
          controller.error(new DOMException('private body', 'AbortError'))
        }
        signal.addEventListener('abort', abort, { once: true })
      },
      pull(controller) {
        const step = next(++stats.pulls)
        if (step === 'end') controller.close()
        else if (step === 'hang') return new Promise<void>(() => {})
        else controller.enqueue(step)
      },
    },
    { highWaterMark: 0 },
  )
  const response = new Response(body, {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
  return { response, stats }
}

const chunks =
  (...values: Uint8Array[]) =>
  (pull: number): Step =>
    values[pull - 1] ?? 'end'

function harness(
  respond: (
    request: number,
    signal: AbortSignal,
  ) => ReturnType<typeof synthetic>,
  timeoutMs = 60_000,
) {
  const requests: ReturnType<typeof synthetic>[] = []
  const signals: AbortSignal[] = []
  const read = createBoundedSpoolmanReader({
    origin: ORIGIN,
    context,
    timeoutMs,
    fetch: (async (_url: URL, init: RequestInit) => {
      const signal = init.signal!
      signals.push(signal)
      const result = respond(requests.length + 1, signal)
      requests.push(result)
      return result.response
    }) as typeof fetch,
  })
  return { read, requests, signals }
}

/** The failed traversal released its reader and aborted the transport. */
function assertStopped(value: ReturnType<typeof harness>) {
  assert.equal(value.signals.at(-1)?.aborted, true)
  const last = value.requests.at(-1)!
  assert.equal(last.stats.aborted, true)
  assert.equal(last.response.body?.locked, false)
}

test('accepts a page of exactly 256 KiB split across chunks', async () => {
  const wire = page(null, PAGE_BYTES)
  const value = harness((_request, signal) =>
    synthetic(
      signal,
      chunks(wire.subarray(0, 100_000), wire.subarray(100_000)),
      { 'content-length': String(PAGE_BYTES) },
    ),
  )
  assert.deepEqual((await value.read()).items, [])
  assert.equal(value.requests.length, 1)
  assert.equal(value.requests[0]!.response.body?.locked, false)
})

test('stops pulling an endless body at the first byte over 256 KiB', async () => {
  const full = page(null, PAGE_BYTES)
  const value = harness((_request, signal) =>
    synthetic(signal, (pull) => (pull === 1 ? full : new Uint8Array([0x20]))),
  )
  await assert.rejects(value.read(), FAILURE)
  assert.equal(value.requests.length, 1)
  assert.equal(value.requests[0]!.stats.pulls, 2)
  assertStopped(value)
})

test('does not trust a content-length smaller than the streamed body', async () => {
  const value = harness((_request, signal) =>
    synthetic(signal, () => new Uint8Array(PAGE_BYTES / 2), {
      'content-length': '2',
    }),
  )
  await assert.rejects(value.read(), FAILURE)
  assert.equal(value.requests[0]!.stats.pulls, 3)
  assertStopped(value)
})

test('refuses declared oversize or unusable responses without reading them', async () => {
  const cases: [Record<string, string>, number][] = [
    [{ 'content-length': String(PAGE_BYTES + 1) }, 200],
    [{ 'content-length': '9'.repeat(400) }, 200],
    [{ 'content-length': '-1' }, 200],
    [{ 'content-length': '2, 2' }, 200],
    [{ 'content-length': '1e2' }, 200],
    [{ 'content-type': 'text/plain' }, 200],
    [{}, 206],
  ]
  for (const [headers, status] of cases) {
    const value = harness((_request, signal) =>
      synthetic(signal, () => page(null), headers, status),
    )
    await assert.rejects(value.read(), FAILURE)
    assert.equal(value.requests.length, 1)
    assert.equal(value.requests[0]!.stats.pulls, 0, JSON.stringify(headers))
    assert.equal(value.requests[0]!.stats.aborted, true)
  }
})

test('accepts exactly 4 MiB across pages', async () => {
  const count = TOTAL_BYTES / PAGE_BYTES
  const value = harness((request, signal) =>
    synthetic(
      signal,
      chunks(page(request < count ? request : null, PAGE_BYTES)),
    ),
  )
  assert.equal((await value.read()).items.length, count - 1)
  assert.equal(value.requests.length, count)
})

test('stops the stream that crosses the cumulative 4 MiB limit', async () => {
  const full = TOTAL_BYTES / PAGE_BYTES
  const value = harness((request, signal) =>
    synthetic(
      signal,
      request <= full
        ? chunks(page(request, PAGE_BYTES))
        : () => new Uint8Array([0x20]),
    ),
  )
  await assert.rejects(value.read(), FAILURE)
  assert.equal(value.requests.length, full + 1)
  assert.equal(value.requests.at(-1)!.stats.pulls, 1)
  assertStopped(value)
})

test(
  'caller abort stops a pending read, hides details and allows a fresh read',
  { timeout: 5000 },
  async () => {
    const controller = new AbortController()
    const value = harness((request, signal) =>
      synthetic(
        signal,
        request === 1
          ? chunks(page(1))
          : request === 2
            ? (pull) => {
                if (pull === 1) return new TextEncoder().encode('[')
                setImmediate(() => controller.abort('private reason'))
                return 'hang'
              }
            : chunks(page(null)),
      ),
    )
    await assert.rejects(value.read(controller.signal), (error: Error) => {
      assert.equal(String(error), 'Error: Local Spoolman read failed')
      assert.equal(error.cause, undefined)
      return true
    })
    assert.equal(value.requests.length, 2)
    assert.equal(value.requests[1]!.stats.pulls, 2)
    assertStopped(value)
    assert.deepEqual((await value.read()).items, [])
    assert.equal(value.requests.length, 3)
  },
)

test(
  'deadline stops a body that never produces another chunk',
  { timeout: 5000 },
  async () => {
    const value = harness(
      (_request, signal) => synthetic(signal, () => 'hang'),
      20,
    )
    await assert.rejects(value.read(), FAILURE)
    assert.equal(value.requests.length, 1)
    assertStopped(value)
  },
)

test(
  'deadline stops endless empty chunks even when timers cannot run',
  { timeout: 5000 },
  async (t) => {
    // Empty chunks add no bytes, so only the elapsed-time check can end this.
    let now = 0
    t.mock.method(performance, 'now', () => now)
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const value = harness(
      (_request, signal) =>
        synthetic(signal, (pull) => {
          now = pull
          return pull > 1000 ? 'end' : new Uint8Array()
        }),
      50,
    )
    await assert.rejects(value.read(), FAILURE)
    assert.equal(value.requests[0]!.stats.pulls, 50)
    assertStopped(value)
  },
)

test('discards a complete body when the caller aborts at its last chunk', async () => {
  const controller = new AbortController()
  const value = harness((_request, signal) =>
    synthetic(signal, (pull) => {
      if (pull === 1) return page(null)
      controller.abort()
      return 'end'
    }),
  )
  await assert.rejects(value.read(controller.signal), FAILURE)
  assert.equal(value.requests.length, 1)
  assert.equal(value.requests[0]!.response.body?.locked, false)
})

test('pre-aborted caller sends nothing and late headers are never read', async () => {
  const never = harness((_request, signal) =>
    synthetic(signal, () => page(null)),
  )
  await assert.rejects(never.read(AbortSignal.abort('private')), FAILURE)
  assert.equal(never.requests.length, 0)

  const controller = new AbortController()
  const late = harness((_request, signal) => {
    const result = synthetic(signal, () => page(null))
    controller.abort('private')
    return result
  })
  await assert.rejects(late.read(controller.signal), FAILURE)
  assert.equal(late.requests[0]!.stats.pulls, 0)
  assert.equal(late.signals[0]!.aborted, true)
})
