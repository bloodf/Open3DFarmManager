import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IntegrationLimits } from '../../apps/farm/server/utils/integration-auth-limits.ts'

function clocked(start = 60_000) {
  const clock = { now: start }
  const limits = new IntegrationLimits(() => clock.now)
  const takeAt = (now: number, limit = 1, key = 'key') => {
    clock.now = now
    return limits.take(key, limit)
  }
  return { takeAt }
}

test('repeated backward and forward oscillation grants nothing', () => {
  const { takeAt } = clocked()
  assert.equal(takeAt(60_000).allowed, true)
  for (let cycle = 0; cycle < 5; cycle++) {
    assert.equal(takeAt(0).allowed, false, `cycle ${cycle}: backward`)
    assert.equal(takeAt(60_000).allowed, false, `cycle ${cycle}: return`)
  }
})

test('one backward movement does not shorten or restart the refill', () => {
  const { takeAt } = clocked()
  assert.equal(takeAt(60_000).allowed, true)
  assert.deepEqual(takeAt(0), {
    allowed: false,
    limit: 1,
    remaining: 0,
    // 60 s to regain the watermark plus 60 s to earn the token.
    reset: 120,
    retry: 120,
  })
  assert.equal(takeAt(119_999).allowed, false)
  assert.equal(takeAt(120_000).allowed, true)
  assert.equal(takeAt(120_000).allowed, false)
})

test('catching up to an already observed time earns no tokens', () => {
  const { takeAt } = clocked()
  assert.equal(takeAt(60_000).allowed, true)
  for (const now of [0, 15_000, 30_000, 59_999, 60_000])
    assert.equal(takeAt(now).allowed, false, `at ${now}`)
})

test('partial refill is kept across a rewind and counted once', () => {
  const { takeAt } = clocked()
  assert.equal(takeAt(60_000, 2).allowed, true)
  assert.equal(takeAt(60_000, 2).allowed, true)
  // Half a token has been earned by now.
  assert.equal(takeAt(75_000, 2).allowed, false)
  assert.equal(takeAt(0, 2).allowed, false)
  assert.equal(takeAt(75_000, 2).allowed, false)
  assert.equal(takeAt(89_999, 2).allowed, false)
  assert.equal(takeAt(90_000, 2).allowed, true)
  assert.equal(takeAt(90_000, 2).allowed, false)
})

test('tokens already available stay spendable after a rewind, only once', () => {
  const { takeAt } = clocked()
  assert.equal(takeAt(60_000, 2).remaining, 1)
  assert.equal(takeAt(0, 2).allowed, true)
  assert.equal(takeAt(0, 2).allowed, false)
  assert.equal(takeAt(60_000, 2).allowed, false)
})

test('genuine future time refills up to the limit and no further', () => {
  const { takeAt } = clocked()
  assert.equal(takeAt(60_000, 2).allowed, true)
  assert.equal(takeAt(60_000, 2).allowed, true)
  assert.equal(takeAt(0, 2).allowed, false)
  assert.equal(takeAt(3_600_000, 2).remaining, 1)
  assert.equal(takeAt(3_600_000, 2).remaining, 0)
  assert.equal(takeAt(3_600_000, 2).allowed, false)
})

test('a rewound bucket is not evicted as idle and recreated full', () => {
  const { takeAt } = clocked(0)
  // Oldest entry first; every other bucket stays idle since time zero.
  takeAt(0, 1, 'busy')
  for (let index = 1; index < 10_000; index++) takeAt(0, 1, `idle-${index}`)
  assert.equal(takeAt(60_000, 1, 'busy').allowed, true)
  assert.equal(takeAt(0, 1, 'busy').allowed, false)
  assert.equal(takeAt(60_000, 1, 'newcomer').allowed, true)
  assert.equal(takeAt(60_000, 1, 'busy').allowed, false)
})

test('retry and reset include the wait to regain the watermark', () => {
  const { takeAt } = clocked()
  assert.equal(takeAt(60_000, 2).allowed, true)
  // The stored token is spendable now; the next one is not.
  assert.deepEqual(takeAt(0, 2), {
    allowed: true,
    limit: 2,
    remaining: 0,
    reset: 120,
    retry: 90,
  })
  assert.deepEqual(takeAt(0, 2), {
    allowed: false,
    limit: 2,
    remaining: 0,
    reset: 120,
    retry: 90,
  })
  assert.equal(takeAt(89_999, 2).allowed, false)
  assert.equal(takeAt(90_000, 2).allowed, true)
})

test('a token still stored after a rewind needs no retry wait', () => {
  const { takeAt } = clocked()
  assert.equal(takeAt(60_000, 3).allowed, true)
  assert.deepEqual(takeAt(0, 3), {
    allowed: true,
    limit: 3,
    remaining: 1,
    // 60 s behind the watermark plus 40 s to refill two tokens.
    reset: 100,
    retry: 1,
  })
})

test('a partial second behind the watermark rounds the wait up', () => {
  const { takeAt } = clocked()
  assert.equal(takeAt(60_000).allowed, true)
  const refused = takeAt(59_999)
  assert.deepEqual([refused.retry, refused.reset], [61, 61])
  // Waiting exactly as told is enough.
  assert.equal(takeAt(59_999 + refused.retry * 1_000).allowed, true)
})

test('forward time keeps the usual retry and reset values', () => {
  const { takeAt } = clocked()
  takeAt(60_000, 2)
  takeAt(60_000, 2)
  assert.deepEqual(takeAt(75_000, 2), {
    allowed: false,
    limit: 2,
    remaining: 0,
    reset: 45,
    retry: 15,
  })
  // Catching up after a rewind reports the same values again.
  takeAt(0, 2)
  const caughtUp = takeAt(75_000, 2)
  assert.deepEqual([caughtUp.retry, caughtUp.reset], [15, 45])
})
