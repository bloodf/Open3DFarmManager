// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723

/** A missing or non-finite reading is unknown, never zero. */
export function showOutput(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? '—' : value.toFixed(0)
}

export function outputInteger(
  text: string | number,
  min: number,
  max: number,
): number | undefined {
  const value = Number(text)
  return String(text).trim() !== '' &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : undefined
}
