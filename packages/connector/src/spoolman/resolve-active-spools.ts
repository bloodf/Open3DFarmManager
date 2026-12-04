// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import {
  ActiveSpool,
  ActiveSpools,
  type ActiveSpool as ActiveSpoolRow,
} from '@open3dfarmmanager/farm-protocol'
import type { z } from 'zod'
import { matchSpoolIdentity } from './identity.ts'
import type { ActiveSpoolAssignment } from './active-assignments.ts'
import { SpoolmanSpool, spoolmanRemainingPercent } from './read.ts'

type Spool = z.infer<typeof SpoolmanSpool>

function colorHex(value: string | null): string | undefined {
  if (!value) return undefined
  const hex = value.length === 8 ? value.slice(0, 6) : value
  return /^[0-9A-Fa-f]{6}$/.test(hex) ? hex.toLowerCase() : undefined
}

function fromSpool(slot: string, spool: Spool): ActiveSpoolRow {
  const material = spool.filament.material?.slice(0, 64) ?? undefined
  const name =
    spool.filament.name?.slice(0, 32) ??
    spool.location?.slice(0, 32) ??
    undefined
  const remaining = spool.remaining_weight
  const percent = spoolmanRemainingPercent(spool)
  const color = colorHex(spool.filament.color_hex)
  return ActiveSpool.parse({
    slot,
    spoolId: spool.id,
    ...(name ? { name } : {}),
    ...(material ? { material } : {}),
    ...(color ? { colorHex: color } : {}),
    ...(remaining !== null && Number.isSafeInteger(Math.trunc(remaining))
      ? { remainingGrams: Math.trunc(remaining) }
      : {}),
    ...(percent !== undefined ? { remainingPercent: percent } : {}),
  })
}

/**
 * Prefer Moonraker's active spool when present; otherwise use manual
 * per-tool assignments resolved against the Spoolman inventory mirror.
 * A repeated slot keeps its last assignment, as the assignment store does.
 */
export function resolveActiveSpools(input: {
  moonrakerSpoolId: number | null
  assignments: readonly ActiveSpoolAssignment[]
  inventory: readonly Spool[]
}): ActiveSpools {
  if (input.moonrakerSpoolId !== null) {
    const spool = matchSpoolIdentity(
      { spoolId: input.moonrakerSpoolId },
      input.inventory,
    )
    return ActiveSpools.parse(spool ? [fromSpool('external', spool)] : [])
  }
  const rows: ActiveSpoolRow[] = []
  // Collapse before the lookup: a replaced spool must not stand in for a
  // missing successor.
  const bySlot = new Map(
    input.assignments.map((row) => [row.slot, row.spoolId]),
  )
  for (const [slot, spoolId] of bySlot) {
    const spool = matchSpoolIdentity({ spoolId }, input.inventory)
    if (!spool) continue
    rows.push(fromSpool(slot, spool))
  }
  return ActiveSpools.parse(rows)
}
