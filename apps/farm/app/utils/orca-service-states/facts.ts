// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723

// Adapted from OuiKeyValue: missing facts must not be displayed as zero.
export function serviceFact(value: string | number | null | undefined) {
  return value == null || value === '' ? 'Sem dados' : value
}
