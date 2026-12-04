import { describe, expect, it } from 'vitest'
import { visibleEntries } from '../../../apps/farm/app/utils/orca-file-browser/list.ts'

describe('file browser ordering and filtering', () => {
  it('uses the source natural name ordering without mutating the listing', () => {
    const entries = [
      { name: 'part10.gcode' },
      { name: 'part2.gcode' },
      { name: 'part1.gcode' },
    ]
    expect(visibleEntries(entries, '').map((entry) => entry.name)).toEqual([
      'part1.gcode',
      'part2.gcode',
      'part10.gcode',
    ])
    expect(entries[0]?.name).toBe('part10.gcode')
  })
  it('filters displayed basenames case-insensitively while retaining full paths', () => {
    const entries = [
      { name: 'jobs/Long Model.GCODE' },
      { name: 'jobs/other.gcode' },
    ]
    expect(
      visibleEntries(entries, ' MODEL ').map((entry) => entry.name),
    ).toEqual(['jobs/Long Model.GCODE'])
    expect(visibleEntries(entries, 'jobs')).toEqual([])
    expect(visibleEntries([], '')).toEqual([])
    const longName = `${'a'.repeat(240)}.gcode`
    expect(visibleEntries([{ name: longName }], 'AAA')).toEqual([
      { name: longName },
    ])
  })
})
