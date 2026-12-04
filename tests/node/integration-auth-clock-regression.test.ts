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
    reset: 60,
    retry: 60,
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
