import { EventEmitter } from 'node:events'
import { afterEach, expect, test, vi } from 'vitest'
vi.mock('ws', () => ({
  default: class extends EventEmitter {
    terminate() {}
    ping() {}
  },
}))
import { createSpoolmanProvider } from '../../packages/connector/src/runtime/spoolman-provider.ts'
import {
  createInventoryServiceObservationSource,
  type InventoryServiceRuntime,
} from '../../packages/connector/src/runtime/inventory-service-observation.ts'

const farmId = '00000000-0000-4000-8000-000000000001'
const agentId = '00000000-0000-4000-8000-000000000003'
const serviceId = '00000000-0000-4000-8000-000000000002'
const selected = { assignmentId: 'assignment', printerKey: 'printer' }
const config = {
  origin: 'http://spoolman.local:8000',
  farmId,
  serviceId,
  limit: 200,
}
type SocketFactory = NonNullable<
  NonNullable<
    Parameters<typeof createSpoolmanProvider>[0]['transport']
  >['socket']
>
const { default: WebSocket } = await vi.importMock<{
  default: new (url: string) => ReturnType<SocketFactory>
}>('ws')
const providers: ReturnType<typeof createSpoolmanProvider>[] = []
afterEach(async () => {
  for (const provider of providers.splice(0)) {
    provider.close()
    await provider.done
  }
  vi.useRealTimers()
})
function setup() {
  vi.useFakeTimers()
  const request = vi
    .fn<typeof fetch>()
    .mockImplementation(
      async () =>
        new Response('[]', { headers: { 'content-type': 'application/json' } }),
    )
  const socket = new WebSocket('ws://unused')
  const abort = new AbortController()
  const provider = createSpoolmanProvider({
    config,
    signal: abort.signal,
    // No real sockets and no socket open event, hence no collection request.
    transport: { fetch: request, socket: () => socket },
  })
  providers.push(provider)
  const runtime: InventoryServiceRuntime = {
    farmId,
    agentId,
    configurationRevision: 4,
    collection: { spoolman: { ...config } },
    assignments: [
      {
        farm_id: farmId,
        agent_id: agentId,
        assignment_id: selected.assignmentId,
        printer_key: selected.printerKey,
      },
    ],
    provider,
  }
  let current: InventoryServiceRuntime | null = runtime
  const revision = vi.fn<() => number | null | Promise<number | null>>(() => 4)
  const source = createInventoryServiceObservationSource({
    scope: { farmId, agentId },
    currentRuntime: () => current,
    readDurableRevision: revision,
  })
  return {
    provider,
    socket,
    runtime,
    source,
    revision,
    request,
    abort,
    replace(value: InventoryServiceRuntime | null) {
      current = value
    },
  }
}
test('observes exact configured identity without inventory freshness or network I/O', async () => {
  const f = setup()
  const value = await f.source.current(selected)
  expect(value).toMatchObject({
    farmId,
    agentId,
    ...selected,
    serviceId,
    epoch: f.provider.epoch,
    configurationRevision: 4,
  })
  expect(f.provider.epoch).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  )
  expect(Object.isFrozen(value)).toBe(true)
  expect(Object.isFrozen(f.provider)).toBe(true)
  expect(Object.isFrozen(f.provider.currentService())).toBe(true)
  expect(await value?.isCurrent()).toBe(true)
  expect(
    f.provider.consumeCurrent({ farmId, serviceId }, () => 'rows'),
  ).toBeNull()
  expect(f.request).not.toHaveBeenCalled()
  expect(f.provider.snapshot().qualification.kind).toBe('unavailable')
})
test.each([
  'runtime',
  'section',
  'provider',
  'farm',
  'agent',
  'section-farm',
  'section-service',
  'assignment',
  'assignment-farm',
  'assignment-agent',
  'printer',
  'revision',
])('refuses missing or foreign trusted state: %s', async (change) => {
  const f = setup()
  const r = f.runtime
  switch (change) {
    case 'runtime':
      f.replace(null)
      break
    case 'section':
      f.replace({ ...r, collection: {} })
      break
    case 'provider':
      f.replace({ ...r, provider: null })
      break
    case 'farm':
      f.replace({ ...r, farmId: 'foreign' })
      break
    case 'agent':
      f.replace({ ...r, agentId: 'foreign' })
      break
    case 'section-farm':
      f.replace({
        ...r,
        collection: { spoolman: { ...config, farmId: 'foreign' } },
      })
      break
    case 'section-service':
      f.replace({
        ...r,
        collection: { spoolman: { ...config, serviceId: 'foreign' } },
      })
      break
    case 'assignment':
      f.replace({ ...r, assignments: [] })
      break
    case 'assignment-farm':
      f.replace({
        ...r,
        assignments: [{ ...r.assignments[0]!, farm_id: 'foreign' }],
      })
      break
    case 'assignment-agent':
      f.replace({
        ...r,
        assignments: [{ ...r.assignments[0]!, agent_id: 'foreign' }],
      })
      break
    case 'printer':
      f.replace({
        ...r,
        assignments: [{ ...r.assignments[0]!, printer_key: 'foreign' }],
      })
      break
    case 'revision':
      f.replace({ ...r, configurationRevision: -1 })
      break
  }
  expect(await f.source.current(selected)).toBeNull()
  expect(f.revision).not.toHaveBeenCalled()
  expect(f.request).not.toHaveBeenCalled()
})
test.each([null, 3, 5, NaN, Infinity])(
  'refuses unavailable or noncurrent durable revision %s',
  async (revision) => {
    const f = setup()
    f.revision.mockReturnValue(revision)
    expect(await f.source.current(selected)).toBeNull()
  },
)
test('refuses an unreadable revision and a browser-selected service or assignment', async () => {
  const f = setup()
  f.revision.mockImplementation(() => {
    throw Error('unreadable')
  })
  expect(await f.source.current(selected)).toBeNull()
  expect(
    await f.source.current({
      assignmentId: serviceId,
      printerKey: selected.printerKey,
    }),
  ).toBeNull()
})
test.each([
  'close',
  'abort',
  'replacement',
  'revision',
  'assignment',
  'section',
])(
  'invalidates retained observations and refuses ABA after %s',
  async (change) => {
    const f = setup()
    const value = await f.source.current(selected)
    expect(value).not.toBeNull()
    switch (change) {
      case 'close':
        f.provider.close()
        break
      case 'abort':
        f.abort.abort()
        break
      case 'replacement': {
        const other = setup()
        expect(other.provider.epoch).not.toBe(f.provider.epoch)
        f.replace({ ...f.runtime, provider: other.provider })
        break
      }
      case 'revision':
        f.revision.mockReturnValue(5)
        break
      case 'assignment':
        f.replace({ ...f.runtime, assignments: [] })
        break
      case 'section':
        f.replace({ ...f.runtime, collection: {} })
        break
    }
    expect(await value?.isCurrent()).toBe(false)
    f.replace(f.runtime)
    f.revision.mockReturnValue(4)
    expect(await value?.isCurrent()).toBe(false)
    expect(f.request).not.toHaveBeenCalled()
  },
)
test.each(
  ['initial', 'retained'].flatMap((phase) =>
    ['revision', 'close', 'abort', 'section', 'assignment', 'replacement'].map(
      (change) => ({ phase, change }),
    ),
  ),
)(
  'rechecks runtime after deferred $phase revision read and $change',
  async ({ phase, change }) => {
    const f = setup()
    const value = await f.source.current(selected)
    let finish!: (value: number) => void
    f.revision.mockReturnValue(
      new Promise<number>((resolve) => {
        finish = resolve
      }),
    )
    const pending =
      phase === 'initial' ? f.source.current(selected) : value?.isCurrent()
    switch (change) {
      case 'revision':
        f.replace({ ...f.runtime, configurationRevision: 5 })
        break
      case 'close':
        f.provider.close()
        break
      case 'abort':
        f.abort.abort()
        break
      case 'section':
        f.replace({ ...f.runtime, collection: {} })
        break
      case 'assignment':
        f.replace({ ...f.runtime, assignments: [] })
        break
      case 'replacement':
        f.replace({ ...f.runtime, provider: setup().provider })
        break
    }
    finish(4)
    expect(await pending).toBe(phase === 'initial' ? null : false)
  },
)
test('same service ID reconfiguration changes epoch and revision', async () => {
  const f = setup()
  const old = await f.source.current(selected)
  const replacement = setup()
  f.replace({
    ...f.runtime,
    configurationRevision: 5,
    provider: replacement.provider,
  })
  f.revision.mockReturnValue(5)
  const next = await f.source.current(selected)
  expect(next?.serviceId).toBe(old?.serviceId)
  expect(next?.epoch).not.toBe(old?.epoch)
  expect(next?.configurationRevision).toBe(5)
  expect(await old?.isCurrent()).toBe(false)
  expect(await next?.isCurrent()).toBe(true)
})

test('copies only the exact selector fields before awaiting revision', async () => {
  const f = setup()
  const selector = {
    ...selected,
    origin: 'http://foreign.local',
    receipt: 'untrusted',
    serviceId: 'foreign',
  }
  const pending = f.source.current(selector)
  selector.assignmentId = 'foreign'
  const value = await pending
  expect(value).toEqual({
    farmId,
    agentId,
    ...selected,
    serviceId,
    epoch: f.provider.epoch,
    configurationRevision: 4,
    isCurrent: expect.any(Function),
  })
})
test('refuses a closed provider and asynchronous revision failures', async () => {
  const f = setup()
  const value = await f.source.current(selected)
  f.revision.mockRejectedValue(Error('unreadable'))
  expect(await value?.isCurrent()).toBe(false)
  expect(await f.source.current(selected)).toBeNull()
  f.revision.mockReturnValue(4)
  f.provider.close()
  expect(await f.source.current(selected)).toBeNull()
})

test('service identity survives freshness invalidation while consumeCurrent keeps its exhaustive boundary', async () => {
  const f = setup()
  const value = await f.source.current(selected)
  const epoch = f.provider.epoch
  f.socket.emit('open')
  await vi.advanceTimersByTimeAsync(0)
  expect(f.request).toHaveBeenCalledTimes(1)
  expect(
    f.provider.consumeCurrent(
      { farmId, serviceId },
      ({ inventory }) => inventory.items.length,
    ),
  ).toBe(0)
  expect(
    f.provider.consumeCurrent({ farmId, serviceId: 'foreign' }, () => 'rows'),
  ).toBeNull()
  const pending = f.provider.consumeCurrent({ farmId, serviceId }, async () => {
    f.socket.emit('close')
    return 'discarded'
  })
  expect(await pending).toBeNull()
  expect(
    f.provider.consumeCurrent({ farmId, serviceId }, () => 'rows'),
  ).toBeNull()
  expect(f.provider.epoch).toBe(epoch)
  expect(await value?.isCurrent()).toBe(true)
  expect(f.request).toHaveBeenCalledTimes(1)
})
