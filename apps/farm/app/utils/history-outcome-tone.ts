// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Badge tone for one finished job outcome.
 *
 * The outcome arrives on the wire, so the lookup accepts only an own key of the
 * mapping: a name such as `toString` must never reach the badge as an inherited
 * function, and an outcome the page cannot confirm must never leave the badge
 * without a tone.
 */

/** Tones the shared StatusBadge accepts. */
export type HistoryOutcomeTone = 'idle' | 'paused' | 'error' | 'stale'

/**
 * Neutral tone for an outcome the page cannot confirm. It is the tone the
 * printer page already uses for an unknown state, so no new colour is needed
 * and an unknown outcome never reads as a finished or a failed one.
 */
const unknownOutcomeTone: HistoryOutcomeTone = 'stale'

/** Outcome tone reuses the printer-state colours; the label always carries it. */
const outcomeTones: Readonly<Record<string, HistoryOutcomeTone>> = {
  completed: 'idle',
  cancelled: 'paused',
  failed: 'error',
}

/**
 * Tone for a job outcome. An outcome the mapping does not name is reported as
 * unknown, never as a success and never as a failure.
 */
export function historyOutcomeTone(outcome: unknown): HistoryOutcomeTone {
  if (typeof outcome !== 'string') return unknownOutcomeTone
  return Object.hasOwn(outcomeTones, outcome)
    ? outcomeTones[outcome]!
    : unknownOutcomeTone
}
