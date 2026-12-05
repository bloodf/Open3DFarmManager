import assert from 'node:assert/strict'
import { test } from 'vitest'
import { runUsageWrite } from '../../apps/farm/app/utils/spool-usage-write-state.ts'

function deferred() {
  let resolve: () => void = () => {}
  let reject: (cause: unknown) => void = () => {}
  const promise = new Promise<void>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function setup() {
  const write = deferred()
  const refresh = deferred()
  const events: unknown[] = []
  let current = true
  const options = {
    current: () => current,
    write: () => {
      events.push('write')
      return write.promise
    },
    saved: () => {
      events.push('saved')
    },
    failed: (cause: unknown) => {
      events.push(['failed', cause])
    },
    refresh: () => {
      events.push('refresh')
      return refresh.promise
    },
    refreshFailed: (cause: unknown) => {
      events.push(['refreshFailed', cause])
    },
  }
  return {
    options,
    events,
    write,
    refresh,
    invalidate: () => {
      current = false
    },
  }
}

test('settles the saved form before refreshing and retains success on read failure', async () => {
  const { options, events, write, refresh } = setup()
  const pending = runUsageWrite(options)
  write.resolve()
  await Promise.resolve()
  assert.deepEqual(events, ['write', 'saved', 'refresh'])
  const cause = new Error('read failed')
  refresh.reject(cause)
  await pending
  assert.deepEqual(events, [
    'write',
    'saved',
    'refresh',
    ['refreshFailed', cause],
  ])
})

test('preserves a write failure diagnostic without refreshing or inferring success', async () => {
  const { options, events, write } = setup()
  const cause = new Error('unknown write outcome')
  const pending = runUsageWrite(options)
  write.reject(cause)
  await pending
  assert.deepEqual(events, ['write', ['failed', cause]])
})

for (const outcome of ['success', 'failure']) {
  test(`ignores stale write ${outcome} after a farm switch`, async () => {
    const { options, events, write, invalidate } = setup()
    const pending = runUsageWrite(options)
    invalidate()
    if (outcome === 'success') write.resolve()
    else write.reject(new Error('old farm'))
    await pending
    assert.deepEqual(events, ['write'])
  })
}

test('ignores a stale refresh failure after a confirmed save', async () => {
  const { options, events, write, refresh, invalidate } = setup()
  const pending = runUsageWrite(options)
  write.resolve()
  await Promise.resolve()
  assert.deepEqual(events, ['write', 'saved', 'refresh'])
  invalidate()
  refresh.reject(new Error('old farm read'))
  await pending
  assert.deepEqual(events, ['write', 'saved', 'refresh'])
})

test('does not send from an already invalidated operation', async () => {
  const { options, events, invalidate } = setup()
  invalidate()
  await runUsageWrite(options)
  assert.deepEqual(events, [])
})
