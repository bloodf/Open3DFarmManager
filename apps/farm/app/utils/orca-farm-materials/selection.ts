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

import type { SpoolSummary } from '../../../../../packages/farm-protocol/src/inventory.ts'
type AvailableSpool = SpoolSummary & { spoolId: number }

// Palette order follows the source: light greys first, then hue, then unknown.
function colorPlace(color: string): [number, number, number] {
  if (!color) return [2, 0, 0]
  const r = parseInt(color.slice(1, 3), 16) / 255
  const g = parseInt(color.slice(3, 5), 16) / 255
  const b = parseInt(color.slice(5, 7), 16) / 255
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b)
  const d = max - min,
    lightness = (max + min) / 2
  const saturation = d === 0 ? 0 : d / (1 - Math.abs(2 * lightness - 1))
  if (saturation < 0.12) return [0, 0, -lightness]
  const hue =
    max === r
      ? ((g - b) / d + 6) % 6
      : max === g
        ? (b - r) / d + 2
        : (r - g) / d + 4
  return [1, hue, -lightness]
}

// Source picker orders known weights first and breaks ties by numeric id.
export function pickerSpools(
  spools: readonly SpoolSummary[],
): AvailableSpool[] {
  return spools
    .filter(
      (spool): spool is AvailableSpool =>
        !spool.archived && spool.spoolId !== undefined,
    )
    .sort((a, b) => {
      const aColor = normHex(a.colorHex)
      const bColor = normHex(b.colorHex)
      const aPlace = colorPlace(aColor),
        bPlace = colorPlace(bColor)
      return (
        aPlace[0] - bPlace[0] ||
        aPlace[1] - bPlace[1] ||
        aPlace[2] - bPlace[2] ||
        aColor.localeCompare(bColor) ||
        (b.remainingGrams ?? -Infinity) - (a.remainingGrams ?? -Infinity) ||
        a.spoolId - b.spoolId
      )
    })
}

export function selectionChange(
  slot: string,
  value: string,
  assignments: Readonly<Record<string, number>>,
  options: readonly AvailableSpool[],
) {
  const next = { ...assignments }
  if (value === '') {
    delete next[slot]
    return { kind: 'ok', assignments: next } as const
  }
  const id = Number(value)
  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(id) ||
    id < 1 ||
    !options.some((spool) => spool.spoolId === id) ||
    Object.entries(assignments).some(
      ([key, assigned]) => key !== slot && assigned === id,
    )
  )
    return { kind: 'invalid' } as const
  next[slot] = id
  return { kind: 'ok', assignments: next } as const
}
