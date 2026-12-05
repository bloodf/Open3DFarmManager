import {
  createAttemptWriterRegistry,
  type AttemptWriterHandle,
  type AttemptWriterIdentity,
  type HandoffPermit,
  type QuiescentWriter,
} from './attempt-writer-registry.ts'

// The guarded dispatcher path requires a supplied guarded driver to participate.
// This barrier requires all descendants and the real driver close to
// participate. Rows, replies, deadlines and read evidence never register writers.
const retained = new Set<object>()
export function createJournalLifetime<Journal>(
  journal: Journal,
  close: () => void,
  seal: () => void = () => {},
) {
  const registry = createAttemptWriterRegistry()
  const writers = new Map<
    AttemptWriterHandle,
    {
      cancel: () => void
      close: () => PromiseLike<void>
      completion?: Promise<QuiescentWriter>
    }
  >()
  const tasks = new Set<Promise<unknown>>()
  let state: 'active' | 'revoking' | 'closed' | 'poisoned' = 'active'
  let drain: Promise<void> | undefined
  let failure: unknown
  function active() {
    if (state !== 'active') throw new Error('Journal lifetime sealed')
  }
  function complete(handle: AttemptWriterHandle): Promise<QuiescentWriter> {
    const hooks = writers.get(handle)
    if (!hooks) throw new Error('original writer required')
    if (hooks.completion) return hooks.completion
    const cleanup = registry.revoke(handle, {
      cancel: () => {},
      close: () =>
        Promise.resolve().then(async () => {
          let cancelFailure: unknown
          let cancelFailed = false
          try {
            hooks.cancel()
          } catch (error) {
            cancelFailed = true
            cancelFailure = error
          }
          try {
            await hooks.close()
          } catch (error) {
            if (cancelFailed)
              throw new AggregateError(
                [cancelFailure, error],
                'Writer cleanup failed',
              )
            throw error
          }
          if (cancelFailed) throw cancelFailure
        }),
    })
    // The registry waits for both close and all retained work, even on failure.
    void cleanup.catch(() => {})
    hooks.completion = registry
      .waitForDrain(handle)
      .then((proof) => {
        if (state === 'poisoned')
          throw failure ?? new Error('Journal lifetime poisoned')
        return proof
      })
      .catch((error: unknown) => {
        lifetime.poison(error)
        throw error
      })
    return hooks.completion
  }
  const lifetime = Object.freeze({
    journal,
    register(
      identity: AttemptWriterIdentity,
      cleanup: {
        cancel: () => void
        close: () => PromiseLike<void>
      },
    ): AttemptWriterHandle {
      active()
      const handle = registry.register(identity)
      writers.set(handle, { cancel: cleanup.cancel, close: cleanup.close })
      return handle
    },
    retain<T>(
      handle: AttemptWriterHandle,
      start: () => PromiseLike<T>,
    ): Promise<T> {
      active()
      const task = registry.retain(handle, start)
      tasks.add(task)
      void task.then(
        () => tasks.delete(task),
        (error: unknown) => {
          tasks.delete(task)
          lifetime.poison(error)
        },
      )
      return task
    },
    issuePermit(handle: AttemptWriterHandle): HandoffPermit {
      active()
      return registry.issuePermit(handle)
    },
    completeAttempt(handle: AttemptWriterHandle): Promise<QuiescentWriter> {
      return complete(handle)
    },
    consumeProof<T>(
      proof: QuiescentWriter,
      identity: AttemptWriterIdentity,
      run: (valid: () => boolean) => T,
    ): T {
      active()
      lifetime.inspect()
      return registry.consumeProof(proof, identity, (valid) =>
        run(() => state === 'active' && valid()),
      )
    },
    handoff(
      handle: AttemptWriterHandle,
      permit: HandoffPermit,
      send: () => undefined | 'not-sent',
    ): undefined | 'not-sent' {
      active()
      if (registry.inspect(handle).state !== 'active')
        throw new Error('handoff unavailable')
      try {
        return registry.handoff(handle, permit, send)
      } catch (error) {
        lifetime.poison(error)
        throw error
      }
    },
    inspect() {
      // Also rejects inspection/close from an active synchronous send stack.
      for (const handle of writers.keys()) registry.inspect(handle)
      return Object.freeze({ state, failure })
    },
    poison(error: unknown): void {
      seal()
      failure = error
      state = 'poisoned'
      void lifetime.revokeAndDrain().catch(() => {})
    },
    revokeAndDrain(): Promise<void> {
      for (const handle of writers.keys()) registry.inspect(handle)
      if (drain) return drain
      if (state === 'closed') return Promise.resolve()
      seal()
      if (state === 'active') state = 'revoking'
      // Seal every writer synchronously before invoking any cancellation hooks.
      // Registry revoke seals before cleanup; defer hooks until all are sealed.
      const cleanup = [...writers.keys()].map((handle) => complete(handle))
      drain = Promise.all([...cleanup, ...tasks])
        .then(() => {
          for (const handle of writers.keys()) {
            if (registry.inspect(handle).state !== 'quiescent')
              throw new Error('Journal writer did not drain')
          }
          if (state === 'poisoned')
            throw failure ?? new Error('Journal lifetime poisoned')
          close()
          state = 'closed'
          retained.delete(lifetime)
        })
        .catch((error: unknown) => {
          state = 'poisoned'
          failure = error
          throw error
        })
      return drain
    },
  })
  retained.add(lifetime)
  return lifetime
}
