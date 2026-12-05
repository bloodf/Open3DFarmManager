import {
  createAttemptWriterRegistry,
  type AttemptWriterHandle,
  type AttemptWriterIdentity,
  type HandoffPermit,
} from './attempt-writer-registry.ts'

// INACTIVE. This barrier requires all descendants and the real driver close to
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
    }
  >()
  const tasks = new Set<Promise<unknown>>()
  let state: 'active' | 'revoking' | 'closed' | 'poisoned' = 'active'
  let drain: Promise<void> | undefined
  let failure: unknown
  function active() {
    if (state !== 'active') throw new Error('Journal lifetime sealed')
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
    handoff(
      handle: AttemptWriterHandle,
      permit: HandoffPermit,
      send: () => undefined,
    ): void {
      active()
      try {
        registry.handoff(handle, permit, send)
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
      const cleanup = [...writers].map(([handle, hooks]) =>
        registry.revoke(handle, {
          cancel: () => {},
          close: () =>
            Promise.resolve().then(() => {
              try {
                hooks.cancel()
              } catch (error) {
                failure = error
                state = 'poisoned'
              }
              return hooks.close()
            }),
        }),
      )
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
