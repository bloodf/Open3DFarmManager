import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createAttemptWriterRegistry } from '../../packages/connector/src/control/attempt-writer-registry.ts'

const identity = {
  journal: 'journal-a',
  epoch: 'epoch-a',
  attempt: 'attempt-a',
  printer: 'printer-a',
}
function deferred() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

describe('inactive original writer registry', () => {
  it('still closes a writer poisoned by synchronous preparation failure', async () => {
    const registry = createAttemptWriterRegistry()
    const handle = registry.register(identity)
    await assert.rejects(
      registry.retain(handle, () => {
        throw new Error('preparation failed')
      }),
      /preparation failed/,
    )
    let closed = false
    await registry.revoke(handle, {
      cancel() {},
      close: async () => {
        closed = true
      },
    })
    assert.equal(closed, true)
    assert.deepEqual(registry.inspect(handle), {
      state: 'poisoned',
      evidence: null,
    })
  })
  it('retains deferred children after a public timeout and until driver close settles', async () => {
    const registry = createAttemptWriterRegistry()
    const handle = registry.register(identity)
    const child = deferred()
    const close = deferred()
    const preparation = registry.retain(handle, async () => {
      assert.deepEqual(registry.inspect(handle), {
        state: 'active',
        evidence: null,
      })
      await registry.retain(handle, () => child.promise)
    })
    // A public deadline reply races independently of the retained operation.
    assert.equal(
      await Promise.race([preparation, Promise.resolve('public-timeout')]),
      'public-timeout',
    )
    assert.deepEqual(registry.inspect(handle), {
      state: 'active',
      evidence: null,
    })
    const drained = registry.revoke(handle, {
      cancel: () => {
        assert.deepEqual(registry.inspect(handle), {
          state: 'revoking',
          evidence: null,
        })
        assert.throws(
          () => registry.retain(handle, () => Promise.resolve()),
          /sealed/,
        )
      },
      close: () => close.promise,
    })
    child.resolve()
    await preparation
    assert.deepEqual(registry.inspect(handle), {
      state: 'revoking',
      evidence: null,
    })
    close.resolve()
    await drained
    assert.deepEqual(registry.inspect(handle), {
      state: 'quiescent',
      evidence: { identity, outcome: 'not-handed-off' },
    })
    const evidence = registry.inspect(handle).evidence
    assert.equal(Object.isFrozen(evidence), true)
    assert.equal(Object.isFrozen(evidence?.identity), true)
  })

  it('does not certify when close finishes before retained work', async () => {
    const registry = createAttemptWriterRegistry()
    const handle = registry.register(identity)
    const child = deferred()
    const work = registry.retain(handle, () => child.promise)
    await registry.revoke(handle, { cancel() {}, close: async () => {} })
    assert.deepEqual(registry.inspect(handle), {
      state: 'revoking',
      evidence: null,
    })
    child.resolve()
    await work
    assert.equal(registry.inspect(handle).state, 'quiescent')
  })

  it('leaves failed close poisoned and unsettled close blocked', async () => {
    const registry = createAttemptWriterRegistry()
    const handle = registry.register(identity)
    await assert.rejects(
      registry.revoke(handle, {
        cancel() {},
        close: async () => {
          throw new Error('close failed')
        },
      }),
      /close failed/,
    )
    assert.deepEqual(registry.inspect(handle), {
      state: 'poisoned',
      evidence: null,
    })
    const other = registry.register({ ...identity, attempt: 'attempt-b' })
    const close = deferred()
    const drain = registry.revoke(other, {
      cancel() {},
      close: () => close.promise,
    })
    await Promise.resolve()
    assert.deepEqual(registry.inspect(other), {
      state: 'revoking',
      evidence: null,
    })
    close.resolve()
    await drain
  })

  it('rejects reentrant inspection and permits throughout the actual send callback', async () => {
    const registry = createAttemptWriterRegistry()
    const handle = registry.register(identity)
    const other = registry.register({ ...identity, attempt: 'attempt-b' })
    const permit = registry.issuePermit(handle)
    let sends = 0
    registry.handoff(handle, permit, () => {
      sends++
      assert.throws(() => registry.inspect(handle), /stack active/)
      assert.throws(() => registry.issuePermit(other), /stack active/)
      assert.throws(
        () => registry.handoff(handle, permit, () => undefined),
        /stack active/,
      )
      assert.throws(
        () => registry.revoke(handle, { cancel() {}, close: async () => {} }),
        /stack active/,
      )
    })
    assert.equal(sends, 1)
    assert.throws(() => registry.issuePermit(handle), /unavailable/)
    assert.throws(
      () =>
        registry.handoff(handle, permit, () => {
          sends++
        }),
      /unavailable/,
    )
    await registry.revoke(handle, { cancel() {}, close: async () => {} })
    assert.deepEqual(registry.inspect(handle), {
      state: 'quiescent',
      evidence: { identity, outcome: 'unknown' },
    })
    assert.equal(sends, 1)
  })

  it('preserves unknown after a throwing handoff', async () => {
    const registry = createAttemptWriterRegistry()
    const handle = registry.register(identity)
    const permit = registry.issuePermit(handle)
    assert.throws(
      () =>
        registry.handoff(handle, permit, () => {
          throw new Error('uncertain send')
        }),
      /uncertain send/,
    )
    await registry.revoke(handle, { cancel() {}, close: async () => {} })
    assert.deepEqual(registry.inspect(handle).evidence, {
      identity,
      outcome: 'unknown',
    })
  })

  it('rejects stale, copied and foreign handles, identity reuse and cross-writer permits', async () => {
    const registry = createAttemptWriterRegistry()
    const input = { ...identity }
    const handle = registry.register(input)
    input.printer = 'changed'
    const permit = registry.issuePermit(handle)
    const other = registry.register({ ...identity, epoch: 'epoch-b' })
    assert.throws(
      () => registry.handoff(other, permit, () => undefined),
      /unavailable/,
    )
    assert.throws(() => registry.inspect({ ...handle }), /original writer/)
    assert.throws(
      () => createAttemptWriterRegistry().inspect(handle),
      /original writer/,
    )
    await registry.revoke(handle, { cancel() {}, close: async () => {} })
    assert.throws(
      () => registry.handoff(handle, permit, () => undefined),
      /unavailable/,
    )
    assert.throws(() => registry.register(identity), /already registered/)
    assert.deepEqual(registry.inspect(handle).evidence, {
      identity,
      outcome: 'not-handed-off',
    })
  })

  it('keeps failed retained work or cancellation poisoned after close settles', async () => {
    const registry = createAttemptWriterRegistry()
    const handle = registry.register(identity)
    const child = deferred()
    const work = registry.retain(handle, () => child.promise)
    await registry.revoke(handle, { cancel() {}, close: async () => {} })
    child.reject(new Error('cleanup failed'))
    await assert.rejects(work, /cleanup failed/)
    assert.deepEqual(registry.inspect(handle), {
      state: 'poisoned',
      evidence: null,
    })
    const other = registry.register({ ...identity, attempt: 'attempt-b' })
    await registry.revoke(other, {
      cancel() {
        throw new Error('cancel failed')
      },
      close: async () => {},
    })
    assert.deepEqual(registry.inspect(other), {
      state: 'poisoned',
      evidence: null,
    })
  })
})
