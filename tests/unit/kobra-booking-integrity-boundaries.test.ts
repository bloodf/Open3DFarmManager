import { describe, expect, test, vi } from 'vitest'
import {
  bookKobraXUsage,
  createKobraXBookingLedger,
  createSpoolmanUseClient,
} from '../../packages/connector/src/kobra-x/booking.ts'
import type { KobraXJobUsage } from '../../packages/connector/src/kobra-x/usage.ts'
import type { SpoolmanSnapshot } from '../../packages/connector/src/runtime/spoolman-provider.ts'

const farmId = '00000000-0000-4000-8000-000000000001'
const serviceId = '00000000-0000-4000-8000-000000000002'
const origin = 'http://spoolman.local'

function spool(id: number, remaining: number | null, archived = false) {
  return {
    id,
    filament: {
      id,
      name: 'PLA',
      material: 'PLA',
      vendor: null,
      density: null,
      diameter: null,
      weight: null,
      spool_weight: null,
      color_hex: null,
      extra: {},
    },
    initial_weight: null,
    spool_weight: null,
    used_weight: null,
    remaining_weight: remaining,
    location: null,
    lot_nr: null,
    archived,
    extra: {},
  }
}

function observed(items: ReturnType<typeof spool>[]): SpoolmanSnapshot {
  return {
    kind: 'observed',
    ageMs: 0,
    inventory: {
      farmId,
      serviceId,
      observedFrom: 1,
      observedThrough: 1,
      items,
    },
  }
}

function usage(
  jobKey: string,
  slots: { slot: number; grams: number }[],
): KobraXJobUsage {
  return { jobKey, outcome: 'completed', endedAt: 1_000, slots }
}

type RecordedCall = {
  url: string
  init: RequestInit
}

/** In-process transport. No Spoolman service is contacted. */
function fakeFetch(
  handler: (call: RecordedCall) => Response | Promise<Response>,
) {
  const calls: RecordedCall[] = []
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} }
    calls.push(call)
    return handler(call)
  }) as unknown as typeof globalThis.fetch
  return { fetch, calls }
}

function sentGrams(call: RecordedCall): unknown {
  return JSON.parse(String(call.init.body)).use_weight
}

describe('createKobraXBookingLedger', () => {
  test('records a booking per job and slot', () => {
    const ledger = createKobraXBookingLedger()
    expect(ledger.has('job-1', 1)).toBe(false)
    ledger.add('job-1', 1)
    expect(ledger.has('job-1', 1)).toBe(true)
  })

  test('keeps slots and jobs isolated from each other', () => {
    const ledger = createKobraXBookingLedger()
    ledger.add('job-1', 1)
    expect(ledger.has('job-1', 2)).toBe(false)
    expect(ledger.has('job-2', 1)).toBe(false)
    ledger.add('job-2', 1)
    expect(ledger.has('job-1', 1)).toBe(true)
    expect(ledger.has('job-2', 1)).toBe(true)
  })
})

describe('createSpoolmanUseClient', () => {
  test('books the grams on the mapped spool', async () => {
    const transport = fakeFetch(() => new Response('{}', { status: 200 }))
    const use = createSpoolmanUseClient({ origin, fetch: transport.fetch })

    await expect(use(7, 12.5)).resolves.toBe(true)

    expect(transport.calls).toHaveLength(1)
    const call = transport.calls[0]!
    expect(call.url).toBe('http://spoolman.local/api/v1/spool/7/use')
    expect(call.init.method).toBe('PUT')
    expect(call.init.redirect).toBe('error')
    expect(call.init.credentials).toBe('omit')
    expect(call.init.signal).toBeInstanceOf(AbortSignal)
    expect(call.init.signal?.aborted).toBe(false)
    expect(sentGrams(call)).toBe(12.5)
    const headers = call.init.headers as Record<string, string>
    expect(headers.accept).toBe('application/json')
    expect(headers['content-type']).toBe('application/json')
  })

  test('refuses a nonfinite gram amount without contacting Spoolman', async () => {
    const transport = fakeFetch(() => new Response('{}', { status: 200 }))
    const use = createSpoolmanUseClient({ origin, fetch: transport.fetch })

    for (const grams of [
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NaN,
    ]) {
      await expect(use(7, grams)).resolves.toBe(false)
    }
    expect(transport.calls).toHaveLength(0)
  })

  test('refuses a nonpositive gram amount without contacting Spoolman', async () => {
    const transport = fakeFetch(() => new Response('{}', { status: 200 }))
    const use = createSpoolmanUseClient({ origin, fetch: transport.fetch })

    for (const grams of [0, -0, -5]) {
      await expect(use(7, grams)).resolves.toBe(false)
    }
    expect(transport.calls).toHaveLength(0)
  })

  test('refuses an invalid mapped spool without contacting Spoolman', async () => {
    const transport = fakeFetch(() => new Response('{}', { status: 200 }))
    const use = createSpoolmanUseClient({ origin, fetch: transport.fetch })

    for (const spoolId of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      await expect(use(spoolId, 10)).resolves.toBe(false)
    }
    expect(transport.calls).toHaveLength(0)
  })

  test('reports a non-200 answer as a failure', async () => {
    for (const status of [404, 409, 500]) {
      const transport = fakeFetch(() => new Response('{}', { status }))
      const use = createSpoolmanUseClient({ origin, fetch: transport.fetch })

      await expect(use(7, 10)).resolves.toBe(false)
      expect(transport.calls).toHaveLength(1)
    }
  })

  test('never repeats an uncertain write', async () => {
    const transport = fakeFetch(() => {
      throw new Error('connection reset')
    })
    const use = createSpoolmanUseClient({ origin, fetch: transport.fetch })

    await expect(use(7, 10)).resolves.toBe(false)
    // The write may or may not have landed; it is never sent a second time.
    expect(transport.calls).toHaveLength(1)
  })

  test('refuses a redirect instead of following it', async () => {
    const transport = fakeFetch(() => new Response('{}', { status: 302 }))
    const use = createSpoolmanUseClient({ origin, fetch: transport.fetch })

    await expect(use(7, 10)).resolves.toBe(false)
    expect(transport.calls).toHaveLength(1)
    expect(transport.calls[0]!.init.redirect).toBe('error')
  })

  test('cancels the answer body instead of leaving it open', async () => {
    let cancelled = 0
    const transport = fakeFetch(
      () =>
        ({
          status: 200,
          body: {
            cancel: async () => {
              cancelled += 1
            },
          },
        }) as unknown as Response,
    )
    const use = createSpoolmanUseClient({ origin, fetch: transport.fetch })

    await expect(use(7, 10)).resolves.toBe(true)
    expect(cancelled).toBe(1)
  })

  test('keeps a rejected body cancellation from failing the booking', async () => {
    const transport = fakeFetch(
      () =>
        ({
          status: 200,
          body: {
            cancel: async () => {
              throw new Error('already closed')
            },
          },
        }) as unknown as Response,
    )
    const use = createSpoolmanUseClient({ origin, fetch: transport.fetch })

    await expect(use(7, 10)).resolves.toBe(true)
  })

  test('aborts the write when the timeout expires', async () => {
    const transport = fakeFetch(
      (call) =>
        new Promise<Response>((_resolve, reject) => {
          call.init.signal?.addEventListener(
            'abort',
            () => reject(new Error('aborted')),
            { once: true },
          )
        }),
    )
    const use = createSpoolmanUseClient({
      origin,
      timeoutMs: 25,
      fetch: transport.fetch,
    })

    await expect(use(7, 10)).resolves.toBe(false)
    expect(transport.calls).toHaveLength(1)
  })

  test('refuses an origin that is not a canonical Spoolman origin', () => {
    const transport = fakeFetch(() => new Response('{}', { status: 200 }))
    for (const bad of [
      'http://spoolman.local/api',
      'http://spoolman.local/',
      'http://user:secret@spoolman.local',
      'ftp://spoolman.local',
      'not a url',
    ]) {
      expect(() =>
        createSpoolmanUseClient({ origin: bad, fetch: transport.fetch }),
      ).toThrow()
    }
    expect(transport.calls).toHaveLength(0)
  })
})

describe('bookKobraXUsage', () => {
  test('books a mapped slot and records it in the ledger', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async () => true)

    const results = await bookKobraXUsage({
      usage: usage('job-1', [{ slot: 1, grams: 12.5 }]),
      slotSpools: { 1: 7 },
      snapshot: observed([spool(7, 500)]),
      use,
      ledger,
    })

    expect(results).toEqual([
      { slot: 1, spoolId: 7, grams: 12.5, kind: 'booked' },
    ])
    expect(use).toHaveBeenCalledTimes(1)
    expect(use).toHaveBeenCalledWith(7, 12.5)
    expect(ledger.has('job-1', 1)).toBe(true)
  })

  test('skips a slot with no mapped spool', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async () => true)

    const results = await bookKobraXUsage({
      usage: usage('job-1', [{ slot: 3, grams: 10 }]),
      slotSpools: { 1: 7 },
      snapshot: observed([spool(7, 500)]),
      use,
      ledger,
    })

    expect(results).toEqual([{ slot: 3, kind: 'skipped', reason: 'no-spool' }])
    expect(use).not.toHaveBeenCalled()
  })

  test('skips every slot while the inventory is unavailable', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async () => true)

    const results = await bookKobraXUsage({
      usage: usage('job-1', [{ slot: 1, grams: 10 }]),
      slotSpools: { 1: 7 },
      snapshot: { kind: 'unavailable', inventory: null, ageMs: null },
      use,
      ledger,
    })

    expect(results).toEqual([
      { slot: 1, kind: 'skipped', reason: 'inventory-unavailable' },
    ])
    expect(use).not.toHaveBeenCalled()
  })

  test('skips every slot while the inventory is stale', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async () => true)

    const results = await bookKobraXUsage({
      usage: usage('job-1', [{ slot: 1, grams: 10 }]),
      slotSpools: { 1: 7 },
      snapshot: {
        kind: 'stale',
        inventory: observed([spool(7, 500)]).inventory,
        ageMs: 900_000,
      },
      use,
      ledger,
    })

    expect(results).toEqual([
      { slot: 1, kind: 'skipped', reason: 'inventory-unavailable' },
    ])
    expect(use).not.toHaveBeenCalled()
  })

  test('skips every slot when an observed snapshot carries no inventory', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async () => true)

    const results = await bookKobraXUsage({
      usage: usage('job-1', [{ slot: 1, grams: 10 }]),
      slotSpools: { 1: 7 },
      snapshot: { kind: 'observed', inventory: null, ageMs: 0 },
      use,
      ledger,
    })

    expect(results).toEqual([
      { slot: 1, kind: 'skipped', reason: 'inventory-unavailable' },
    ])
    expect(use).not.toHaveBeenCalled()
  })

  test('skips a mapped spool that the inventory does not show', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async () => true)

    const results = await bookKobraXUsage({
      usage: usage('job-1', [{ slot: 1, grams: 10 }]),
      slotSpools: { 1: 99 },
      snapshot: observed([spool(7, 500)]),
      use,
      ledger,
    })

    expect(results).toEqual([
      { slot: 1, kind: 'skipped', reason: 'spool-not-found' },
    ])
    expect(use).not.toHaveBeenCalled()
  })

  test('refuses an invalid mapped spool', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async () => true)

    const results = await bookKobraXUsage({
      usage: usage('job-1', [
        { slot: 1, grams: 10 },
        { slot: 2, grams: 10 },
        { slot: 3, grams: 10 },
      ]),
      slotSpools: { 1: 0, 2: -3, 3: 1.5 },
      snapshot: observed([spool(7, 500)]),
      use,
      ledger,
    })

    expect(results).toEqual([
      { slot: 1, kind: 'skipped', reason: 'spool-not-found' },
      { slot: 2, kind: 'skipped', reason: 'spool-not-found' },
      { slot: 3, kind: 'skipped', reason: 'spool-not-found' },
    ])
    expect(use).not.toHaveBeenCalled()
  })

  test('refuses to book more than the spool holds', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async () => true)

    const results = await bookKobraXUsage({
      usage: usage('job-1', [{ slot: 1, grams: 120 }]),
      slotSpools: { 1: 7 },
      snapshot: observed([spool(7, 100)]),
      use,
      ledger,
    })

    expect(results).toEqual([
      { slot: 1, kind: 'skipped', reason: 'exceeds-remaining' },
    ])
    expect(use).not.toHaveBeenCalled()
  })

  test('books exactly the amount the spool still holds', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async () => true)

    const results = await bookKobraXUsage({
      usage: usage('job-1', [{ slot: 1, grams: 100 }]),
      slotSpools: { 1: 7 },
      snapshot: observed([spool(7, 100)]),
      use,
      ledger,
    })

    expect(results).toEqual([
      { slot: 1, spoolId: 7, grams: 100, kind: 'booked' },
    ])
    expect(use).toHaveBeenCalledWith(7, 100)
  })

  test('books a slot whose remaining amount is unknown', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async () => true)

    const results = await bookKobraXUsage({
      usage: usage('job-1', [{ slot: 1, grams: 10 }]),
      slotSpools: { 1: 7 },
      snapshot: observed([spool(7, null)]),
      use,
      ledger,
    })

    expect(results).toEqual([
      { slot: 1, spoolId: 7, grams: 10, kind: 'booked' },
    ])
  })

  test('never books the same job slot twice', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async () => true)
    const input = {
      usage: usage('job-1', [{ slot: 1, grams: 12.5 }]),
      slotSpools: { 1: 7 },
      snapshot: observed([spool(7, 500)]),
      use,
      ledger,
    }

    const first = await bookKobraXUsage(input)
    const second = await bookKobraXUsage(input)

    expect(first).toEqual([
      { slot: 1, spoolId: 7, grams: 12.5, kind: 'booked' },
    ])
    expect(second).toEqual([
      { slot: 1, kind: 'skipped', reason: 'already-booked' },
    ])
    expect(use).toHaveBeenCalledTimes(1)
  })

  test('books a duplicated slot only once inside one usage', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async () => true)

    const results = await bookKobraXUsage({
      usage: usage('job-1', [
        { slot: 1, grams: 10 },
        { slot: 1, grams: 10 },
      ]),
      slotSpools: { 1: 7 },
      snapshot: observed([spool(7, 500)]),
      use,
      ledger,
    })

    expect(results).toEqual([
      { slot: 1, spoolId: 7, grams: 10, kind: 'booked' },
      { slot: 1, kind: 'skipped', reason: 'already-booked' },
    ])
    expect(use).toHaveBeenCalledTimes(1)
  })

  test('reports a partial failure and keeps the successful booking', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async (spoolId: number) => spoolId === 7)
    const input = {
      usage: usage('job-1', [
        { slot: 1, grams: 10 },
        { slot: 2, grams: 20 },
      ]),
      slotSpools: { 1: 7, 2: 8 },
      snapshot: observed([spool(7, 500), spool(8, 500)]),
      use,
      ledger,
    }

    const first = await bookKobraXUsage(input)

    expect(first).toEqual([
      { slot: 1, spoolId: 7, grams: 10, kind: 'booked' },
      { slot: 2, spoolId: 8, kind: 'failed' },
    ])
    expect(ledger.has('job-1', 1)).toBe(true)
    expect(ledger.has('job-1', 2)).toBe(false)

    const second = await bookKobraXUsage(input)

    expect(second).toEqual([
      { slot: 1, kind: 'skipped', reason: 'already-booked' },
      { slot: 2, spoolId: 8, kind: 'failed' },
    ])
    // The booked slot is never written again; the failed one is offered once
    // more by the later call.
    expect(use.mock.calls).toEqual([
      [7, 10],
      [8, 20],
      [8, 20],
    ])
  })

  test('never repeats a failed write inside one call', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async () => false)

    const results = await bookKobraXUsage({
      usage: usage('job-1', [{ slot: 1, grams: 10 }]),
      slotSpools: { 1: 7 },
      snapshot: observed([spool(7, 500)]),
      use,
      ledger,
    })

    expect(results).toEqual([{ slot: 1, spoolId: 7, kind: 'failed' }])
    expect(use).toHaveBeenCalledTimes(1)
    expect(ledger.has('job-1', 1)).toBe(false)
  })

  test('refuses a nonfinite gram amount before any write', async () => {
    const ledger = createKobraXBookingLedger()
    const transport = fakeFetch(() => new Response('{}', { status: 200 }))
    const use = createSpoolmanUseClient({ origin, fetch: transport.fetch })

    const results = await bookKobraXUsage({
      usage: usage('job-1', [{ slot: 1, grams: Number.POSITIVE_INFINITY }]),
      slotSpools: { 1: 7 },
      snapshot: observed([spool(7, null)]),
      use,
      ledger,
    })

    expect(results).toEqual([{ slot: 1, spoolId: 7, kind: 'failed' }])
    expect(transport.calls).toHaveLength(0)
    expect(ledger.has('job-1', 1)).toBe(false)
  })

  test('keeps one result per usage slot in the usage order', async () => {
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async (spoolId: number) => spoolId === 8)

    const results = await bookKobraXUsage({
      usage: usage('job-1', [
        { slot: 1, grams: 10 },
        { slot: 2, grams: 20 },
        { slot: 3, grams: 30 },
      ]),
      slotSpools: { 1: 7, 2: 8, 3: 9 },
      snapshot: observed([spool(7, 500), spool(8, 500)]),
      use,
      ledger,
    })

    expect(results).toEqual([
      { slot: 1, spoolId: 7, kind: 'failed' },
      { slot: 2, spoolId: 8, grams: 20, kind: 'booked' },
      { slot: 3, kind: 'skipped', reason: 'spool-not-found' },
    ])
  })

  test('books each slot against the snapshot even when two slots share one spool', async () => {
    // Current contract: the remaining guard compares every slot on its own
    // against the snapshot it holds, so an operator mapping two slots to one
    // spool books both. Pinned here so a cumulative guard would be explicit.
    const ledger = createKobraXBookingLedger()
    const use = vi.fn(async () => true)

    const results = await bookKobraXUsage({
      usage: usage('job-1', [
        { slot: 1, grams: 60 },
        { slot: 2, grams: 60 },
      ]),
      slotSpools: { 1: 7, 2: 7 },
      snapshot: observed([spool(7, 100)]),
      use,
      ledger,
    })

    expect(results).toEqual([
      { slot: 1, spoolId: 7, grams: 60, kind: 'booked' },
      { slot: 2, spoolId: 7, grams: 60, kind: 'booked' },
    ])
    expect(use).toHaveBeenCalledTimes(2)
  })
})
