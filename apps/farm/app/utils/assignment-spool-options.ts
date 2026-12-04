// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030/ui/src/logic/spools.ts
// Adapted from pickSpools for the Connector's bounded inventory summaries.
import {
  SpoolSummary,
  type SpoolSummary as Summary,
} from '../../../../packages/farm-protocol/src/inventory.ts'
import { pickerSpools } from './orca-farm-materials/selection.ts'
import { formatWeight } from './ui-format.ts'

export function assignmentSpoolOptions(spools: readonly Summary[]) {
  const parsed = spools.flatMap((spool) => {
    const result = SpoolSummary.safeParse(spool)
    return result.success && result.data.spoolId !== undefined
      ? [result.data]
      : []
  })
  const counts = new Map<number, number>()
  for (const spool of parsed) {
    if (spool.spoolId !== undefined)
      counts.set(spool.spoolId, (counts.get(spool.spoolId) ?? 0) + 1)
  }
  return pickerSpools(
    parsed.filter(
      (spool) =>
        !spool.archived &&
        spool.spoolId !== undefined &&
        counts.get(spool.spoolId) === 1,
    ),
  )
}

export function assignmentOptionLabel(spool: Summary & { spoolId: number }) {
  return [
    `Spoolman #${spool.spoolId}`,
    spool.name || 'Nome não informado',
    spool.material || 'Material não informado',
    spool.colorHex ? `#${spool.colorHex}` : 'Cor não informada',
    formatWeight(spool.remainingGrams) ?? 'Quantidade desconhecida',
  ].join(' · ')
}

export function availableAssignmentValue(
  id: number | undefined,
  options: readonly (Summary & { spoolId: number })[],
): string {
  return id !== undefined && options.some((spool) => spool.spoolId === id)
    ? String(id)
    : ''
}
