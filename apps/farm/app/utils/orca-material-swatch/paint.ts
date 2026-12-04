// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import {
  normalizeColorHex,
  parseMultiColorHexes,
} from '../spool-library-format.ts'
import type { FilamentItem } from '../spool-library-types.ts'

export function swatchPaint(
  filament: Pick<
    FilamentItem,
    'color_hex' | 'multi_color_hexes' | 'multi_color_direction'
  >,
): string | null {
  const list = parseMultiColorHexes(filament.multi_color_hexes)
  if (list.length > 1) {
    const angle =
      filament.multi_color_direction === 'coaxial' ? '90deg' : '180deg'
    return (
      `linear-gradient(${angle}, ` +
      list
        .map(
          (c, i) =>
            `#${c} ${(i * 100) / list.length}% ${((i + 1) * 100) / list.length}%`,
        )
        .join(', ') +
      ')'
    )
  }
  const color = normalizeColorHex(filament.color_hex)
  return color ? `#${color}` : null
}
