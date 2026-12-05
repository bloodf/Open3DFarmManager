import { EventEmitter } from 'node:events'
import { afterEach, expect, test, vi } from 'vitest'
vi.mock('ws', () => ({
  default: class extends EventEmitter {
    terminate() {}
    ping() {}
  },
}))
import { createSpoolmanProvider } from '../../packages/connector/src/runtime/spoolman-provider.ts'
type SocketFactory = NonNullable<
  NonNullable<
    Parameters<typeof createSpoolmanProvider>[0]['transport']
  >['socket']
>
const { default: WebSocket } = await vi.importMock<{
  default: new (url: string) => ReturnType<SocketFactory>
}>('ws')
const config = {
  origin: 'http://spoolman.local:8000',
  farmId: '00000000-0000-4000-8000-000000000001',
  serviceId: '00000000-0000-4000-8000-000000000002',
  limit: 200,
}
afterEach(() => vi.useRealTimers())
const event = Buffer.from(
  JSON.stringify({
    type: 'updated',
    resource: 'spool',
    date: '2026-11-07T00:00:00Z',
    payload: { id: 1 },
  }),
)

import { createRfidOfferProvider } from '../../packages/connector/src/runtime/rfid-offer-provider.ts'

const ref = {
  assignmentId: config.farmId,
  agentId: config.farmId,
  printerKey: 'printer',
}
async function fixture(duplicate = false) {
  vi.useFakeTimers()
  let time = 100
  const socket = new WebSocket('ws://unused')
  const provider = createSpoolmanProvider({
    config,
    signal: new AbortController().signal,
    transport: {
      socket: () => socket,
      now: () => time,
      fetch: vi.fn<typeof fetch>().mockImplementation(
        async () =>
          new Response(
            JSON.stringify(
              Array.from({ length: duplicate ? 10 : 1 }, (_, index) => ({
                id: index + 1,
                archived: false,
                extra: {
                  tag:
                    index === 0 || index === 9 ? '04AA1122334455' : 'FFFFFFFF',
                },
                filament: { id: 1 },
              })),
            ),
            { headers: { 'content-type': 'application/json' } },
          ),
      ),
    },
  })
  socket.emit('open')
  await vi.advanceTimersByTimeAsync(0)
  const offers = createRfidOfferProvider({
    farmId: config.farmId,
    serviceId: config.serviceId,
    source: provider,
    assignmentRefs: [ref],
    signal: new AbortController().signal,
    nowMono: () => time,
  })
  function observe(callbacks = offers.callbacks()) {
    callbacks.observe({
      ref,
      epoch: 1,
      observedAt: Date.now(),
      observedAtMonoMs: time,
      printerValidUntilMonoMs: time + 5000,
      materials: [
        {
          slot: 'ams:0:1',
          rfidEvidence: {
            kind: 'observed',
            identities: [{ field: 'tag_uid', literal: '04AA1122334455' }],
          },
        },
      ],
      moonrakerManaged: false,
      explicitSpoolId: null,
    })
  }
  return {
    provider,
    offers,
    socket,
    observe,
    setTime: (value: number) => {
      time = value
    },
    close: async () => {
      offers.close()
      provider.close()
      await provider.done
      expect(vi.getTimerCount()).toBe(0)
    },
  }
}

test('complete immutable provider rows preserve a duplicate hidden by a trimmed display clone', async () => {
  const f = await fixture(true)
  try {
    const display = f.provider.snapshot()
    display.inventory!.items.splice(1)
    expect(display.qualification.kind).toBe('observed-exhaustive')
    expect(
      f.provider.consumeCurrent(config, ({ inventory, qualification }) => {
        expect(inventory.items).toHaveLength(10)
        expect(Object.isFrozen(inventory.items)).toBe(true)
        expect(Object.isFrozen(inventory.items[0]!.extra)).toBe(true)
        expect(() =>
          Reflect.set(inventory.items[0]!.extra, 'tag', 'FFFFFFFF'),
        ).not.toThrow()
        expect(inventory.items[0]!.extra.tag).toBe('04AA1122334455')
        expect(qualification.farmId).toBe(config.farmId)
        return inventory.items.length
      }),
    ).toBe(10)
    f.observe()
    expect(f.offers.snapshot()).toEqual([])
    expect(
      f.provider.consumeCurrent(
        { ...config, serviceId: config.farmId },
        () => true,
      ),
    ).toBeNull()
  } finally {
    await f.close()
  }
})

test.each(['invalidate', 'stale', 'replace', 'close'] as const)(
  'discards async consumption after %s',
  async (change) => {
    const f = await fixture()
    try {
      let finish!: () => void
      const waiting = new Promise<void>((resolve) => {
        finish = resolve
      })
      const result = f.provider.consumeCurrent(config, async () => {
        await waiting
        return 'advisory'
      })
      if (change === 'invalidate') f.socket.emit('message', event, false)
      if (change === 'stale') f.setTime(30_100)
      if (change === 'close') f.provider.close()
      if (change === 'replace') {
        f.socket.emit('message', event, false)
        f.setTime(1100)
        await vi.advanceTimersByTimeAsync(1000)
      }
      finish()
      expect(await result).toBeNull()
      if (change !== 'replace')
        expect(f.provider.consumeCurrent(config, () => true)).toBeNull()
    } finally {
      await f.close()
    }
  },
)

test('production preparation consumes current provider rows and retires old source callbacks', async () => {
  const f = await fixture()
  try {
    f.observe()
    expect(f.offers.snapshot()).toHaveLength(1)
    const old = f.offers.callbacks()
    const next = f.offers.replace({ source: f.provider, assignmentRefs: [ref] })
    f.observe(old)
    old.inventoryChanged()
    expect(f.offers.snapshot()).toEqual([])
    f.observe(next)
    expect(f.offers.snapshot()).toHaveLength(1)
    f.socket.emit('message', event, false)
    expect(f.offers.snapshot()).toEqual([])
    f.provider.close()
    expect(f.offers.snapshot()).toEqual([])
  } finally {
    await f.close()
  }
})
