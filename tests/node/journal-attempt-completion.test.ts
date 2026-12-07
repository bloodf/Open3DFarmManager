import assert from 'node:assert/strict'
import { test as it } from 'node:test'
import { createJournalLifetime } from '../../packages/connector/src/control/journal-lifetime.ts'
import { createAttemptWriterRegistry } from '../../packages/connector/src/control/attempt-writer-registry.ts'

const identity = { journal: 'j', epoch: 'e', attempt: 'a', printer: 'p' }
function deferred() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

it('returns the same proof when waiting after a writer is already quiescent', async () => {
  const registry = createAttemptWriterRegistry()
  const writer = registry.register(identity)
  await registry.revoke(writer, { cancel() {}, close: async () => {} })
  const proof = await registry.waitForDrain(writer)
  assert.ok(proof)
  assert.equal(await registry.waitForDrain(writer), proof)
})

it('drains one attempt without closing the journal or sealing another', async () => {
  let journalClosed = false
  const lifetime = createJournalLifetime({}, () => {
    journalClosed = true
  })
  const child = deferred()
  const close = deferred()
  const writer = lifetime.register(identity, {
    cancel() {},
    close: () => close.promise,
  })
  const other = lifetime.register(
    { ...identity, attempt: 'b' },
    { cancel() {}, close: async () => {} },
  )
  const permit = lifetime.issuePermit(writer)
  const task = lifetime.retain(writer, () => child.promise)
  const completion = lifetime.completeAttempt(writer)
  assert.equal(lifetime.completeAttempt(writer), completion)
  assert.throws(() => lifetime.retain(writer, async () => {}), /sealed/)
  assert.throws(
    () => lifetime.handoff(writer, permit, () => undefined),
    /unavailable/,
  )
  let finished = false
  void completion.then(() => {
    finished = true
  })
  close.resolve()
  await close.promise
  await Promise.resolve()
  assert.equal(finished, false)
  child.resolve()
  await task
  assert.ok(await completion)
  assert.equal(journalClosed, false)
  const otherPermit = lifetime.issuePermit(other)
  lifetime.handoff(other, otherPermit, () => undefined)
  await lifetime.revokeAndDrain()
  assert.equal(journalClosed, true)
})

it('waits for delayed close after the callback drains', async () => {
  const lifetime = createJournalLifetime({}, () => {})
  const close = deferred()
  const writer = lifetime.register(identity, {
    cancel() {},
    close: () => close.promise,
  })
  const completion = lifetime.completeAttempt(writer)
  let finished = false
  void completion.then(() => {
    finished = true
  })
  await Promise.resolve()
  assert.equal(finished, false)
  close.resolve()
  await completion
  await lifetime.revokeAndDrain()
})

it('does not produce proof on failure and waits for retained work after close fails', async () => {
  let journalClosed = false
  const lifetime = createJournalLifetime({}, () => {
    journalClosed = true
  })
  const child = deferred()
  const writer = lifetime.register(identity, {
    cancel() {},
    close: async () => {
      throw new Error('close failed')
    },
  })
  const task = lifetime.retain(writer, () => child.promise)
  const completion = lifetime.completeAttempt(writer)
  let settled = false
  void completion.catch(() => {
    settled = true
  })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(settled, false)
  child.resolve()
  await task
  await assert.rejects(completion, /close failed/)
  await assert.rejects(lifetime.completeAttempt(writer), /close failed/)
  assert.equal(journalClosed, false)
})

it('poisoned retained work cannot produce proof', async () => {
  const lifetime = createJournalLifetime({}, () => {})
  const child = deferred()
  const writer = lifetime.register(identity, {
    cancel() {},
    close: async () => {},
  })
  const task = lifetime.retain(writer, () => child.promise)
  const completion = lifetime.completeAttempt(writer)
  child.reject(new Error('child failed'))
  await assert.rejects(task, /child failed/)
  await assert.rejects(completion, /child failed/)
  assert.equal(lifetime.inspect().state, 'poisoned')
})

it('global drain keeps the journal open when close fails with a callback pending', async () => {
  let journalClosed = false
  const lifetime = createJournalLifetime({}, () => {
    journalClosed = true
  })
  const child = deferred()
  const writer = lifetime.register(identity, {
    cancel() {},
    close: async () => {
      throw new Error('close failed')
    },
  })
  const task = lifetime.retain(writer, () => child.promise)
  const drain = lifetime.revokeAndDrain()
  let settled = false
  void drain.catch(() => {
    settled = true
  })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(settled, false)
  assert.equal(journalClosed, false)
  child.resolve()
  await task
  await assert.rejects(drain, /close failed/)
  assert.equal(journalClosed, false)
})
