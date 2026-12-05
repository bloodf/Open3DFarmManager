// SPDX-License-Identifier: AGPL-3.0-or-later
import type { MatchedSlot } from './filament-match.ts'
import { resolveSpoolLevel } from './spool-level.ts'
import { formatPercentage, formatWeight } from './ui-format.ts'

export function filamentAmountView(slot: MatchedSlot | null | undefined): {
  fraction: number | null
  text: string
} {
  const left = formatWeight(slot?.spoolmanRemainingWeight)
  const weighed = resolveSpoolLevel({
    spoolmanRemainingWeight: slot?.spoolmanRemainingWeight ?? null,
    spoolmanInitialWeight: slot?.spoolmanInitialWeight ?? null,
  })
  if (weighed.kind === 'known') {
    const total = formatWeight(slot?.spoolmanInitialWeight)
    return {
      fraction: weighed.fraction,
      text: `${left} de ${total} (${formatPercentage(weighed.fraction * 100)})`,
    }
  }
  const spoolman = resolveSpoolLevel({
    printerPercent: slot?.spoolmanRemainingPercent ?? null,
  })
  const level =
    spoolman.kind === 'known'
      ? spoolman
      : resolveSpoolLevel({ printerPercent: slot?.remainingPercent ?? null })
  if (level.kind === 'unknown') {
    return {
      fraction: null,
      text: left ? `${left} restantes` : 'Quantidade desconhecida',
    }
  }
  const source = spoolman.kind === 'known' ? 'pelo Spoolman' : 'pela impressora'
  const percent = `${formatPercentage(level.fraction * 100)}, informado ${source}`
  return {
    fraction: level.fraction,
    text: left ? `${left} restantes; ${percent}` : percent,
  }
}
