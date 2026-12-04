// SPDX-License-Identifier: AGPL-3.0-or-later
// Timestamp bounds of Connector→printer link health: injected clocks only.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createLinkHealthRegistry,
  createPrinterLinkHealth,
  LINK_RECONNECT_WINDOW_MS,
  LINK_RTT_WINDOW_MS,
  probePrinterLink,
} from '../../packages/connector/src/runtime/link-health.ts'

const INVALID_TIMES = [Number.NaN, Infinity, -Infinity, -1]
const WALL = 1_700_000_000_000

function link(start = 100_000) {
  const clock = { mono: start, wall: WALL }
  const health = createPrinterLinkHealth(
    'printer',
    () => clock.mono,
    () => clock.wall,
  )
  return { clock, health }
}

const untouched = {
  printerKey: 'printer',
  state: 'offline',
  lastSuccessAt: null,
  p50Ms: null,
  p95Ms: null,
  reconnects: 0,
  lastErrorCode: null,
}

test('a printer without any exchange reports offline with no timestamps', () => {
  assert.deepEqual(link().health.read(), untouched)
})

test('invalid request timestamps never mark a printer connected', () => {
  for (const invalid of INVALID_TIMES) {
    for (const [startedAt, receivedAt] of [
      [invalid, 100_000],
      [99_000, invalid],
    ] as const) {
      const { health } = link()
      health.success(startedAt, receivedAt)
      assert.deepEqual(health.read(), untouched, `${startedAt} → ${receivedAt}`)
    }
  }
})

test('an invalid success keeps the previous state and measurements', () => {
  const { clock, health } = link()
  health.success(99_980)
  health.failure('connection-reset')
  const before = health.read()
  clock.wall += 5_000
  for (const invalid of INVALID_TIMES) {
    health.success(invalid)
    health.success(99_990, invalid)
  }
  assert.deepEqual(health.read(), before)
  assert.equal(before.state, 'offline')
  assert.equal(before.p50Ms, 20)
})

test('a receipt time ahead of the monotonic clock is not evidence', () => {
  const { clock, health } = link()
  health.success(100_000, 100_001)
  assert.deepEqual(health.read(), untouched)
  clock.mono += LINK_RTT_WINDOW_MS * 10
  assert.deepEqual(health.read(), untouched)

  health.success(clock.mono, clock.mono)
  assert.equal(health.read().state, 'connected')
})

test('a request start after its receipt clamps the round trip to zero', () => {
  const { health } = link()
  health.success(100_500)
  assert.equal(health.read().p50Ms, 0)
  assert.equal(health.read().p95Ms, 0)
})

test('round trips expire at exactly 60 s without refreshing the last success', () => {
  const { clock, health } = link()
  health.success(99_975)
  clock.mono += LINK_RTT_WINDOW_MS - 1
  clock.wall += LINK_RTT_WINDOW_MS - 1
  assert.equal(health.read().p50Ms, 25)
  clock.mono += 1
  clock.wall += 1
  const stale = health.read()
  assert.equal(stale.p50Ms, null)
  assert.equal(stale.p95Ms, null)
  assert.equal(stale.lastSuccessAt, WALL)
})

test('an older receipt recorded late does not outlive the 60 s window', () => {
  const { clock, health } = link()
  health.success(99_990)
  health.success(49_000, 50_000)
  assert.equal(health.read().p95Ms, 1_000)
  clock.mono = 110_000
  assert.equal(health.read().p50Ms, 10)
  assert.equal(health.read().p95Ms, 10)
})

test('a monotonic clock step backwards hides evidence from its future', () => {
  const { clock, health } = link()
  health.success(99_990)
  health.reconnect()
  clock.mono = 90_000
  const earlier = health.read()
  assert.equal(earlier.state, 'reconnecting')
  assert.equal(earlier.p50Ms, null)
  assert.equal(earlier.p95Ms, null)
  assert.equal(earlier.reconnects, 0)
  clock.mono = 100_000
  assert.equal(health.read().p50Ms, 10)
  assert.equal(health.read().reconnects, 1)
})

test('reconnect attempts are not successes and expire at exactly one hour', () => {
  const { clock, health } = link()
  health.reconnect()
  assert.deepEqual(health.read(), {
    ...untouched,
    state: 'reconnecting',
    reconnects: 1,
  })
  health.success(clock.mono)
  assert.equal(health.read().state, 'connected')
  assert.equal(health.read().reconnects, 1)
  health.failure('not a safe code')
  assert.equal(health.read().state, 'offline')
  assert.equal(health.read().lastErrorCode, 'unknown')
  assert.equal(health.read().lastSuccessAt, WALL)

  clock.mono += LINK_RECONNECT_WINDOW_MS - 1
  assert.equal(health.read().reconnects, 1)
  clock.mono += 1
  assert.equal(health.read().reconnects, 0)
})

test('registry rejects invalid times without changing a printer', () => {
  const links = createLinkHealthRegistry({ now: () => 1_000 })
  links.recordSuccess('printer', 10, 500)
  links.recordFailure('printer', 'drop', 600)
  const before = links.snapshot(1_000)
  for (const invalid of INVALID_TIMES) {
    for (const call of [
      () => links.recordSuccess('printer', 5, invalid),
      () => links.recordSuccess('other', 5, invalid),
      () => links.recordFailure('printer', 'other', invalid),
      () => links.recordReconnect('printer', invalid),
      () => links.snapshot(invalid),
    ])
      assert.throws(call, /Invalid link-health time/)
  }
  assert.deepEqual(links.snapshot(1_000), before)
})

test('registry stays reconnecting when the clock is invalid on recovery', () => {
  let now = 1_000
  const links = createLinkHealthRegistry({ now: () => now })
  links.recordReconnect('printer')
  for (const invalid of INVALID_TIMES) {
    now = invalid
    assert.throws(
      () => links.setLinkState('printer', 'connected'),
      /Invalid link-health time/,
    )
    const [row] = links.snapshot(1_000).printers
    assert.equal(row!.link, 'reconnecting')
    assert.equal(row!.reconnectsLastHour, 1)
  }
  now = 2_000
  links.setLinkState('printer', 'connected')
  assert.equal(links.snapshot().printers[0]!.link, 'connected')
  assert.equal(links.snapshot().printers[0]!.reconnectsLastHour, 2)
})

test('registry counts only a return from reconnecting', () => {
  const links = createLinkHealthRegistry({ now: () => 1_000 })
  links.setLinkState('printer', 'connected')
  links.recordSuccess('printer', 5)
  links.setLinkState('printer', 'offline')
  links.recordSuccess('printer', 5)
  assert.equal(links.snapshot().printers[0]!.reconnectsLastHour, 0)

  links.recordFailure('printer', 'drop')
  links.recordSuccess('printer', 5)
  links.recordSuccess('printer', 5)
  links.setLinkState('printer', 'connected')
  assert.equal(links.snapshot().printers[0]!.reconnectsLastHour, 1)
})

test('registry windows include their exact lower boundary', () => {
  const links = createLinkHealthRegistry()
  links.recordReconnect('printer', 1_000)
  links.recordSuccess('printer', 7, 1_000)

  const edge = links.snapshot(1_000 + LINK_RTT_WINDOW_MS).printers[0]!
  assert.equal(edge.rttP50Ms, 7)
  const stale = links.snapshot(1_001 + LINK_RTT_WINDOW_MS).printers[0]!
  assert.equal('rttP50Ms' in stale, false)
  assert.equal('rttP95Ms' in stale, false)
  assert.equal(stale.lastSuccessAt, 1_000)

  const hour = links.snapshot(1_000 + LINK_RECONNECT_WINDOW_MS).printers[0]!
  assert.equal(hour.reconnectsLastHour, 2)
  const later = links.snapshot(1_001 + LINK_RECONNECT_WINDOW_MS).printers[0]!
  assert.equal(later.reconnectsLastHour, 0)
})

test('registry drops stale entries that were recorded out of order', () => {
  const links = createLinkHealthRegistry()
  const now = LINK_RECONNECT_WINDOW_MS * 2
  links.recordReconnect('printer', now)
  links.recordReconnect('printer', 1_000)
  links.recordSuccess('printer', 10, now)
  links.recordSuccess('printer', 5_000, 1_000)

  const row = links.snapshot(now).printers[0]!
  assert.equal(row.rttP50Ms, 10)
  assert.equal(row.rttP95Ms, 10)
  // The explicit reconnect and the recovery of the success right after it.
  assert.equal(row.reconnectsLastHour, 2)
})

test('registry omits evidence later than the snapshot time', () => {
  const links = createLinkHealthRegistry()
  links.recordReconnect('printer', 5_000)
  links.recordSuccess('printer', 10, 5_000)

  const earlier = links.snapshot(4_999).printers[0]!
  assert.deepEqual(earlier, {
    printerKey: 'printer',
    link: 'connected',
    reconnectsLastHour: 0,
  })
  const current = links.snapshot(5_000).printers[0]!
  assert.equal(current.lastSuccessAt, 5_000)
  assert.equal(current.rttP50Ms, 10)
  assert.equal(current.reconnectsLastHour, 2)
})

const probe = (clock: () => number) => {
  const registry = createLinkHealthRegistry({ now: () => 1_000 })
  const result = probePrinterLink({
    registry,
    printerKey: 'printer',
    origin: 'http://127.0.0.1',
    now: clock,
    fetch: async () => new Response('{}'),
  })
  return { registry, result }
}

test('a probe with an invalid clock rejects without recording health', async () => {
  for (const invalid of [Number.NaN, Infinity]) {
    const { registry, result } = probe(() => invalid)
    await assert.rejects(result)
    assert.deepEqual(registry.snapshot().printers, [])
  }
})

test('a probe across a backward clock step reports a zero round trip', async () => {
  const times = [900, 400, 400]
  const { registry, result } = probe(() => times.shift()!)
  assert.deepEqual(await result, { ok: true, rttMs: 0 })
  assert.equal(registry.snapshot().printers[0]!.rttP50Ms, 0)
})
