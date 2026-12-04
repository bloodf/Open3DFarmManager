import { afterEach, expect, test } from 'vitest'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PrinterState } from '@open3dfarmmanager/farm-protocol'
import { validateMoonrakerInput } from '../../packages/connector/src/config/moonraker.ts'
import { createMoonrakerHistoryImport } from '../../packages/connector/src/moonraker/history-import.ts'
import {
  HISTORY_LOOKBACK_MS,
  HISTORY_PAGE_SIZE,
} from '../../packages/connector/src/moonraker/history.ts'

/**
 * Lifecycle boundaries of the Moonraker history import: what it reads, what it
 * emits, and how it ends. Every transport here is an in-process fake; no
 * printer, network peer or service is contacted.
 */

const ORIGIN = 'http://127.0.0.1:8123'
const LIMITS = {
  maxMessageBytes: 4096,
  connectTimeoutMs: 1000,
  requestTimeoutMs: 1000,
  staleAfterMs: 30000,
  reconnectMinMs: 100,
  reconnectMaxMs: 200,
} as const
const NOW = 1_700_000_000_000

type FetchCall = { method: string; url: URL; init: RequestInit }

let restoreFetch: (() => void) | undefined

afterEach(() => {
  restoreFetch?.()
  restoreFetch = undefined
})

/** Replaces `fetch` with an in-process fake and records every call. */
function stubFetch(
  handler: (call: FetchCall) => Response | Promise<Response>,
): FetchCall[] {
  const original = globalThis.fetch
  const calls: FetchCall[] = []
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url =
      input instanceof URL
        ? input
        : new URL(typeof input === 'string' ? input : input.url)
    const call: FetchCall = {
      method: init?.method ?? 'GET',
      url,
      init: init ?? {},
    }
    calls.push(call)
    return handler(call)
  }) as typeof fetch
  restoreFetch = () => {
    globalThis.fetch = original
  }
  return calls
}

const historyJob = (index: number, extra: Record<string, unknown> = {}) => ({
  job_id: `job-${index}`,
  filename: `part-${index}.gcode`,
  start_time: (NOW - 7_200_000 - index * 600_000) / 1000,
  end_time: (NOW - 3_600_000 - index * 600_000) / 1000,
  print_duration: 1000 + index,
  total_duration: 1100 + index,
  filament_used: 250.5,
  status: 'completed',
  ...extra,
})

const historyPage = (jobs: unknown[]) => ({
  result: { count: jobs.length, jobs },
})

function makeImporter(input: {
  signal: AbortSignal
  record: (state: PrinterState) => void
  onError: (error: unknown) => void
  selected?: ReturnType<typeof validateMoonrakerInput>
}) {
  return createMoonrakerHistoryImport({
    printerKey: 'printer',
    selected: input.selected ?? {
      printerKey: 'printer',
      origin: ORIGIN,
      limits: LIMITS,
    },
    signal: input.signal,
    record: input.record,
    onError: input.onError,
    now: () => NOW,
  })
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw Error('Timed out')
    await delay(5)
  }
}

/** Resolves to 'settled' when the import ends, or 'hung' when it never does. */
async function settles(importer: { settled: () => Promise<void> }) {
  return Promise.race([
    importer.settled().then(() => 'settled' as const),
    delay(1000).then(() => 'hung' as const),
  ])
}

test('the import reads only the history endpoint, without cookies or redirects', async () => {
  const calls = stubFetch(() => Response.json(historyPage([])))
  const controller = new AbortController()
  const recorded: PrinterState[] = []
  const importer = makeImporter({
    signal: controller.signal,
    record: (state) => recorded.push(state),
    onError: () => {},
  })

  importer.observe('idle')
  await importer.settled()

  expect(calls).toHaveLength(1)
  const [call] = calls
  expect(call?.method).toBe('GET')
  expect(call?.url.pathname).toBe('/server/history/list')
  expect(call?.url.origin).toBe(ORIGIN)
  expect(call?.init.credentials).toBe('omit')
  expect(call?.init.redirect).toBe('error')
  // Read-only: no write, command or telemetry endpoint is ever reached.
  expect(
    calls.every((entry) => entry.url.pathname === '/server/history/list'),
  ).toBe(true)
  expect(recorded).toHaveLength(0)
})

test('the read keeps the existing lookback and page bounds', async () => {
  const calls = stubFetch(() => Response.json(historyPage([])))
  const controller = new AbortController()
  const importer = makeImporter({
    signal: controller.signal,
    record: () => {},
    onError: () => {},
  })

  importer.observe('idle')
  await importer.settled()

  const params = calls[0]!.url.searchParams
  expect(params.get('limit')).toBe(String(HISTORY_PAGE_SIZE))
  expect(params.get('order')).toBe('desc')
  expect(params.get('start')).toBe('0')
  expect(params.get('since')).toBe(
    String(Math.floor((NOW - HISTORY_LOOKBACK_MS) / 1000)),
  )
})

test('a reconnect re-reads the history without repeating a recorded job', async () => {
  const calls = stubFetch(() => Response.json(historyPage([historyJob(0)])))
  const controller = new AbortController()
  const recorded: PrinterState[] = []
  const importer = makeImporter({
    signal: controller.signal,
    record: (state) => recorded.push(state),
    onError: () => {},
  })

  importer.observe('idle')
  await importer.settled()
  expect(recorded).toHaveLength(1)
  expect(recorded[0]?.lastJob?.filename).toBe('part-0.gcode')
  expect(recorded[0]?.lastJob?.outcome).toBe('completed')
  expect(recorded[0]?.state).toBe('idle')

  importer.reconnecting()
  importer.observe('idle')
  await importer.settled()

  expect(calls.length).toBe(2)
  expect(recorded).toHaveLength(1)
})

test('a job repeated in one history response is imported once', async () => {
  stubFetch(() => Response.json(historyPage([historyJob(0), historyJob(0)])))
  const controller = new AbortController()
  const recorded: PrinterState[] = []
  const importer = makeImporter({
    signal: controller.signal,
    record: (state) => recorded.push(state),
    onError: () => {},
  })

  importer.observe('idle')
  await importer.settled()

  expect(recorded).toHaveLength(1)
})

test('a job that ended while the connector was disconnected is imported, not lost', async () => {
  let jobs: unknown[] = []
  stubFetch(() => Response.json(historyPage(jobs)))
  const controller = new AbortController()
  const recorded: PrinterState[] = []
  const importer = makeImporter({
    signal: controller.signal,
    record: (state) => recorded.push(state),
    onError: () => {},
  })

  importer.observe('printing')
  await importer.settled()
  expect(recorded).toHaveLength(0)

  // The job finishes while the connector is away from the printer.
  jobs = [historyJob(0, { end_time: (NOW - 30_000) / 1000 })]
  importer.reconnecting()
  importer.observe('idle')
  await importer.settled()

  expect(recorded).toHaveLength(1)
  expect(recorded[0]?.lastJob?.filename).toBe('part-0.gcode')
})

test('a job the live path recorded is never imported again', async () => {
  let jobs: unknown[] = []
  stubFetch(() => Response.json(historyPage(jobs)))
  const controller = new AbortController()
  const recorded: PrinterState[] = []
  const importer = makeImporter({
    signal: controller.signal,
    record: (state) => recorded.push(state),
    onError: () => {},
  })

  importer.observe('printing')
  await importer.settled()
  // The live path watches the job end and records it itself.
  importer.observe('idle')

  // The same job now shows up in Moonraker's own history.
  jobs = [historyJob(0, { end_time: (NOW - 5_000) / 1000 })]
  importer.reconnecting()
  importer.observe('idle')
  await importer.settled()

  expect(recorded).toHaveLength(0)
})

test('malformed history entries are skipped and only finished jobs are imported', async () => {
  stubFetch(() =>
    Response.json(
      historyPage([
        historyJob(0),
        historyJob(1, { status: 'in_progress', end_time: null }),
        historyJob(2, { status: 'klippy_shutdown' }),
        historyJob(3, { end_time: -1 }),
        'garbage',
      ]),
    ),
  )
  const controller = new AbortController()
  const recorded: PrinterState[] = []
  const errors: unknown[] = []
  const importer = makeImporter({
    signal: controller.signal,
    record: (state) => recorded.push(state),
    onError: (error) => errors.push(error),
  })

  importer.observe('idle')
  await importer.settled()

  expect(errors).toHaveLength(0)
  // Imported oldest first, as the deduplication orders them.
  expect(recorded.map((state) => state.lastJob?.filename)).toEqual([
    'part-2.gcode',
    'part-0.gcode',
  ])
  expect(recorded.map((state) => state.lastJob?.outcome)).toEqual([
    'failed',
    'completed',
  ])
})

test('an oversized history response is refused before it is parsed', async () => {
  stubFetch(() =>
    Response.json(
      historyPage([{ ...historyJob(0), filler: 'x'.repeat(300_000) }]),
    ),
  )
  const controller = new AbortController()
  const recorded: PrinterState[] = []
  const errors: unknown[] = []
  const importer = makeImporter({
    signal: controller.signal,
    record: (state) => recorded.push(state),
    onError: (error) => errors.push(error),
  })

  importer.observe('idle')
  await importer.settled()

  expect(recorded).toHaveLength(0)
  expect(errors).toHaveLength(1)
  expect(String(errors[0])).toContain('History response bound')
})

test('a refused or malformed history is reported and retried after a reconnect', async () => {
  let refuse = true
  const calls = stubFetch(() =>
    refuse
      ? new Response('nope', { status: 500 })
      : Response.json(historyPage([historyJob(0)])),
  )
  const controller = new AbortController()
  const recorded: PrinterState[] = []
  const errors: unknown[] = []
  const importer = makeImporter({
    signal: controller.signal,
    record: (state) => recorded.push(state),
    onError: (error) => errors.push(error),
  })

  importer.observe('idle')
  await importer.settled()
  expect(recorded).toHaveLength(0)
  expect(errors).toHaveLength(1)
  expect(String(errors[0])).toContain('History unavailable')

  refuse = false
  importer.reconnecting()
  importer.observe('idle')
  await importer.settled()

  expect(calls.length).toBe(2)
  expect(recorded).toHaveLength(1)
})

test('an invalid history payload is reported without a record', async () => {
  stubFetch(() => Response.json({ result: { jobs: 'not-an-array' } }))
  const controller = new AbortController()
  const recorded: PrinterState[] = []
  const errors: unknown[] = []
  const importer = makeImporter({
    signal: controller.signal,
    record: (state) => recorded.push(state),
    onError: (error) => errors.push(error),
  })

  importer.observe('idle')
  await importer.settled()

  expect(recorded).toHaveLength(0)
  expect(errors).toHaveLength(1)
  expect(String(errors[0])).toContain('Invalid history response')
})

test('an import cancelled before it starts never reaches the printer', async () => {
  const calls = stubFetch(() => Response.json(historyPage([])))
  const controller = new AbortController()
  controller.abort()
  const recorded: PrinterState[] = []
  const importer = makeImporter({
    signal: controller.signal,
    record: (state) => recorded.push(state),
    onError: () => {},
  })

  importer.observe('idle')
  await importer.settled()

  expect(calls).toHaveLength(0)
  expect(recorded).toHaveLength(0)
})

test('cancelling while the history response streams ends the import without a record', async () => {
  const calls = stubFetch((call) => {
    const body = new ReadableStream<Uint8Array>({
      start(streamController) {
        const signal = call.init.signal as AbortSignal | undefined
        signal?.addEventListener('abort', () => {
          streamController.error(
            signal.reason ?? new Error('This operation was aborted'),
          )
        })
      },
    })
    return new Response(body, { status: 200 })
  })
  const controller = new AbortController()
  const recorded: PrinterState[] = []
  const errors: unknown[] = []
  const importer = makeImporter({
    signal: controller.signal,
    record: (state) => recorded.push(state),
    onError: (error) => errors.push(error),
  })

  importer.observe('idle')
  await waitFor(() => calls.length === 1)
  controller.abort()

  expect(await settles(importer)).toBe('settled')
  expect(recorded).toHaveLength(0)
  expect(errors).toHaveLength(1)
})

test('cancelling while the credential wait is pending ends the import without a read', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'moonraker-history-credential-'))
  const file = join(dir, 'credential.json')
  writeFileSync(
    file,
    JSON.stringify({ origin: ORIGIN, username: 'user', password: 'secret' }),
  )
  chmodSync(file, 0o600)
  try {
    const selected = validateMoonrakerInput({
      assignment: { printerKey: 'printer', origin: ORIGIN, apiKeyFile: file },
      allowedOrigins: [ORIGIN],
      limits: LIMITS,
    })
    const calls = stubFetch((call) => {
      // The credential wait never answers.
      if (call.url.pathname === '/access/login')
        return new Promise<Response>(() => {})
      return Response.json(historyPage([]))
    })
    const controller = new AbortController()
    const recorded: PrinterState[] = []
    const errors: unknown[] = []
    const importer = makeImporter({
      signal: controller.signal,
      record: (state) => recorded.push(state),
      onError: (error) => errors.push(error),
      selected,
    })

    importer.observe('idle')
    await waitFor(() => calls.length === 1)
    controller.abort()

    expect(await settles(importer)).toBe('settled')
    // The cancelled import reads nothing and records nothing.
    expect(calls.map((call) => call.url.pathname)).toEqual(['/access/login'])
    expect(recorded).toHaveLength(0)
    expect(errors).toHaveLength(1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
