// SPDX-License-Identifier: AGPL-3.0-or-later

import { formatPercentage } from './ui-format.ts'

/**
 * How much filament is left on a spool, and where that number came from.
 *
 * Order of trust: Spoolman's remaining/initial weight first, then the
 * percentage the printer reports for its own slot, otherwise unknown. A value
 * that cannot be a real amount (not a number, negative, over 100 %, a zero
 * initial weight) is never repaired into a level: it is skipped, and when
 * nothing usable remains the level is `unknown`.
 */
export type SpoolLevel =
  | { kind: 'known'; fraction: number; source: 'spoolman' | 'printer' }
  | { kind: 'unknown' }

export interface SpoolLevelInput {
  /** Spoolman `remaining_weight`, in grams. */
  spoolmanRemainingWeight?: number | null
  /** Spoolman `initial_weight` of the spool or its filament, in grams. */
  spoolmanInitialWeight?: number | null
  /** Percentage the printer reports for the slot, 0 to 100. */
  spoolmanPercent?: number | null
  printerPercent?: number | null
}

const unknown: SpoolLevel = { kind: 'unknown' }

function finite(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** A fraction already validated as 0..1. */
function known(fraction: number, source: 'spoolman' | 'printer'): SpoolLevel {
  // A reading of -0 is an empty spool; adding 0 keeps it from showing as "-0%".
  return { kind: 'known', fraction: fraction + 0, source }
}

export function resolveSpoolLevel(input: SpoolLevelInput): SpoolLevel {
  const { spoolmanRemainingWeight: left, spoolmanInitialWeight: initial } =
    input
  // Zero grams left is a real, empty spool. Negative grams are not a level.
  // A spool weighed slightly above its nominal weight is full, not "108 %".
  if (finite(left) && finite(initial) && initial > 0 && left >= 0) {
    return known(Math.min(1, left / initial), 'spoolman')
  }
  const spoolmanPercent = input.spoolmanPercent
  if (
    finite(spoolmanPercent) &&
    spoolmanPercent >= 0 &&
    spoolmanPercent <= 100
  ) {
    return known(spoolmanPercent / 100, 'spoolman')
  }
  const percent = input.printerPercent
  // Printers send -1 or 255 for "no reading": outside 0..100 is not a level.
  if (finite(percent) && percent >= 0 && percent <= 100) {
    return known(percent / 100, 'printer')
  }
  return unknown
}

/**
 * Accessible name for a drawn spool, in the same words as SpoolIllustration:
 * the level as text, or that it is unknown.
 */
export function spoolLevelLabel(fraction: number | null | undefined): string {
  return typeof fraction === 'number' && Number.isFinite(fraction)
    ? `Nível restante: ${formatPercentage(Math.min(1, Math.max(0, fraction)) * 100)}`
    : 'Nível restante desconhecido'
}
