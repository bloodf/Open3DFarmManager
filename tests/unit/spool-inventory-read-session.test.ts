import { describe, expect, it, vi } from 'vitest'
import { createSpoolInventoryReadSession } from '../../packages/connector/src/spoolman/inventory-read-session.ts'
import {
  compareSpoolReadReview,
  type SpoolReadRow,
  type SpoolInventoryReadReply,
} from '../../packages/farm-protocol/src/spool-inventory-read.ts'
const id = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
const scope = {
  farmId: id,
  agentId: id,
  assignmentId: id,
  printerKey: 'printer',
  serviceId: id,
}
const row = (spoolId: number): SpoolReadRow => ({
  spoolId,
  name: `Bobina ${spoolId}`,
  material: 'PLA',
  colorHex: null,
  remainingGrams: -2,
  location: null,
  archived: false,
})
function fixture() {
  let wall = 10000,
    mono = 0
  const initial = {
    ...scope,
    sessionIdentity: 'peer',
    viewGeneration: 1,
    providerIdentity: {},
  }
  let context: typeof initial | null = initial
  let observation = {
    observedFrom: 9000,
    observedTo: 9500,
    items: Array.from({ length: 9 }, (_, i) => row(i + 1)),
  }
  const lookup = vi.fn(() => observation)
  const project = vi.fn((value: ReturnType<typeof row>) => value)
  const session = createSpoolInventoryReadSession({
    context: initial,
    currentContext: () => context,
    observation: lookup,
    project,
    clock: { wall: () => wall, monotonic: () => mono },
  })
  const request = (extra: object = {}) =>
    JSON.stringify({
      v: 1,
      t: 'spool.read',
      requestId: id,
      ...scope,
      kind: 'page',
      search: '',
      cursor: null,
      limit: 2,
      ...extra,
    })
  return {
    session,
    request,
    lookup,
    project,
    initial,
    setContext: (value: typeof context) => {
      context = value
    },
    setObservation: (value: typeof observation) => {
      observation = value
    },
    observation,
    advance: (ms: number) => {
      wall += ms
      mono += ms
    },
    monotonic: (value: number) => {
      mono = value
    },
  }
}
describe('unmounted local inventory selector', () => {
  it('paginates all nine IDs beyond the eight-row status and searches locally', async () => {
    const f = fixture()
    let cursor: string | null = null
    const pages: number[][] = []
    do {
      const result: SpoolInventoryReadReply['result'] = (
        await f.session.read(f.request({ cursor }))
      ).result
      expect(result.kind).toBe('page')
      if (result.kind !== 'page') throw Error('page expected')
      pages.push(result.rows.map((row) => row.spoolId))
      cursor = result.nextCursor
    } while (cursor)
    expect(pages).toEqual([[1, 2], [3, 4], [5, 6], [7, 8], [9]])
    expect(f.lookup).toHaveBeenCalledTimes(1)
    expect((await f.session.read(f.request({ search: '9' }))).result).toEqual({
      kind: 'page',
      observedFrom: 9000,
      observedTo: 9500,
      rows: [row(9)],
      nextCursor: null,
    })
    expect((await f.session.read(f.request({ search: '.*' }))).result).toEqual({
      kind: 'page',
      observedFrom: 9000,
      observedTo: 9500,
      rows: [],
      nextCursor: null,
    })
    f.session.close()
  })
  it('freezes browse rows but uses a fresh current observation after five seconds', async () => {
    const f = fixture()
    const first = (await f.session.read(f.request())).result
    if (first.kind !== 'page') throw Error('page expected')
    f.advance(5000)
    f.setObservation({
      ...f.observation,
      observedFrom: 14000,
      observedTo: 14500,
      items: [{ ...row(9), name: 'Alterada' }],
    })
    const page = (await f.session.read(f.request({ cursor: first.nextCursor })))
      .result
    expect(page.kind === 'page' && page.rows.map((row) => row.spoolId)).toEqual(
      [3, 4],
    )
    const current = (
      await f.session.read(
        f.request({
          kind: 'row',
          spoolId: 9,
          search: undefined,
          cursor: undefined,
          limit: undefined,
        }),
      )
    ).result
    expect(
      current.kind === 'row' && compareSpoolReadReview(row(9), current.row),
    ).toBe('changed')
    f.session.close()
  })
  it('rejects every scope change before observation or projection lookup', async () => {
    for (const key of [
      'farmId',
      'agentId',
      'assignmentId',
      'printerKey',
      'serviceId',
    ] as const) {
      const f = fixture()
      expect(
        (
          await f.session.read(
            f.request({ [key]: key === 'printerKey' ? 'other' : other }),
          )
        ).result,
      ).toEqual({
        kind: 'error',
        reason: key === 'serviceId' ? 'service-changed' : 'scope-changed',
      })
      expect(f.lookup).not.toHaveBeenCalled()
      expect(f.project).not.toHaveBeenCalled()
      f.setContext({
        ...f.initial,
        [key]: key === 'printerKey' ? 'other' : other,
      })
      expect((await f.session.read(f.request())).result.kind).toBe('error')
      expect(f.lookup).not.toHaveBeenCalled()
      f.session.close()
    }
    for (const change of [
      { sessionIdentity: 'new' },
      { viewGeneration: 2 },
      { providerIdentity: {} },
    ]) {
      const f = fixture()
      f.setContext({ ...f.initial, ...change })
      expect((await f.session.read(f.request())).result.kind).toBe('error')
      expect(f.lookup).not.toHaveBeenCalled()
      f.session.close()
    }
    const f = fixture()
    f.setContext(null)
    expect((await f.session.read(f.request())).result).toEqual({
      kind: 'error',
      reason: 'scope-changed',
    })
    expect(f.lookup).not.toHaveBeenCalled()
  })
  it('binds a single-use cursor to peer, query, limit and generation', async () => {
    for (const extra of [{ search: '9' }, { limit: 1 }, {}]) {
      const f = fixture()
      const first = (await f.session.read(f.request())).result
      if (first.kind !== 'page') throw Error('page expected')
      if (!Object.keys(extra).length)
        await f.session.read(f.request({ cursor: first.nextCursor }))
      expect(
        (
          await f.session.read(
            f.request({ cursor: first.nextCursor, ...extra }),
          )
        ).result,
      ).toEqual({ kind: 'error', reason: 'invalid-cursor' })
      f.session.close()
    }
    const f = fixture(),
      g = fixture()
    const first = (await f.session.read(f.request())).result
    if (first.kind !== 'page') throw Error('page expected')
    expect(
      (await g.session.read(g.request({ cursor: first.nextCursor }))).result,
    ).toEqual({ kind: 'error', reason: 'invalid-cursor' })
    f.advance(29000)
    expect(
      (await f.session.read(f.request({ cursor: first.nextCursor }))).result,
    ).toEqual({ kind: 'error', reason: 'expired' })
    f.session.close()
    g.session.close()
  })
  it('rejects stale, future, duplicate, malformed and oversized observations', async () => {
    for (const change of [
      { observedFrom: -1 },
      { observedTo: 11000 },
      { observedFrom: 9600 },
      { items: [row(1), row(1)] },
      { items: [row(0)] },
      { items: Array.from({ length: 10001 }, (_, i) => row(i + 1)) },
    ]) {
      const f = fixture()
      f.setObservation({ ...f.observation, ...change })
      expect((await f.session.read(f.request())).result.kind).toBe('error')
      f.session.close()
    }
    const f = fixture()
    f.advance(30000)
    expect((await f.session.read(f.request())).result).toEqual({
      kind: 'error',
      reason: 'expired',
    })
    f.session.close()
  })
  it('allows one pending request, cancels and ignores late observations', async () => {
    let finish:
      | ((value: {
          observedFrom: number
          observedTo: number
          items: ReturnType<typeof row>[]
        }) => void)
      | undefined
    const f = fixture()
    const session = createSpoolInventoryReadSession({
      context: f.initial,
      currentContext: () => f.initial,
      observation: () =>
        new Promise<typeof f.observation>((resolve) => {
          finish = resolve
        }),
      project: (value: ReturnType<typeof row>) => value,
      clock: { wall: () => 10000, monotonic: () => 0 },
    })
    const controller = new AbortController()
    const pending = session.read(f.request(), controller.signal)
    expect((await session.read(f.request())).result).toEqual({
      kind: 'error',
      reason: 'busy',
    })
    controller.abort()
    expect((await pending).result).toEqual({ kind: 'error', reason: 'expired' })
    finish?.(f.observation)
    session.close()
    expect((await session.read(f.request())).result).toEqual({
      kind: 'error',
      reason: 'scope-changed',
    })
  })
  it('retains at most 10000 rows and rejects escaped projection overflow', async () => {
    const f = fixture()
    f.setObservation({
      ...f.observation,
      items: Array.from({ length: 10000 }, (_, i) => row(i + 1)),
    })
    expect(
      (await f.session.read(f.request({ search: '10000' }))).result,
    ).toEqual({
      kind: 'page',
      observedFrom: 9000,
      observedTo: 9500,
      rows: [row(10000)],
      nextCursor: null,
    })
    f.setObservation({
      ...f.observation,
      items: Array.from({ length: 10000 }, (_, i) => ({
        ...row(i + 1),
        name: '\u0001'.repeat(32),
        material: '\u0001'.repeat(16),
        location: '\u0001'.repeat(32),
      })),
    })
    expect((await f.session.read(f.request())).result).toEqual({
      kind: 'error',
      reason: 'too-large',
    })
    f.session.close()
  })
  it('fits whole escaped rows and continues a short page without skipping', async () => {
    const f = fixture()
    const context = { ...f.initial, printerKey: '\u0001'.repeat(128) }
    const items = [1, 2, 3].map((id) => ({
      ...row(id),
      name: '\u0001'.repeat(32),
      material: '\u0001'.repeat(16),
      location: '\u0001'.repeat(32),
    }))
    const session = createSpoolInventoryReadSession({
      context,
      currentContext: () => context,
      observation: () => ({ ...f.observation, items }),
      project: (value) => value,
      clock: { wall: () => 10000, monotonic: () => 0 },
    })
    let cursor: string | null = null
    const ids: number[] = []
    do {
      const reply = await session.read(
        f.request({ printerKey: context.printerKey, cursor }),
      )
      expect(
        Buffer.byteLength(JSON.stringify(reply), 'utf8'),
      ).toBeLessThanOrEqual(2048)
      if (reply.result.kind !== 'page') throw Error('page expected')
      expect(reply.result.rows).toHaveLength(1)
      ids.push(...reply.result.rows.map((row) => row.spoolId))
      cursor = reply.result.nextCursor
    } while (cursor)
    expect(ids).toEqual([1, 2, 3])
    session.close()
  })
  it('returns absence and archival state as advisory review only', async () => {
    const f = fixture()
    const request = f.request({
      kind: 'row',
      spoolId: 9,
      search: undefined,
      cursor: undefined,
      limit: undefined,
    })
    f.setObservation({ ...f.observation, items: [] })
    expect((await f.session.read(request)).result).toEqual({
      kind: 'row',
      observedFrom: 9000,
      observedTo: 9500,
      row: null,
    })
    f.setObservation({
      ...f.observation,
      items: [{ ...row(9), archived: true }],
    })
    expect((await f.session.read(request)).result).toEqual({
      kind: 'row',
      observedFrom: 9000,
      observedTo: 9500,
      row: { ...row(9), archived: true },
    })
    f.session.close()
  })
  it('ignores late responses after revocation, service or provider replacement', async () => {
    for (const change of [
      null,
      { serviceId: other },
      { providerIdentity: {} },
      { viewGeneration: 2 },
    ]) {
      const f = fixture()
      let context: typeof f.initial | null = f.initial
      let finish: ((value: typeof f.observation) => void) | undefined
      const session = createSpoolInventoryReadSession({
        context: f.initial,
        currentContext: () => context,
        observation: () =>
          new Promise<typeof f.observation>((resolve) => {
            finish = resolve
          }),
        project: (value) => value,
        clock: { wall: () => 10000, monotonic: () => 0 },
      })
      const pending = session.read(f.request())
      context = change === null ? null : { ...f.initial, ...change }
      finish?.(f.observation)
      expect((await pending).result).toEqual({
        kind: 'error',
        reason:
          change && ('serviceId' in change || 'providerIdentity' in change)
            ? 'service-changed'
            : 'scope-changed',
      })
      session.close()
    }
  })
  it('expires pending work at two seconds and releases a closed picker', async () => {
    vi.useFakeTimers()
    try {
      const f = fixture()
      const session = createSpoolInventoryReadSession({
        context: f.initial,
        currentContext: () => f.initial,
        observation: () => new Promise<null>(() => {}),
        project: (value) => value,
        clock: { wall: () => 10000, monotonic: () => 0 },
      })
      const pending = session.read(f.request())
      await vi.advanceTimersByTimeAsync(2000)
      expect((await pending).result).toEqual({
        kind: 'error',
        reason: 'expired',
      })
      const closing = session.read(f.request())
      session.close()
      expect((await closing).result).toEqual({
        kind: 'error',
        reason: 'scope-changed',
      })
    } finally {
      vi.useRealTimers()
    }
  })
  it('discards old cursors on explicit refresh and never extends the monotonic age budget', async () => {
    const f = fixture()
    const first = (await f.session.read(f.request())).result
    if (first.kind !== 'page') throw Error('page expected')
    await f.session.read(f.request({ search: '9' }))
    expect(
      (await f.session.read(f.request({ cursor: first.nextCursor }))).result,
    ).toEqual({ kind: 'error', reason: 'invalid-cursor' })
    const refreshed = (await f.session.read(f.request())).result
    if (refreshed.kind !== 'page') throw Error('page expected')
    f.monotonic(29000)
    expect(
      (await f.session.read(f.request({ cursor: refreshed.nextCursor })))
        .result,
    ).toEqual({ kind: 'error', reason: 'expired' })
    f.session.close()
  })
})
