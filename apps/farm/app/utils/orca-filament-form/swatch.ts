// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import { normalizeColorHex } from '../spool-library-format.ts'

export function filamentFormSwatch(
  mode: 'none' | 'single' | 'multi',
  color: string,
  colors: string,
): string {
  if (mode === 'none') return ''
  if (mode === 'single') {
    const normalized = normalizeColorHex(color)
    return normalized ? `#${normalized}` : ''
  }
  const parts = colors
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  const list = parts.map(normalizeColorHex)
  if (list.length < 2 || list.some((value) => value === null)) return ''
  return (
    'linear-gradient(90deg, ' +
    list
      .map(
        (c, i) =>
          `#${c} ${(i * 100) / list.length}% ${((i + 1) * 100) / list.length}%`,
      )
      .join(', ') +
    ')'
  )
}
