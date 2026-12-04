import { expect, test } from 'vitest'
import {
  EMPTY_FINDER_FILTERS,
  filterSpools,
} from '../../../apps/farm/app/components/spool-finder/finder-filter.ts'
import {
  fuzzyFilter,
  fuzzyMatch,
} from '../../../apps/farm/app/utils/orca-spool-finder/fuzzy.ts'
import type { SpoolItem } from '../../../apps/farm/app/utils/spool-library-types.ts'

// Synthetic data, not a hardware capture.
function spool(id: number, name: string, archived = false): SpoolItem {
  return {
    id,
    registered: '',
    archived,
    used_weight: 0,
    used_length: 0,
    extra: {},
    filament: {
      id,
      registered: '',
      name,
      material: 'PLA',
      density: 1,
      diameter: 1.75,
      extra: {},
    },
  }
}

test('matches the reference scores, accents, separators and gaps', () => {
  expect(fuzzyMatch('benchy pla', 'benchy_PLA.gcode')).toEqual({
    score: 500,
    hits: [0, 1, 2, 3, 4, 5, 7, 8, 9],
  })
  expect(fuzzyMatch('cafe', 'Café')).toEqual({ score: 0, hits: [0, 1, 2, 3] })
  expect(fuzzyMatch('zzz', 'Café')).toBeNull()
  expect(fuzzyMatch(' _-', 'Café')).toEqual({ score: 0, hits: [] })
  expect(
    fuzzyFilter(['abc', 'abd', 'zzz'], 'ab', (x) => x).map((x) => x.item),
  ).toEqual(['abc', 'abd'])
})

test('finder applies fuzzy search after availability and preserves ties and empty order', () => {
  const spools = [
    spool(1, 'Café azul'),
    spool(2, 'Cafe azul'),
    spool(3, 'Café azul', true),
    spool(4, 'Verde'),
  ]
  const find = (text: string, includeArchived = false) =>
    filterSpools(spools, {
      ...EMPTY_FINDER_FILTERS,
      text,
      includeArchived,
    }).map((s) => s.id)
  expect(find('')).toEqual([1, 2, 4])
  expect(find('cafe azul')).toEqual([1, 2])
  expect(find('cfa')).toEqual([1, 2])
  expect(find('cafe azul', true)).toEqual([1, 2, 3])
  expect(find('unavailable')).toEqual([])
})
