// SPDX-License-Identifier: AGPL-3.0-or-later
import type { SpoolSummary } from '../../../../packages/farm-protocol/src/inventory.ts'
import { resolveSpoolLevel } from './spool-level.ts'

export function inventoryReelView(spool: SpoolSummary) {
  const color = spool.colorHex ? `#${spool.colorHex}` : null
  const colors = spool.multiColorHexes?.split(',').map((hex) => `#${hex}`)
  const level = resolveSpoolLevel({ spoolmanPercent: spool.remainingPercent })

  return {
    color,
    colors,
    direction: colors ? spool.multiColorDirection : undefined,
    colorLabel: colors?.join(', ') ?? color ?? 'Indisponível',
    fraction: level.kind === 'known' ? level.fraction : null,
  }
}
