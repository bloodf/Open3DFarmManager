import { describe, expect, it } from 'vitest'
import {
  SPOOL_READ_CAPABILITY,
  SPOOL_READ_CLIENT_DEADLINE_MS,
  SpoolInventoryReadClient,
  type SpoolReadContext,
  type SpoolReadTransport,
} from '../../apps/farm/app/utils/spool-inventory-read-client.ts'

const a = '11111111-1111-4111-8111-111111111111'
const b = '22222222-2222-4222-8222-222222222222'
const scope = {
  farmId: a,
  agentId: a,
  assignmentId: a,
  printerKey: 'printer',
  serviceId: a,
}
const row = (spoolId: number, name: string | null = null) => ({
  spoolId,
  name,
  material: 'PLA',
  colorHex: null,
  remainingGrams: -2,
  location: null,
  archived: false,
})

class FakePort implements SpoolReadTransport {
  capability = SPOOL_READ_CAPABILITY
  wires: string[] = []
  settle: Array<{ ok(): void; fail(): void }> = []
  send(wire: string) {
    this.wires.push(wire)
    return new Promise<void>((ok, fail) =>
      this.settle.push({ ok, fail: () => fail(new Error('closed')) }),
    )
  }
}

function harness() {
  const port = new FakePort()
  let context: SpoolReadContext | null = {
    scope,
    transport: port,
    transportGeneration: 1,
    localGeneration: 1,
    peer: {},
    provider: {},
    authority: { handle: {}, role: 'operator', expiresAt: 10_000 },
  }
  let now = 1_000
  let ids = 0
  const timers: Array<{ run(): void; ms: number; live: boolean }> = []
  const client = new SpoolInventoryReadClient({
    context: () => context,
    now: () => now,
    newRequestId: () =>
      `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    setTimer: (run, ms) => {
      const timer = { run, ms, live: true }
      timers.push(timer)
      return timer
    },
    clearTimer: (timer) => {
      ;(timer as { live: boolean }).live = false
    },
  })
  const sent = () => JSON.parse(port.wires.at(-1)!)
  const reply = (result: unknown, over: Record<string, unknown> = {}) =>
    JSON.stringify({
      v: 1,
      t: 'spool.read.result',
      requestId: sent().requestId,
      ...scope,
      result,
      ...over,
    })
  const page = (rows: unknown[], nextCursor: string | null = null) =>
    reply({ kind: 'page', observedFrom: 1, observedTo: 2, rows, nextCursor })
  return {
    port,
    client,
    timers,
    sent,
    reply,
    page,
    get context() {
      return context
    },
    set context(value) {
      context = value
    },
    tick: (ms: number) => (now += ms),
  }
}

async function loadPage(
  h: ReturnType<typeof harness>,
  rows = [row(1), row(2)],
) {
  const result = h.client.requestPage('pla')
  h.port.settle.at(-1)!.ok()
  await Promise.resolve()
  h.client.receive(h.page(rows, 'c'.repeat(43)), h.port)
  expect(await result).toBe('ok')
}

describe('inactive spool inventory read client', () => {
  it('emits nothing by default, when unsupported or without verified authority', async () => {
    const h = harness()
    expect(h.port.wires).toEqual([])
    h.context = null
    expect(await h.client.requestPage('')).toBe('unsupported')
    h.context = {
      ...harness().context!,
      transport: { capability: 'other', send: h.port.send.bind(h.port) },
    }
    expect(await h.client.requestPage('')).toBe('unsupported')
    for (const authority of [
      true,
      'owner',
      { handle: 'owner', role: 'owner', expiresAt: 10_000 },
      { handle: {}, role: 'viewer', expiresAt: 10_000 },
      { handle: {}, role: 'owner', expiresAt: 1_000 },
    ]) {
      h.context = {
        ...harness().context!,
        transport: h.port,
        authority,
      } as never
      expect(await h.client.requestPage('')).toBe('no-authority')
    }
    expect(h.port.wires).toEqual([])
    expect(h.timers).toEqual([])
  })

  it('sends one bounded strict page request and stores frozen rows', async () => {
    const h = harness()
    await loadPage(h)
    expect(h.port.wires).toHaveLength(1)
    expect(h.sent()).toEqual({
      v: 1,
      t: 'spool.read',
      requestId: '00000000-0000-4000-8000-000000000001',
      ...scope,
      kind: 'page',
      search: 'pla',
      cursor: null,
      limit: 2,
    })
    expect(h.timers[0]!.ms).toBe(SPOOL_READ_CLIENT_DEADLINE_MS)
    expect(h.timers[0]!.live).toBe(false)
    const rows = h.client.state.rows
    expect(rows).toEqual([row(1), row(2)])
    expect(Object.isFrozen(rows) && Object.isFrozen(rows[0])).toBe(true)
    expect(h.client.state.hasNextPage).toBe(true)
    const next = h.client.requestNextPage()
    expect(h.sent()).toMatchObject({ search: 'pla', cursor: 'c'.repeat(43) })
    h.client.receive(h.page([row(3)]), h.port)
    expect(await next).toBe('ok')
    expect(rows).toEqual([row(1), row(2)])
    expect(h.client.state.rows).toEqual([row(3)])
  })

  it('rejects invalid search and keeps one outstanding request', async () => {
    const h = harness()
    for (const search of [' x', 'a\u0000', 'x'.repeat(65)])
      expect(await h.client.requestPage(search)).toBe('invalid')
    expect(await h.client.requestNextPage()).toBe('invalid')
    expect(await h.client.requestCurrentRow()).toBe('invalid')
    const first = h.client.requestPage('')
    expect(await h.client.requestPage('x')).toBe('busy')
    expect(h.port.wires).toHaveLength(1)
    h.client.receive(h.page([]), h.port)
    expect(await first).toBe('ok')
  })

  it('drops wrong request, wrong transport, oversize, malformed and over-two-row replies', async () => {
    const h = harness()
    const pending = h.client.requestPage('')
    const other = new FakePort()
    h.client.receive(h.page([row(1)]), other)
    h.client.receive(
      h.reply(
        {
          kind: 'page',
          observedFrom: 1,
          observedTo: 2,
          rows: [],
          nextCursor: null,
        },
        { requestId: b },
      ),
      h.port,
    )
    h.client.receive(h.page([row(1), row(2), row(3)]), h.port)
    h.client.receive(`${h.page([])}${' '.repeat(2048)}`, h.port)
    h.client.receive('{"v":1', h.port)
    h.client.receive(42, h.port)
    expect(h.client.state.status).toBe('pending')
    expect(h.client.state.rows).toEqual([])
    h.client.receive(
      h.reply({ kind: 'row', observedFrom: 1, observedTo: 2, row: null }),
      h.port,
    )
    expect(await pending).toBe('invalid')
    const late = h.page([row(1)])
    h.client.receive(late, h.port)
    expect(h.client.state.rows).toEqual([])
  })

  it('clears everything on a foreign scope reply with a matching request id', async () => {
    const h = harness()
    await loadPage(h)
    const pending = h.client.requestPage('')
    h.client.receive(
      h.page([row(5)]).replace(`"serviceId":"${a}"`, `"serviceId":"${b}"`),
      h.port,
    )
    expect(await pending).toBe('reset')
    expect(h.client.state.rows).toEqual([])
  })

  it('times out once at 5 s without retry and ignores the late reply', async () => {
    const h = harness()
    await loadPage(h)
    const pending = h.client.requestPage('x')
    const late = h.page([row(9)])
    h.timers.at(-1)!.run()
    expect(await pending).toBe('timeout')
    h.client.receive(late, h.port)
    expect(h.port.wires).toHaveLength(2)
    expect(h.client.state.rows).toEqual([row(1), row(2)])
  })

  it('cancel and dispose stay local and claim no server outcome', async () => {
    const h = harness()
    const pending = h.client.requestPage('')
    h.client.cancel()
    expect(await pending).toBe('abandoned')
    expect(h.port.wires).toHaveLength(1)
    await loadPage(h)
    const again = h.client.requestPage('')
    h.client.dispose()
    expect(await again).toBe('disposed')
    expect(h.client.state.rows).toEqual([])
    h.client.receive(h.page([row(1)]), h.port)
    expect(await h.client.requestPage('')).toBe('disposed')
    expect(h.port.wires).toHaveLength(3)
  })

  it('reports send failure without retrying', async () => {
    const h = harness()
    const pending = h.client.requestPage('')
    h.port.settle[0]!.fail()
    expect(await pending).toBe('send-failed')
    expect(h.port.wires).toHaveLength(1)
  })

  const changes: Array<[string, (c: SpoolReadContext) => SpoolReadContext]> = [
    ...(['farmId', 'agentId', 'assignmentId', 'serviceId'] as const).map(
      (key): [string, (c: SpoolReadContext) => SpoolReadContext] => [
        key,
        (c) => ({ ...c, scope: { ...c.scope, [key]: b } }),
      ],
    ),
    [
      'printerKey',
      (c) => ({ ...c, scope: { ...c.scope, printerKey: 'other' } }),
    ],
    ['transport', (c) => ({ ...c, transport: new FakePort() })],
    ['transportGeneration', (c) => ({ ...c, transportGeneration: 2 })],
    ['localGeneration', (c) => ({ ...c, localGeneration: 2 })],
    ['peer', (c) => ({ ...c, peer: {} })],
    ['provider', (c) => ({ ...c, provider: {} })],
    ['handle', (c) => ({ ...c, authority: { ...c.authority, handle: {} } })],
    ['role', (c) => ({ ...c, authority: { ...c.authority, role: 'admin' } })],
    [
      'expiry',
      (c) => ({ ...c, authority: { ...c.authority, expiresAt: 20_000 } }),
    ],
    [
      'downgrade',
      (c) => ({ ...c, authority: { ...c.authority, role: 'viewer' as never } }),
    ],
    ['loss', () => null as never],
  ]

  it.each(changes)(
    'clears visible evidence and closes settled-send pending work when %s changes',
    async (_, change) => {
      const h = harness()
      await loadPage(h)
      expect(h.client.select(1)).toBe(true)
      const pending = h.client.requestPage('x')
      h.port.settle.at(-1)!.ok()
      await Promise.resolve()
      h.context = change(h.context!)
      expect(h.client.state).toMatchObject({
        status: 'reset',
        rows: [],
        search: null,
        selection: null,
        currentRow: null,
        review: null,
        hasNextPage: false,
        pendingKind: null,
      })
      expect(await pending).toBe('reset')
      expect(h.timers.at(-1)!.live).toBe(false)
      h.client.dispose()
    },
  )

  it.each(changes)(
    'does not send cached cursor or selection after %s changes',
    async (_, change) => {
      for (const action of ['next', 'row'] as const) {
        const h = harness()
        await loadPage(h)
        expect(h.client.select(1)).toBe(true)
        h.context = change(h.context!)
        const outcome =
          action === 'next'
            ? h.client.requestNextPage()
            : h.client.requestCurrentRow()
        expect(await outcome).toBe('invalid')
        expect(h.port.wires).toHaveLength(1)
        expect(h.client.state.rows).toEqual([])
        expect(h.client.state.selection).toBe(null)
        h.client.dispose()
      }
    },
  )

  it('closes pending work on explicit parent invalidation without another reply', async () => {
    const h = harness()
    await loadPage(h)
    const pending = h.client.requestPage('x')
    h.port.settle.at(-1)!.ok()
    await Promise.resolve()
    h.context = null
    h.client.synchronizeContext()
    expect(await pending).toBe('reset')
    expect(h.timers.at(-1)!.live).toBe(false)
    expect(h.client.state.rows).toEqual([])
  })

  it('rechecks expiry at the deadline and clears old rows', async () => {
    const h = harness()
    await loadPage(h)
    const pending = h.client.requestPage('x')
    h.port.settle.at(-1)!.ok()
    await Promise.resolve()
    h.tick(9_000)
    h.timers.at(-1)!.run()
    expect(await pending).toBe('reset')
    expect(h.client.state.rows).toEqual([])
    expect(h.client.state.hasNextPage).toBe(false)
  })

  it('revalidates a new explicit page before reporting busy', async () => {
    const h = harness()
    await loadPage(h)
    const pending = h.client.requestPage('x')
    h.port.settle.at(-1)!.ok()
    await Promise.resolve()
    h.context = null
    expect(await h.client.requestPage('')).toBe('unsupported')
    expect(await pending).toBe('reset')
    expect(h.client.state.rows).toEqual([])
    expect(h.port.wires).toHaveLength(2)
  })

  it.each(changes)(
    'drops pending, results and selection when %s changes during the send await',
    async (_, change) => {
      const h = harness()
      await loadPage(h)
      expect(h.client.select(1)).toBe(true)
      const pending = h.client.requestPage('x')
      h.context = change(h.context!)
      h.port.settle.at(-1)!.ok()
      expect(await pending).toBe('reset')
      expect(h.client.state).toMatchObject({
        rows: [],
        selection: null,
        pendingKind: null,
      })
    },
  )

  it.each(changes)(
    'drops a reply that arrives after %s changes',
    async (_, change) => {
      const h = harness()
      await loadPage(h)
      const pending = h.client.requestPage('x')
      const answer = h.page([row(4)])
      h.context = change(h.context!)
      h.client.receive(answer, h.port)
      expect(await pending).toBe('reset')
      expect(h.client.state.rows).toEqual([])
    },
  )

  it('treats authority expiry by time during the await as a reset', async () => {
    const h = harness()
    await loadPage(h)
    const pending = h.client.requestPage('x')
    h.tick(9_000)
    h.port.settle.at(-1)!.ok()
    expect(await pending).toBe('reset')
    expect(h.client.state.rows).toEqual([])
  })

  it('never replays a nonce after reconnect and drops the old reply', async () => {
    const h = harness()
    const pending = h.client.requestPage('')
    const stale = h.page([row(1)])
    h.context = { ...h.context!, transportGeneration: 2 }
    h.client.receive(stale, h.port)
    expect(await pending).toBe('reset')
    const next = h.client.requestPage('')
    expect(h.sent().requestId).not.toBe(JSON.parse(stale).requestId)
    h.client.receive(stale, h.port)
    expect(h.client.state.status).toBe('pending')
    h.client.cancel()
    expect(await next).toBe('abandoned')
  })

  it('compares the selected row as review evidence only', async () => {
    const h = harness()
    await loadPage(h)
    expect(h.client.select(7)).toBe(false)
    expect(h.client.select(1)).toBe(true)
    const selected = h.client.state.selection
    const current = h.client.requestCurrentRow()
    expect(h.sent()).toMatchObject({ kind: 'row', spoolId: 1 })
    h.client.receive(
      h.reply({
        kind: 'row',
        observedFrom: 1,
        observedTo: 2,
        row: row(1, 'new'),
      }),
      h.port,
    )
    expect(await current).toBe('ok')
    expect(h.client.state.review).toBe('changed')
    expect(h.client.state.selection).toBe(selected)
    expect(selected).toEqual(row(1))
    const wrong = h.client.requestCurrentRow()
    h.client.receive(
      h.reply({ kind: 'row', observedFrom: 1, observedTo: 2, row: row(2) }),
      h.port,
    )
    expect(await wrong).toBe('invalid')
    expect(Object.keys(h.client).length).toBe(0)
  })

  it('clears results on scope-changed errors and the cursor on invalid-cursor', async () => {
    const h = harness()
    await loadPage(h)
    const cursor = h.client.requestNextPage()
    h.client.receive(
      h.reply({ kind: 'error', reason: 'invalid-cursor' }),
      h.port,
    )
    expect(await cursor).toBe('error')
    expect(h.client.state).toMatchObject({
      hasNextPage: false,
      errorReason: 'invalid-cursor',
    })
    expect(h.client.state.rows).toHaveLength(2)
    const scoped = h.client.requestPage('')
    h.client.receive(
      h.reply({ kind: 'error', reason: 'service-changed' }),
      h.port,
    )
    expect(await scoped).toBe('error')
    expect(h.client.state.rows).toEqual([])
  })
})
