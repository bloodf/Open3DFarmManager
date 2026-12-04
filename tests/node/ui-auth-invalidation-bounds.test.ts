import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  completeAuth,
  listenForAuthInvalidation,
  notifyAuthInvalidation,
} from '../../apps/farm/app/utils/auth-invalidation.ts'

type Handler = ((event: { data: unknown }) => void) | null

// after hooks run in registration order, so disposers registered through
// subscribe() must be drained before any stubbed global is restored.
const disposers: (() => void)[] = []

function subscribe(invalidate: (...args: unknown[]) => void) {
  const stop = listenForAuthInvalidation(invalidate)
  disposers.push(stop)
  return stop
}

function setGlobal(t: TestContext, name: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, {
    configurable: true,
    writable: true,
    value,
  })
  t.after(() => {
    for (const stop of disposers.splice(0)) stop()
    if (previous) Object.defineProperty(globalThis, name, previous)
    else Reflect.deleteProperty(globalThis, name)
  })
}

// Synchronous stand-in: delivers to every other open channel of the same name.
function fakeChannels() {
  const created: FakeChannel[] = []
  const messages: unknown[] = []
  class FakeChannel {
    onmessage: Handler = null
    closed = false
    readonly name: string
    constructor(name: string) {
      this.name = name
      created.push(this)
    }
    postMessage(data: unknown) {
      messages.push(data)
      for (const peer of created)
        if (peer !== this && !peer.closed && peer.name === this.name)
          peer.onmessage?.({ data })
    }
    close() {
      this.closed = true
    }
  }
  return { FakeChannel, created, messages }
}

function browser(t: TestContext, options: { broadcast: boolean }) {
  const channels = fakeChannels()
  const window = new EventTarget()
  setGlobal(t, 'window', window)
  setGlobal(
    t,
    'BroadcastChannel',
    options.broadcast ? channels.FakeChannel : undefined,
  )
  return { ...channels, window }
}

for (const broadcast of [false, true])
  test(`disposing one subscription never silences another sharing its callback (broadcast ${broadcast})`, (t) => {
    browser(t, { broadcast })
    let calls = 0
    const revoke = () => {
      calls += 1
    }
    const stopFirst = subscribe(revoke)
    const stopSecond = subscribe(revoke)
    stopFirst()
    notifyAuthInvalidation()
    assert.ok(calls > 0, 'the live subscription must still be invalidated')
    stopSecond()
    const settled = calls
    notifyAuthInvalidation()
    assert.equal(calls, settled)
  })

test('invalidation carries no event or message data into the callback', (t) => {
  const { window, FakeChannel } = browser(t, { broadcast: true })
  const received: unknown[][] = []
  subscribe((...args) => {
    received.push(args)
  })
  window.dispatchEvent(new Event('open3dfarmmanager:auth-invalidated'))
  new FakeChannel('open3dfarmmanager:auth-invalidation').postMessage(null)
  assert.deepEqual(received, [[], []])
})

test('only the exact null signal on the auth channel invalidates', (t) => {
  const { FakeChannel } = browser(t, { broadcast: true })
  let calls = 0
  subscribe(() => {
    calls += 1
  })
  const sender = new FakeChannel('open3dfarmmanager:auth-invalidation')
  for (const data of [undefined, false, 0, '', 'null', {}, []])
    sender.postMessage(data)
  new FakeChannel('another-product:auth').postMessage(null)
  assert.equal(calls, 0)
  sender.postMessage(null)
  assert.equal(calls, 1)
})

test('disposal releases only its own subscription, repeatedly and safely', (t) => {
  const { created } = browser(t, { broadcast: true })
  let disposed = 0
  let live = 0
  const stopDisposed = subscribe(() => {
    disposed += 1
  })
  subscribe(() => {
    live += 1
  })
  const [first, second] = created
  stopDisposed()
  stopDisposed()
  assert.equal(first!.closed, true)
  assert.equal(first!.onmessage, null)
  assert.equal(second!.closed, false)
  notifyAuthInvalidation()
  assert.equal(disposed, 0)
  assert.ok(live > 0)
})

test('a successful auth request broadcasts no response data and closes its sender', async (t) => {
  const { created, messages, window } = browser(t, { broadcast: true })
  let events = 0
  window.addEventListener('open3dfarmmanager:auth-invalidated', () => {
    events += 1
  })
  const result = await completeAuth(async () => ({
    accountId: 'synthetic-account',
    token: 'synthetic-token',
  }))
  assert.equal(result, undefined)
  assert.equal(events, 1)
  assert.deepEqual(messages, [null])
  assert.equal(created.length, 1)
  assert.equal(created[0]!.closed, true)
})

for (const [label, fail] of [
  ['rejects', (error: Error) => Promise.reject(error)],
  [
    'throws synchronously',
    (error: Error) => {
      throw error
    },
  ],
] as const)
  test(`an auth request that ${label} is not retried and signals nothing`, async (t) => {
    const { created, messages } = browser(t, { broadcast: true })
    let invalidations = 0
    subscribe(() => {
      invalidations += 1
    })
    const error = new Error('uncertain outcome')
    let attempts = 0
    await assert.rejects(
      completeAuth(() => {
        attempts += 1
        return fail(error)
      }),
      (actual) => actual === error,
    )
    assert.equal(attempts, 1)
    assert.equal(invalidations, 0)
    assert.deepEqual(messages, [])
    assert.equal(created.length, 1)
  })

test('server rendering has no signalling side effects', async (t) => {
  const { FakeChannel, created, messages } = fakeChannels()
  setGlobal(t, 'window', undefined)
  setGlobal(t, 'BroadcastChannel', FakeChannel)
  let invalidations = 0
  const stop = subscribe(() => {
    invalidations += 1
  })
  notifyAuthInvalidation()
  let attempts = 0
  await completeAuth(async () => {
    attempts += 1
  })
  stop()
  stop()
  assert.equal(attempts, 1)
  assert.equal(invalidations, 0)
  assert.deepEqual(created, [])
  assert.deepEqual(messages, [])
})
