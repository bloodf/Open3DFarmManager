/**
 * Writer registry used by the guarded journal and guarded dispatcher path.
 * That path requires a supplied guarded driver to participate. This synchronous
 * callback boundary does not prove adapter participation, process/SQLite
 * exclusion or physical safety.
 * Callers must register before claim/preparation, retain every child operation,
 * and provide the actual driver-close barrier. Public replies, abort requests,
 * deadlines, rows and browser evidence cannot establish quiescence here.
 */
const handleBrand = Symbol('original writer')
const permitBrand = Symbol('synchronous handoff')
const quiescentBrand = Symbol('quiescent writer')
export type AttemptWriterHandle = Readonly<{ [handleBrand]: true }>
export type HandoffPermit = Readonly<{ [permitBrand]: true }>
export type QuiescentWriter = Readonly<{ [quiescentBrand]: true }>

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
  proof: QuiescentWriter | null
  failure: unknown
  waiters: Array<{
    resolve: (proof: QuiescentWriter) => void
    reject: (error: unknown) => void
  }>
}

export function createAttemptWriterRegistry() {
  const writers = new WeakMap<AttemptWriterHandle, Writer>()
  const permits = new WeakMap<HandoffPermit, AttemptWriterHandle>()
  const proofs = new WeakMap<QuiescentWriter, Writer>()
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
    if (!writer.cleanupStarted || writer.pending !== 0 || !writer.closeSettled)
      return
    if (writer.state === 'poisoned') {
      for (const waiter of writer.waiters.splice(0))
        waiter.reject(writer.failure ?? new Error('writer poisoned'))
      return
    }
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
      writer.proof = Object.freeze({ [quiescentBrand]: true })
      proofs.set(writer.proof, writer)
    }
    if (writer.proof)
      for (const waiter of writer.waiters.splice(0))
        waiter.resolve(writer.proof)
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
        proof: null,
        failure: undefined,
        waiters: [],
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
          writer.failure = error
          settle(writer)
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
      finalSend: () => undefined | 'not-sent',
    ): undefined | 'not-sent' {
      const writer = writerOf(handle)
      if (writer.state !== 'active' || permits.get(permit) !== handle)
        throw new Error('handoff unavailable')
      permits.delete(permit)
      writer.outcome = 'unknown'
      sending = true
      try {
        const result = finalSend()
        if (result === 'not-sent') writer.outcome = 'not-handed-off'
        else if (result !== undefined) throw new Error('invalid handoff result')
        return result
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
      } catch (error) {
        writer.state = 'poisoned'
        writer.failure = error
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
          writer.failure = error
          writer.closeSettled = true
          settle(writer)
          throw error
        },
      )
    },

    waitForDrain(handle: AttemptWriterHandle): Promise<QuiescentWriter> {
      const writer = writerOf(handle)
      if (!writer.cleanupStarted) throw new Error('writer not sealed')
      return new Promise((resolve, reject) => {
        writer.waiters.push({ resolve, reject })
        settle(writer)
      })
    },

    inspect(handle: AttemptWriterHandle) {
      const writer = writerOf(handle)
      return Object.freeze({ state: writer.state, evidence: writer.evidence })
    },

    /** Consume once, including on failure. Only durable receipt readback may retry. */
    consumeProof<T>(
      proof: QuiescentWriter,
      identity: AttemptWriterIdentity,
      run: (valid: () => boolean) => T,
    ): T {
      if (sending) throw new Error('handoff stack active')
      const writer = proofs.get(proof)
      const valid = () =>
        !sending &&
        writer?.state === 'quiescent' &&
        writer.evidence?.outcome === 'unknown' &&
        (['journal', 'epoch', 'attempt', 'printer'] as const).every(
          (field) => writer.identity[field] === identity[field],
        )
      if (!valid()) throw new Error('quiescent original writer required')
      proofs.delete(proof)
      return run(valid)
    },
  }
}
