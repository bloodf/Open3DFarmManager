// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
// Copyright (c) 2026 bloodf
export function preparedFactValue(value: string | number | null | undefined) {
  return value == null || value === '' ? '—' : value
}
