// SPDX-License-Identifier: AGPL-3.0-or-later
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('ws', () => ({
  default: class extends EventEmitter {
    terminate() {}
    ping() {}
  },
}))
import { createSpoolmanProvider } from '../../packages/connector/src/runtime/spoolman-provider.ts'
import {
  createRfidOfferProvider,
  type RfidMaterialObservation,
} from '../../packages/connector/src/runtime/rfid-offer-provider.ts'
import { summarizeSpoolman } from '../../packages/connector/src/runtime/spool-inventory.ts'

type Socket = NonNullable<
  NonNullable<
    Parameters<typeof createSpoolmanProvider>[0]['transport']
  >['socket']
>
const { default: WebSocket } = await vi.importMock<{
  default: new (url: string) => ReturnType<Socket>
}>('ws')
const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const ref = { assignmentId: A, agentId: A, printerKey: 'printer' }
const rows = () =>
  Array.from({ length: 9 }, (_, i) => ({
    id: i + 1,
    archived: false,
    remaining_weight: 250,
    location: null,
    extra: {
      tag: JSON.stringify(i === 8 ? '04AA9988776655' : `0411223344550${i + 1}`),
    },
    filament: {
      id: 1,
      name: `Azul ${i + 1}`,
      material: 'PLA',
      color_hex: '336699',
      extra: {},
    },
  }))
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
})
async function fixture(inventory = rows(), observedFromAge = 0) {
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
  const abort = new AbortController()
  const socket = new WebSocket('ws://unused')
  const fetcher = vi.fn<typeof fetch>().mockImplementation(
    async () =>
      new Response(JSON.stringify(inventory), {
        headers: { 'content-type': 'application/json' },
      }),
  )
  const actual = createSpoolmanProvider({
    config: {
      origin: 'http://spoolman.local:8000',
      farmId: A,
      serviceId: A,
      limit: 200,
    },
    signal: abort.signal,
    transport: { fetch: fetcher, socket: () => socket, now: () => Date.now() },
  })
  cleanups.push(async () => {
    abort.abort()
    await actual.done
  })
  socket.emit('open')
  await vi.advanceTimersByTimeAsync(0)
  const source = {
    snapshot: vi.fn(() => {
      const value = actual.snapshot()
      return observedFromAge && value.inventory
        ? {
            ...value,
            qualification: value.qualification,
            inventory: {
              ...value.inventory,
              observedFrom: value.inventory.observedFrom - observedFromAge,
            },
          }
        : value
    }),
  }
  const cancel = new AbortController()
  const invalidate = vi.fn()
  const provider = createRfidOfferProvider({
    farmId: A,
    serviceId: A,
    source,
    assignmentRefs: [ref],
    signal: cancel.signal,
    nowMono: () => Date.now(),
    onInvalidate: invalidate,
  })
  cleanups.push(() => provider.close())
  const callbacks = provider.callbacks()
  const observation = (
    change: Partial<RfidMaterialObservation> = {},
  ): RfidMaterialObservation => ({
    ref,
    epoch: 1,
    observedAt: Date.now(),
    observedAtMonoMs: Date.now(),
    printerValidUntilMonoMs: Date.now() + 5000,
    moonrakerManaged: false,
    explicitSpoolId: null,
    materials: [
      {
        slot: 'ams:0:1',
        rfidEvidence: {
          kind: 'observed',
          identities: [{ field: 'tag_uid', literal: '04AA9988776655' }],
        },
      },
    ],
    ...change,
  })
  callbacks.observe(observation())
  return {
    actual,
    source,
    provider,
    callbacks,
    observation,
    inventory,
    socket,
    cancel,
    invalidate,
    fetcher,
  }
}
it('uses all nine actual rows and the unchanged eight-row summary, caching same identity', async () => {
  const f = await fixture()
  expect(
    summarizeSpoolman(f.actual.snapshot())?.spools.map((row) => row.spoolId),
  ).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  const first = f.provider.snapshot()[0]!
  expect(first.row).toEqual({
    spoolId: 9,
    name: 'Azul 9',
    material: 'PLA',
    colorHex: '336699',
    remainingGrams: 250,
    location: null,
    archived: false,
  })
  expect(first.result).toMatchObject({
    scope: { farmId: A, ...ref },
    spoolId: 9,
    serviceId: A,
    slot: 'ams:0:1',
    evidence: [
      {
        field: 'tag_uid',
        literal: '04AA9988776655',
        canonical: ['04AA9988776655'],
      },
    ],
  })
  expect(first.offerId).toMatch(/^[0-9a-f-]{36}$/)
  for (let i = 0; i < 20; i++)
    expect(f.provider.snapshot()[0]?.offerId).toBe(first.offerId)
  expect(f.source.snapshot).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(4000)
  f.callbacks.observe(f.observation())
  expect(f.provider.snapshot()[0]?.offerId).toBe(first.offerId)
  expect(f.provider.snapshot()[0]?.result.observedAt).toBe(Date.now())
  await vi.advanceTimersByTimeAsync(1000)
  expect(f.provider.snapshot()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(4000)
  expect(f.provider.snapshot()).toEqual([])
  expect(f.invalidate).toHaveBeenCalled()
  expect(f.source.snapshot).toHaveBeenCalledTimes(1)
})
it('refuses a hidden tenth-row conflict without partial uniqueness', async () => {
  const inventory = rows()
  inventory.push({ ...inventory[8]!, id: 10 })
  const f = await fixture(inventory)
  expect(f.provider.snapshot()).toEqual([])
})
it('revokes on actual source invalidation and refresh even for identical rows', async () => {
  const f = await fixture()
  const first = f.provider.snapshot()[0]!.offerId
  f.socket.emit(
    'message',
    Buffer.from(
      JSON.stringify({
        type: 'updated',
        resource: 'spool',
        date: 'now',
        payload: {},
      }),
    ),
    false,
  )
  f.callbacks.inventoryChanged()
  expect(f.provider.snapshot()).toEqual([])
  for (let i = 0; i < 3; i++) {
    f.socket.emit('pong')
    await vi.advanceTimersByTimeAsync(5000)
  }
  f.callbacks.inventoryChanged()
  f.callbacks.observe(f.observation())
  expect(f.provider.snapshot()[0]?.offerId).not.toBe(first)
  expect(f.provider.snapshot()).toHaveLength(1)
})
it('makes replaced-source/session callbacks inert and cancels on abort', async () => {
  const f = await fixture()
  const first = f.provider.snapshot()[0]!.offerId
  const next = f.provider.replace({
    source: { snapshot: () => f.actual.snapshot() },
    assignmentRefs: [ref],
  })
  f.callbacks.observe(f.observation())
  expect(f.provider.snapshot()).toEqual([])
  next.observe(f.observation())
  const second = f.provider.snapshot()[0]!.offerId
  expect(second).not.toBe(first)
  f.callbacks.invalidate(A, 100)
  f.callbacks.inventoryChanged()
  expect(f.provider.snapshot()[0]?.offerId).toBe(second)
  f.cancel.abort()
  next.observe(f.observation())
  expect(f.provider.snapshot()).toEqual([])
})
it('rejects stale provider callbacks at use, epochs, foreign refs, unavailable raw data and ownership', async () => {
  const f = await fixture()
  f.callbacks.invalidate(A, 1)
  f.callbacks.observe(f.observation())
  expect(f.provider.snapshot()).toEqual([])
  f.callbacks.observe(f.observation({ epoch: 2, ref: { ...ref, agentId: B } }))
  expect(f.provider.snapshot()).toEqual([])
  f.callbacks.observe(f.observation({ epoch: 2, moonrakerManaged: true }))
  expect(f.provider.snapshot()).toEqual([])
  f.callbacks.observe(
    f.observation({
      epoch: 2,
      materials: [
        {
          slot: 'ams:0:1',
          rfidEvidence: { kind: 'unavailable', reason: 'oversized' },
        },
      ],
    }),
  )
  expect(f.provider.snapshot()).toEqual([])
  f.callbacks.observe(f.observation({ epoch: 2 }))
  expect(f.provider.snapshot()).toHaveLength(1)
  f.actual.close()
  expect(f.provider.snapshot()).toEqual([])
})
it('does not extend the actual inventory traversal deadline with material heartbeats', async () => {
  const f = await fixture(rows(), 10_000)
  // Hold the next traversal pending without replacing the last complete observation.
  f.fetcher.mockImplementation(
    (_url, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener(
          'abort',
          () => reject(Error('aborted')),
          { once: true },
        )
      }),
  )
  for (let i = 0; i < 4; i++) {
    f.socket.emit('pong')
    await vi.advanceTimersByTimeAsync(4999)
    f.callbacks.observe(f.observation())
  }
  expect(f.provider.snapshot()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(4)
  expect(f.provider.snapshot()).toEqual([])
})

it('changes identity on literal/provenance/explicit ID changes and never rebinds a retained proposal', async () => {
  const f = await fixture()
  const original = f.provider.snapshot()[0]!
  f.callbacks.observe(
    f.observation({
      materials: [
        {
          slot: 'ams:0:1',
          rfidEvidence: {
            kind: 'observed',
            identities: [
              {
                field: 'CARD_UID',
                literal: [4, 170, 153, 136, 119, 102, 85],
                physicalHead: 0,
              },
            ],
          },
        },
      ],
    }),
  )
  const second = f.provider.snapshot()[0]!
  expect(second.offerId).not.toBe(original.offerId)
  expect(second.row.spoolId).toBe(9)
  f.callbacks.observe(
    f.observation({
      materials: [
        {
          slot: 'ams:0:1',
          rfidEvidence: {
            kind: 'observed',
            identities: [
              {
                field: 'CARD_UID',
                literal: [4, 170, 153, 136, 119, 102, 85],
                physicalHead: 1,
              },
            ],
          },
        },
      ],
    }),
  )
  expect(f.provider.snapshot()[0]?.offerId).not.toBe(second.offerId)
  f.callbacks.observe(f.observation({ explicitSpoolId: 8 }))
  expect(f.provider.snapshot()).toEqual([])
  f.callbacks.observe(f.observation())
  expect(f.provider.snapshot()[0]?.offerId).not.toBe(original.offerId)
  expect(original.result.observedAt).toBe(1_800_000_000_000)
})
it('refuses unavailable qualification and foreign inventory scope', async () => {
  const f = await fixture()
  expect(f.provider.snapshot()).toHaveLength(1)
  const snapshot = f.actual.snapshot()
  f.provider
    .replace({
      source: {
        snapshot: () => ({
          ...snapshot,
          qualification: snapshot.qualification,
          inventory: snapshot.inventory && { ...snapshot.inventory, farmId: B },
        }),
      },
      assignmentRefs: [ref],
    })
    .observe(f.observation())
  expect(f.provider.snapshot()).toEqual([])
  f.provider
    .replace({
      source: {
        snapshot: () => ({
          ...snapshot,
          qualification: { kind: 'unavailable' },
        }),
      },
      assignmentRefs: [ref],
    })
    .observe(f.observation())
  expect(f.provider.snapshot()).toEqual([])
})
it('rejects actual duplicate-ID traversal without offering a retained prefix', async () => {
  const inventory = rows()
  inventory.push({ ...inventory[8]! })
  const f = await fixture(inventory)
  expect(f.actual.snapshot().qualification.kind).toBe('unavailable')
  expect(f.provider.snapshot()).toEqual([])
})

it('refuses an archived actual matching row', async () => {
  const inventory = rows()
  inventory[8]!.archived = true
  const f = await fixture(inventory)
  expect(f.actual.snapshot().qualification.kind).toBe('observed-exhaustive')
  expect(f.provider.snapshot()).toEqual([])
})
