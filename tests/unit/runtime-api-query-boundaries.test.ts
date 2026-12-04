import { randomUUID } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vitest'
import type { AgentRuntimeConfig } from '../../packages/connector/src/config/runtime.ts'
import {
  createPrinterBindingRegistry,
  provisionReadonlyPrinter,
  type PrinterBinding,
} from '../../packages/connector/src/control/printer-binding.ts'
import {
  answerApiQuery,
  createApiQueryReader,
  readDispatchObservation,
} from '../../packages/connector/src/runtime/api-query.ts'
import {
  ApiQueryResult,
  type ApiQueryKind,
  type ApiQueryRequest,
} from '../../packages/farm-protocol/src/api-query.ts'

const origin = 'http://printer.invalid'
const unavailable = { kind: 'error', error: 'connector-unavailable' }
const unsupported = { kind: 'error', error: 'unsupported' }

afterEach(() => {
  vi.unstubAllGlobals()
})

function request(
  assignmentId: string,
  kind: ApiQueryKind,
  offset = 0,
): ApiQueryRequest {
  return {
    v: 1,
    t: 'connector.api-query',
    request_id: randomUUID(),
    assignment_id: assignmentId,
    kind,
    offset,
    limit: 10,
  }
}

async function answer(
  query: ApiQueryRequest,
  read: Parameters<typeof answerApiQuery>[1],
  signal = new AbortController().signal,
) {
  const reply = await answerApiQuery(query, read, signal)
  expect(reply.request_id).toBe(query.request_id)
  return ApiQueryResult.parse(JSON.parse(reply.wire))
}

function scope() {
  return {
    assignment_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    printer_key: 'printer-a',
  }
}

function moonrakerFixture() {
  const registry = createPrinterBindingRegistry({ allowedOrigins: [origin] })
  const assignment = { ...scope(), moonraker_origin: origin }
  const binding = registry.provision(assignment)
  const bindings = new Map<string, PrinterBinding>([
    [assignment.assignment_id, binding],
  ])
  const collection = {
    version: 1,
    printers: [{ printerKey: assignment.printer_key, origin }],
    allowedOrigins: [origin],
    limits: {
      maxMessageBytes: 4096,
      connectTimeoutMs: 60_000,
      requestTimeoutMs: 60_000,
      staleAfterMs: 60_000,
      reconnectMinMs: 1000,
      reconnectMaxMs: 1000,
    },
  }
  const config = {
    collection,
    assignments: [assignment],
    bindingFor: (id: string) => bindings.get(id),
  } as unknown as AgentRuntimeConfig
  return {
    id: assignment.assignment_id,
    registry,
    binding,
    bindings,
    collection,
    read: createApiQueryReader(config, '/nonexistent'),
  }
}

function stubMoonraker(results: Record<string, unknown>) {
  const fetch = vi.fn(async (url: URL, _init: RequestInit) =>
    Response.json({ result: results[url.pathname] }),
  )
  vi.stubGlobal('fetch', fetch)
  return fetch
}

test('each query kind performs only its own read against the bound printer', async () => {
  const f = moonrakerFixture()
  const fetch = stubMoonraker({
    '/printer/objects/query': {
      status: {
        webhooks: { state: 'ready' },
        print_stats: { state: 'paused' },
      },
    },
    '/printer/objects/list': { objects: ['gcode_macro PARK', 'toolhead'] },
    '/server/files/list': [{ path: 'a.gcode', size: 1, modified: 2 }],
  })

  expect(await answer(request(f.id, 'dispatch'), f.read)).toMatchObject({
    data: [{ printerState: 'busy', plateState: 'unknown' }],
  })
  expect(await answer(request(f.id, 'macros'), f.read)).toMatchObject({
    data: [{ name: 'PARK' }],
  })
  expect(await answer(request(f.id, 'files'), f.read)).toMatchObject({
    data: [{ name: 'a.gcode', sizeBytes: 1, modifiedAt: 2000 }],
  })
  expect(fetch.mock.calls.map(([url]) => url.href)).toEqual([
    `${origin}/printer/objects/query?webhooks=state&print_stats=state`,
    `${origin}/printer/objects/list`,
    `${origin}/server/files/list?root=gcodes`,
  ])
})

test('unknown, foreign, retired or drifted assignments never reach a printer', async () => {
  const fetch = stubMoonraker({})
  const refused = async (f: ReturnType<typeof moonrakerFixture>, id = f.id) => {
    for (const kind of ['files', 'macros', 'dispatch'] as const)
      expect(await answer(request(id, kind), f.read)).toEqual(unavailable)
  }

  const unknown = moonrakerFixture()
  await refused(unknown, randomUUID())

  // A lookup that yields another assignment's handle grants no authority.
  const foreign = moonrakerFixture()
  const requested = randomUUID()
  foreign.bindings.set(requested, foreign.binding)
  await refused(foreign, requested)

  const retired = moonrakerFixture()
  retired.registry.retire(retired.binding)
  await refused(retired)

  const missing = moonrakerFixture()
  missing.collection.printers[0]!.printerKey = 'printer-b'
  await refused(missing)

  const moved = moonrakerFixture()
  const other = 'http://other.invalid'
  moved.collection.printers[0]!.origin = other
  moved.collection.allowedOrigins.push(other)
  await refused(moved)

  expect(fetch).not.toHaveBeenCalled()
})

test('printer replies without the expected shape yield no data', async () => {
  const f = moonrakerFixture()
  stubMoonraker({
    '/printer/objects/query': { status: { webhooks: { state: 'ready' } } },
    '/printer/objects/list': { objects: 'gcode_macro PARK' },
    '/server/files/list': { path: 'a.gcode' },
  })
  for (const kind of ['files', 'macros', 'dispatch'] as const)
    expect(await answer(request(f.id, kind), f.read)).toEqual(unavailable)
})

test('a non-Moonraker assignment has no macro or dispatch query', async () => {
  const fetch = stubMoonraker({})
  const assignment = { ...scope(), backend: 'sdcp' }
  const binding = provisionReadonlyPrinter(assignment)
  const read = createApiQueryReader(
    { bindingFor: () => binding } as unknown as AgentRuntimeConfig,
    '/nonexistent',
  )
  for (const kind of ['macros', 'dispatch'] as const)
    expect(await answer(request(assignment.assignment_id, kind), read)).toEqual(
      unsupported,
    )
  expect(fetch).not.toHaveBeenCalled()
})

test('spool membership uses only the membership source, never a printer binding', async () => {
  const bindingFor = vi.fn()
  const config = { bindingFor } as unknown as AgentRuntimeConfig
  const query: ApiQueryRequest = {
    v: 1,
    t: 'connector.api-query',
    request_id: randomUUID(),
    kind: 'spool-membership',
    farmId: randomUUID(),
    serviceId: randomUUID(),
    spoolId: 7,
  }
  const membership = {
    kind: 'spool-membership' as const,
    serviceId: query.serviceId,
    spoolId: 7,
    present: false,
    observedAt: 1,
  }
  const readMembership = vi.fn(() => membership)

  expect(
    await answer(
      query,
      createApiQueryReader(config, '/nonexistent', undefined, readMembership),
    ),
  ).toEqual(membership)
  expect(readMembership).toHaveBeenCalledExactlyOnceWith(query)
  expect(
    await answer(query, createApiQueryReader(config, '/nonexistent')),
  ).toEqual(unsupported)
  expect(bindingFor).not.toHaveBeenCalled()
})

test('a source for a different query kind is never relabelled as the answer', async () => {
  const id = randomUUID()
  expect(
    await answer(request(id, 'files'), async () => ({ macros: ['PARK'] })),
  ).toEqual(unavailable)
  expect(
    await answer(request(id, 'dispatch'), async () => ({ macros: [] })),
  ).toEqual(unavailable)
  expect(
    await answer(request(id, 'macros'), async () => ({
      dispatch: {
        printerState: 'idle',
        plateState: 'unknown',
        observedAt: 1,
      },
    })),
  ).toEqual(unavailable)
})

test('an already cancelled query is never read', async () => {
  const read = vi.fn(async () => ({ macros: ['PARK'] }))
  expect(
    await answer(request(randomUUID(), 'macros'), read, AbortSignal.abort()),
  ).toEqual(unavailable)
  expect(read).not.toHaveBeenCalled()
})

test('data that arrives after cancellation is withheld', async () => {
  const controller = new AbortController()
  expect(
    await answer(
      request(randomUUID(), 'macros'),
      async () => {
        controller.abort()
        return { macros: ['PARK'] }
      },
      controller.signal,
    ),
  ).toEqual(unavailable)
})

test('cancellation aborts the in-flight printer read', async () => {
  const f = moonrakerFixture()
  let started = Promise.withResolvers<AbortSignal>()
  vi.stubGlobal('fetch', (_url: URL, init: RequestInit) => {
    const signal = init.signal!
    started.resolve(signal)
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason))
    })
  })
  for (const kind of ['files', 'macros', 'dispatch'] as const) {
    const controller = new AbortController()
    const pending = answer(request(f.id, kind), f.read, controller.signal)
    const signal = await started.promise
    controller.abort()
    expect(await pending).toEqual(unavailable)
    expect(signal.aborted).toBe(true)
    started = Promise.withResolvers<AbortSignal>()
  }
})

test('a page offset past the last entry is empty and terminal', async () => {
  expect(
    await answer(request(randomUUID(), 'macros', 5), async () => ({
      macros: ['PARK'],
    })),
  ).toEqual({ kind: 'macros', data: [], nextOffset: null })
})

test('an unreadable collection journal never establishes plate clearance', async () => {
  const observation = await readDispatchObservation(
    async () => ({
      status: {
        webhooks: { state: 'ready' },
        print_stats: { state: 'standby' },
      },
    }),
    () => {
      throw Error('journal unavailable')
    },
    () => 5,
  )
  expect(observation).toEqual({
    printerState: 'idle',
    plateState: 'unknown',
    observedAt: 5,
  })
})

test('a collected attempt does not clear a printer that is not idle', async () => {
  for (const [webhooks, printStats, printerState] of [
    ['shutdown', 'standby', 'not-ready'],
    ['ready', 'error', 'not-ready'],
    ['ready', 'printing', 'busy'],
  ]) {
    const observation = await readDispatchObservation(
      async () => ({
        status: {
          webhooks: { state: webhooks },
          print_stats: { state: printStats },
        },
      }),
      () => ({ attempts: [{ id: '1', status: 'collected' }] }) as never,
      () => 5,
    )
    expect(observation).toEqual({
      printerState,
      plateState: 'unknown',
      observedAt: 5,
    })
  }
})
