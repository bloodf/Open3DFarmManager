import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createFarmRequestGuard,
  selectedFarm,
} from '../../apps/farm/app/utils/farm-request-guard.ts'

// Synthetic page state: a response is applied only while its predicate holds.
// The guard does not abort transports; it only decides what may be written.
function harness(initialFarm = 'farm-a') {
  const state = {
    farm: initialFarm,
    data: 'empty',
    error: '',
    loading: false,
  }
  const guard = createFarmRequestGuard(() => state.farm)

  function load(farmId: string) {
    const response = Promise.withResolvers<string>()
    const current = guard.start(farmId)
    state.loading = true
    const done = response.promise
      .then((data) => {
        if (current()) state.data = data
      })
      .catch((cause: Error) => {
        if (current()) state.error = cause.message
      })
      .finally(() => {
        if (current()) state.loading = false
      })
    return {
      current,
      async resolve(data: string) {
        response.resolve(data)
        await done
      },
      async reject(message: string) {
        response.reject(new Error(message))
        await done
      },
    }
  }

  return { state, guard, load }
}

test('only the latest request writes, whatever the arrival order', async () => {
  for (const order of [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ]) {
    const { state, load } = harness()
    const requests = [load('farm-a'), load('farm-a'), load('farm-a')]
    let latestSettled = false

    for (const index of order) {
      await requests[index]!.resolve(`response-${index}`)
      latestSettled ||= index === 2
      assert.equal(state.data, latestSettled ? 'response-2' : 'empty')
      // A stale response must not end the latest request's loading state.
      assert.equal(state.loading, !latestSettled)
    }
  }
})

test('a stale failure cannot report an error or stop loading', async () => {
  const { state, load } = harness()
  const older = load('farm-a')
  const latest = load('farm-a')

  await older.reject('stale failure')
  assert.equal(state.error, '')
  assert.equal(state.loading, true)

  await latest.reject('latest failure')
  assert.equal(state.error, 'latest failure')
  assert.equal(state.loading, false)
})

test('another farm cannot be overwritten by a late reply', async () => {
  const { state, load } = harness()
  const forA = load('farm-a')
  state.farm = 'farm-b'

  await forA.resolve('data from farm-a')
  assert.equal(state.data, 'empty')
})

test('a request replaced on another farm stays stale on return', async () => {
  const { state, load } = harness()
  const firstA = load('farm-a')
  state.farm = 'farm-b'
  const forB = load('farm-b')
  state.farm = 'farm-a'

  assert.equal(firstA.current(), false)
  // The latest request belongs to farm-b, so it cannot write to farm-a either.
  assert.equal(forB.current(), false)

  const secondA = load('farm-a')
  await secondA.resolve('new farm-a data')
  await firstA.resolve('old farm-a data')
  await forB.resolve('farm-b data')
  assert.equal(state.data, 'new farm-a data')
})

test('starting for a farm that is not selected fails closed', () => {
  const { guard } = harness()
  const selected = guard.start('farm-a')
  const mismatched = guard.start('farm-b')

  assert.equal(mismatched(), false)
  // Latest start wins: the earlier request is not revived by the mismatch.
  assert.equal(selected(), false)
})

test('farm ids are compared exactly', () => {
  const { guard } = harness('farm-a')
  for (const other of ['', 'farm', 'farm-a ', 'FARM-A', 'farm-aa'])
    assert.equal(guard.start(other)(), false, JSON.stringify(other))
  assert.equal(guard.start('farm-a')(), true)
})

test('cancellation is permanent but does not block later requests', async () => {
  const { state, guard, load } = harness()
  guard.invalidate()
  const cancelled = load('farm-a')
  assert.equal(cancelled.current(), true)

  guard.invalidate()
  guard.invalidate()
  assert.equal(cancelled.current(), false)

  // Switching away and back must not undo the cancellation.
  state.farm = 'farm-b'
  state.farm = 'farm-a'
  assert.equal(cancelled.current(), false)

  const next = load('farm-a')
  await next.resolve('after cancel')
  await cancelled.resolve('cancelled data')
  assert.equal(state.data, 'after cancel')
})

test('cancelling the latest request does not revive an older one', () => {
  const { guard } = harness()
  const older = guard.start('farm-a')
  const latest = guard.start('farm-a')
  guard.invalidate()

  assert.equal(older(), false)
  assert.equal(latest(), false)
})

test('checking the latest request does not consume it', () => {
  const { guard } = harness()
  const current = guard.start('farm-a')

  assert.equal(current(), true)
  assert.equal(current(), true)
})

test('separate guards do not supersede or cancel each other', () => {
  const settings = createFarmRequestGuard(() => 'farm-a')
  const mode = createFarmRequestGuard(() => 'farm-a')
  const settingsRequest = settings.start('farm-a')
  const modeRequest = mode.start('farm-a')

  assert.equal(settingsRequest(), true)
  mode.invalidate()
  assert.equal(modeRequest(), false)
  assert.equal(settingsRequest(), true)
})

test('selectedFarm returns the exact accessible entry', () => {
  const first = { farmId: 'farm-a', role: 'viewer' }
  const second = { farmId: 'farm-b', role: 'owner' }
  const farms = [first, second]

  assert.equal(selectedFarm(farms, 'farm-b'), second)
  assert.deepEqual(farms, [first, second])
})

test('selectedFarm falls back to the first accessible farm', () => {
  const first = { farmId: 'farm-a' }
  const farms = [first, { farmId: 'farm-b' }]

  // Route queries may be absent, repeated (array) or otherwise malformed.
  for (const requested of [
    undefined,
    null,
    '',
    'FARM-B',
    'farm-b ',
    'inaccessible',
    ['farm-b'],
    { farmId: 'farm-b' },
    1,
  ])
    assert.equal(selectedFarm(farms, requested), first)
})

test('selectedFarm never invents a farm for an empty list', () => {
  assert.equal(selectedFarm([], 'farm-a'), undefined)
  assert.equal(selectedFarm([], undefined), undefined)
})
