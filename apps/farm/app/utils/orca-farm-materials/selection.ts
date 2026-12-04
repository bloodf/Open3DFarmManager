// SPDX-License-Identifier: MIT
// Copyright (c) 2026 bloodf
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
// Adapted for slot-based observations; selections are display-only.
import type { ActiveSpool } from '../../../../../packages/farm-protocol/src/status.ts'

/** Normalize the first six hexadecimal color digits as the source picker does. */
export function normHex(value: unknown): string {
  const match = /^#?([0-9a-f]{6})/i.exec(String(value ?? '').trim())
  return match?.[1] ? `#${match[1].toLowerCase()}` : ''
}

export function selectionForSlot(slot: string, spools: readonly ActiveSpool[]) {
  const matches = spools.filter((spool) => spool.slot === slot)
  if (matches.length === 0) return { kind: 'empty' } as const
  if (matches.length > 1) return { kind: 'conflict' } as const
  const spool = matches[0]
  if (!spool) return { kind: 'empty' } as const
  if (!spool.name && !spool.material && !spool.colorHex)
    return { kind: 'unavailable', id: spool.spoolId } as const
  return { kind: 'selected', spool } as const
}
