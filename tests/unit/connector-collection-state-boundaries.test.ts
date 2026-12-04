// Synthetic collection state only: no journal, printer, network or filesystem.
import { describe, expect, it } from 'vitest'
import {
  awaitingAttempts,
  awaitsCollection,
  confirmCollection,
  confirmCollectionThrough,
  observeCompletedAttempt,
  observeDispatch,
  observeFinishedRun,
  type CollectionState,
} from '../../packages/connector/src/control/queue-collection.ts'

/** Frozen input makes any in-place transition throw. */
function frozen(state: CollectionState): CollectionState {
  state.attempts.forEach((attempt) => Object.freeze(attempt))
  Object.freeze(state.attempts)
  return Object.freeze(state)
}

/** Run '5000' is collected and a newer start is still in flight. */
function startPendingAfterCollectedRun(dispatchedAt: number): CollectionState {
  return frozen({
    attempts: [{ id: '5000', status: 'collected' }],
    dispatchedAt,
  })
}

describe('collection state boundaries', () => {
  it('keeps a pending start when a collected end is replayed after it', () => {
    // The wall clock stepped back: the old end now sorts after the new start.
    const pending = startPendingAfterCollectedRun(3000)

    const replayed = observeFinishedRun(pending, 5000)
    expect(replayed).toBe(pending)

    expect(observeFinishedRun(replayed, 3500)).toEqual({
      attempts: [
        { id: '5000', status: 'collected' },
        { id: '3500', status: 'awaiting-collection' },
      ],
    })
  })

  it('keeps a pending start through replayed confirmations', () => {
    const pending = startPendingAfterCollectedRun(6000)

    expect(confirmCollection(pending, '5000')).toEqual(pending)
    expect(confirmCollectionThrough(pending, 5000)).toEqual(pending)
    // Even a confirmation naming a later time cannot settle an unfinished run.
    expect(confirmCollectionThrough(pending, 9000)).toEqual(pending)
  })

  it('holds a run ending at the start instant and consumes that start once', () => {
    const dispatched = frozen(observeDispatch(frozen({ attempts: [] }), 1000))

    const held = frozen(observeFinishedRun(dispatched, 1000))
    expect(held).toEqual({
      attempts: [{ id: '1000', status: 'awaiting-collection' }],
    })
    expect(observeFinishedRun(held, 1000)).toBe(held)
    // A later run OpenFarm did not start adds nothing.
    expect(observeFinishedRun(held, 2000)).toBe(held)

    const collected = frozen(confirmCollectionThrough(held, 1000))
    expect(awaitsCollection(collected)).toBe(false)
    expect(observeFinishedRun(collected, 1000)).toBe(collected)
  })

  it('never collects by end time an attempt whose identity is not one', () => {
    // Number() would read the last three as times below the cutoff.
    const opaque = ['run-1', '1e3', '0x10', ' 5']
    const state = frozen(
      [...opaque, '10'].reduce(observeCompletedAttempt, {
        attempts: [],
      } as CollectionState),
    )

    expect(
      awaitingAttempts(
        confirmCollectionThrough(state, Number.MAX_SAFE_INTEGER),
      ),
    ).toEqual(opaque)
  })

  it.each([Number.NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'refuses %s as a time without touching the hold or pending start',
    (time) => {
      const state = frozen({
        attempts: [{ id: '10', status: 'awaiting-collection' }],
      })
      const empty = frozen({ attempts: [] })
      const pending = startPendingAfterCollectedRun(6000)

      expect(() => confirmCollectionThrough(state, time)).toThrow(
        'Invalid end time',
      )
      expect(() => observeFinishedRun(pending, time)).toThrow(
        'Invalid end time',
      )
      expect(() => observeDispatch(empty, time)).toThrow(
        'Invalid dispatch time',
      )
    },
  )

  it('refuses a completion without an identity', () => {
    expect(() => observeCompletedAttempt(frozen({ attempts: [] }), '')).toThrow(
      'Attempt ID is required',
    )
  })
})
