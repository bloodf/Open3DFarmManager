// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723

/** OuiSetpoint treats missing and non-finite readings as unknown, never zero. */
export function isUnknownReading(value: number | null | undefined): boolean {
  return value == null || !Number.isFinite(value)
}
