import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IntegrationLimits } from '../../apps/farm/server/utils/integration-auth-limits.ts'
import {
  parseIntegrationRateLimitConfig,
  takeIntegrationRequestLimit,
  type IntegrationRateLimitConfig,
} from '../../apps/farm/server/utils/integration-rate-limit.ts'

function limiter(config: IntegrationRateLimitConfig = {}) {
  const clock = { now: 1_000_000 }
  const buckets = new IntegrationLimits(() => clock.now)
  const take = (appId = 'app-a', method = 'GET', override = config) =>
    takeIntegrationRequestLimit(buckets, appId, method, override)
  const drain = (appId = 'app-a', method = 'GET') => {
    let allowed = 0
    while (take(appId, method).allowed) {
      allowed += 1
      assert.ok(allowed <= 1_000, 'limiter never refused')
    }
    return allowed
  }
  return { clock, take, drain }
}

const invalidLimits: [string, unknown][] = [
  ['zero', 0],
  ['negative', -1],
  ['above maximum', 1_000_001],
  ['fraction', 1.5],
  ['NaN', Number.NaN],
  ['infinity', Number.POSITIVE_INFINITY],
  ['blank string', ' '],
  ['non-numeric string', '10 per minute'],
  ['fraction string', '1.5'],
  ['zero string', '0'],
  ['true', true],
  ['false', false],
  ['number array', [5]],
  ['string array', ['5']],
  ['empty array', []],
  ['plain object', {}],
  ['object with valueOf', { valueOf: () => 5 }],
  ['date', new Date(5)],
  ['bigint', BigInt(5)],
  ['symbol', Symbol('5')],
]

test('invalid limit values are refused for both read and write', () => {
  for (const [name, value] of invalidLimits)
    for (const key of ['read', 'write'] as const)
      assert.throws(
        () => parseIntegrationRateLimitConfig({ [key]: value }),
        /integers from 1 to 1000000/,
        `${key}: ${name}`,
      )
})

test('the accepted range is inclusive and unset values keep the defaults', () => {
  assert.deepEqual(
    parseIntegrationRateLimitConfig({ read: 1, write: 1_000_000 }),
    { read: 1, write: 1_000_000 },
  )
  assert.deepEqual(
    parseIntegrationRateLimitConfig({ read: '1000000', write: '1' }),
    { read: 1_000_000, write: 1 },
  )
  for (const unset of [undefined, null, ''])
    assert.deepEqual(
      parseIntegrationRateLimitConfig({ read: unset, write: unset }),
      { read: 120, write: 30 },
    )
})

test('an invalid configuration refuses the request without spending budget', () => {
  const { take } = limiter({ read: 1, write: 1 })
  for (const override of [
    { read: true, write: 1 },
    { read: 1, write: [1] },
  ])
    for (const method of ['GET', 'POST'])
      assert.throws(() => take('app-a', method, override))
  assert.equal(take('app-a', 'GET').allowed, true)
  assert.equal(take('app-a', 'POST').allowed, true)
})

test('default limits allow exactly 120 reads and 30 writes', () => {
  const { drain } = limiter()
  assert.equal(drain('app-a', 'GET'), 120)
  assert.equal(drain('app-a', 'POST'), 30)
})

test('headers count down to zero and add retry-after only on refusal', () => {
  const { take } = limiter({ read: 2 })
  assert.deepEqual(take().headers, {
    'ratelimit-limit': '2',
    'ratelimit-remaining': '1',
    'ratelimit-reset': '30',
  })
  const last = take()
  assert.equal(last.allowed, true)
  assert.deepEqual(last.headers, {
    'ratelimit-limit': '2',
    'ratelimit-remaining': '0',
    'ratelimit-reset': '60',
  })
  const refused = take()
  assert.equal(refused.allowed, false)
  assert.equal(refused.headers['retry-after'], '30')
})

test('one request returns at the refill boundary and not a millisecond before', () => {
  for (const [method, limit, step] of [
    ['GET', 120, 500],
    ['POST', 30, 2_000],
  ] as const) {
    const { clock, take, drain } = limiter()
    drain('app-a', method)
    clock.now += step - 1
    const early = take('app-a', method)
    assert.equal(early.allowed, false, `${limit}/min early`)
    assert.equal(early.headers['retry-after'], '1')
    clock.now += 1
    assert.equal(take('app-a', method).allowed, true, `${limit}/min due`)
    assert.equal(take('app-a', method).allowed, false)
  }
})

test('refused requests do not push the reset further away', () => {
  const { clock, take, drain } = limiter({ write: 1 })
  drain('app-a', 'POST')
  for (let elapsed = 15_000; elapsed < 60_000; elapsed += 15_000) {
    clock.now += 15_000
    const refused = take('app-a', 'POST')
    assert.equal(refused.allowed, false)
    assert.equal(
      refused.headers['retry-after'],
      String((60_000 - elapsed) / 1_000),
    )
  }
  clock.now += 15_000
  assert.equal(take('app-a', 'POST').allowed, true)
})

test('a full window restores the limit and idle time does not bank more', () => {
  const { clock, drain } = limiter({ read: 3 })
  assert.equal(drain(), 3)
  clock.now += 60_000
  assert.equal(drain(), 3)
  clock.now += 24 * 60 * 60_000
  assert.equal(drain(), 3)
})

test('a clock that steps backwards grants no extra requests', () => {
  const { clock, take, drain } = limiter({ read: 2 })
  drain()
  clock.now -= 60 * 60_000
  assert.equal(take().allowed, false)
  clock.now += 29_999
  assert.equal(take().allowed, false)
})

test('exhausting one app or direction leaves the others untouched', () => {
  const { take, drain } = limiter({ read: 2, write: 2 })
  drain('app-a', 'GET')
  assert.equal(take('app-a', 'POST').headers['ratelimit-remaining'], '1')
  drain('app-a', 'POST')
  for (const appId of ['app-b', 'APP-A', 'read:app-a', 'write:app-a'])
    for (const method of ['GET', 'POST'])
      assert.equal(
        take(appId, method).headers['ratelimit-remaining'],
        '1',
        `${method} ${appId}`,
      )
})

test('HEAD shares the read budget and every other method the write budget', () => {
  const { take } = limiter({ read: 2, write: 5 })
  assert.equal(take('app-a', 'GET').allowed, true)
  assert.equal(take('app-a', 'HEAD').allowed, true)
  assert.equal(take('app-a', 'HEAD').allowed, false)
  const methods = ['POST', 'PUT', 'PATCH', 'DELETE', 'UNKNOWN']
  for (const method of methods)
    assert.equal(take('app-a', method).headers['ratelimit-limit'], '5', method)
  for (const method of methods)
    assert.equal(take('app-a', method).allowed, false, method)
})
