// SPDX-License-Identifier: MIT
import type { ReplayResult } from './replay-view.ts'

/** A held uncertain outcome blocks every new send of the same item. */
export function replayMaySend(held: ReplayResult | null): boolean {
  return held === null
}

/** An attempt that did not start says nothing about a held uncertain one. */
export function replayDisplayedOutcome(
  settled: ReplayResult,
  held: ReplayResult | null,
): ReplayResult {
  const notStarted =
    settled.outcome === 'not-sent' || settled.outcome === 'rejected'
  return notStarted ? (held ?? settled) : settled
}

/** Keeps uncertain replay outcomes until resolved or checked by the operator. */
export function createReplayOutcomeLocks() {
  const locks = new Map<string, ReplayResult>()

  return {
    get(itemId: string): ReplayResult | null {
      return locks.get(itemId) ?? null
    },
    /** `observed` is the lock this attempt saw when it was clicked. */
    record(
      itemId: string,
      result: ReplayResult,
      observed?: ReplayResult | null,
    ) {
      if (result.outcome === 'outcome-unknown') locks.set(itemId, result)
      // A later refused or unsent attempt says nothing about an uncertain one.
      // A confirmed start does not settle another attempt's uncertain one.
      else if (
        result.outcome === 'applied' &&
        (observed === undefined || observed === (locks.get(itemId) ?? null))
      )
        locks.delete(itemId)
    },
    confirmPrinterChecked(itemId: string) {
      locks.delete(itemId)
    },
  }
}

export const replayOutcomeLocks = createReplayOutcomeLocks()
