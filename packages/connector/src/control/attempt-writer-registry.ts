/**
 * INACTIVE foundation. No dispatcher, journal or adapter uses this registry.
 * This controlled synchronous callback boundary is a future integration seam,
 * not proof of adapter participation, process/SQLite exclusion or physical safety.
 * Callers must register before claim/preparation, retain every child operation,
 * and provide the actual driver-close barrier. Public replies, abort requests,
 * deadlines, rows and browser evidence cannot establish quiescence here.
 */
const handleBrand = Symbol('original writer')
const permitBrand = Symbol('synchronous handoff')
export type AttemptWriterHandle = Readonly<{ [handleBrand]: true }>
export type HandoffPermit = Readonly<{ [permitBrand]: true }>

export interface AttemptWriterIdentity {
  readonly journal: string
  readonly epoch: string
  readonly attempt: string
  readonly printer: string
}

export interface WriterQuiescence {
  readonly identity: Readonly<AttemptWriterIdentity>
  readonly outcome: 'not-handed-off' | 'unknown'
}

type WriterState = 'active' | 'revoking' | 'quiescent' | 'poisoned'
interface Writer {
  readonly identity: Readonly<AttemptWriterIdentity>
  state: WriterState
  pending: number
  closeSettled: boolean
  cleanupStarted: boolean
  permitIssued: boolean
  outcome: WriterQuiescence['outcome']
  evidence: WriterQuiescence | null
}

export function createAttemptWriterRegistry() {
  const writers = new WeakMap<AttemptWriterHandle, Writer>()
  const permits = new WeakMap<HandoffPermit, AttemptWriterHandle>()
  // Preserve identities for this registry's lifetime, including completed ones.
  const identities = new Set<string>()
  let sending = false

  function writerOf(handle: AttemptWriterHandle): Writer {
    if (sending) throw new Error('handoff stack active')
    const writer = writers.get(handle)
    if (!writer) throw new Error('original writer required')
    return writer
  }

  function settle(writer: Writer) {
    if (
      writer.state === 'revoking' &&
      writer.pending === 0 &&
      writer.closeSettled
    ) {
      writer.state = 'quiescent'
      writer.evidence = Object.freeze({
        identity: writer.identity,
        outcome: writer.outcome,
      })
    }
  }

  return {
    register(identity: AttemptWriterIdentity): AttemptWriterHandle {
      if (sending) throw new Error('handoff stack active')
      const snapshot = Object.freeze({
        journal: identity.journal,
        epoch: identity.epoch,
        attempt: identity.attempt,
        printer: identity.printer,
      })
      const key = JSON.stringify(Object.values(snapshot))
      if (identities.has(key))
        throw new Error('writer identity already registered')
      const handle: AttemptWriterHandle = Object.freeze({ [handleBrand]: true })
      identities.add(key)
      writers.set(handle, {
        identity: snapshot,
        state: 'active',
        pending: 0,
        closeSettled: false,
        cleanupStarted: false,
        permitIssued: false,
        outcome: 'not-handed-off',
        evidence: null,
      })
      return handle
    },

    /** Invoke preparation/child work only after retaining it synchronously. */
    retain<T>(
      handle: AttemptWriterHandle,
      start: () => PromiseLike<T>,
    ): Promise<T> {
      const writer = writerOf(handle)
      if (writer.state !== 'active') throw new Error('writer sealed')
      writer.pending++
      let work: Promise<T>
      try {
        work = Promise.resolve(start())
      } catch (error) {
        work = Promise.reject(error)
      }
      return work.then(
        (value) => {
          writer.pending--
          settle(writer)
          return value
        },
        (error: unknown) => {
          writer.pending--
          writer.state = 'poisoned'
          throw error
        },
      )
    },

    issuePermit(handle: AttemptWriterHandle): HandoffPermit {
      const writer = writerOf(handle)
      if (writer.state !== 'active' || writer.permitIssued)
        throw new Error('handoff unavailable')
      writer.permitIssued = true
      const permit: HandoffPermit = Object.freeze({ [permitBrand]: true })
      permits.set(permit, handle)
      return permit
    },

    /**
     * finalSend must be the actual synchronous send, with bytes prepared already.
     * No authorization, logging hooks, external callbacks or await belong inside
     * this interval. Unknown is retained even when finalSend throws.
     */
    handoff(
      handle: AttemptWriterHandle,
      permit: HandoffPermit,
      finalSend: () => undefined,
    ): void {
      const writer = writerOf(handle)
      if (writer.state !== 'active' || permits.get(permit) !== handle)
        throw new Error('handoff unavailable')
      permits.delete(permit)
      writer.outcome = 'unknown'
      sending = true
      try {
        finalSend()
      } finally {
        sending = false
      }
    },

    /** Seal first. Cancellation is only a request; close and retained work drain. */
    revoke(
      handle: AttemptWriterHandle,
      cleanup: { cancel: () => void; close: () => PromiseLike<void> },
    ): Promise<void> {
      const writer = writerOf(handle)
      if (writer.cleanupStarted || writer.state === 'quiescent')
        throw new Error('writer sealed')
      writer.cleanupStarted = true
      if (writer.state === 'active') writer.state = 'revoking'
      try {
        cleanup.cancel()
      } catch {
        writer.state = 'poisoned'
      }
      let close: Promise<void>
      try {
        close = Promise.resolve(cleanup.close())
      } catch (error) {
        close = Promise.reject(error)
      }
      return close.then(
        () => {
          writer.closeSettled = true
          settle(writer)
        },
        (error: unknown) => {
          writer.state = 'poisoned'
          throw error
        },
      )
    },

    inspect(handle: AttemptWriterHandle) {
      const writer = writerOf(handle)
      return Object.freeze({ state: writer.state, evidence: writer.evidence })
    },
  }
}
