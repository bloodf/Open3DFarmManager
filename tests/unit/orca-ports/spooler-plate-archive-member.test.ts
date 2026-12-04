// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import { selectPlateArchiveMember } from '../../../packages/shared/src/orca-spooler/spooler-plate-archive-member'

describe('spooler plate archive member selection', () => {
  it('selects the hinted member from multiple plates', () => {
    expect(
      selectPlateArchiveMember(
        ['Metadata/plate_2.gcode', 'Metadata/plate_1.gcode'],
        'jobs/plate_1.gcode',
      ),
    ).toEqual({ kind: 'selected', name: 'Metadata/plate_1.gcode' })
  })

  it('uses the first hint and preserves the spelling of its digits', () => {
    expect(
      selectPlateArchiveMember(
        ['Metadata/plate_01.gcode', 'Metadata/plate_1.gcode'],
        'plate_01_then_plate_1.gcode',
      ),
    ).toEqual({ kind: 'selected', name: 'Metadata/plate_01.gcode' })
    expect(
      selectPlateArchiveMember(
        ['Metadata/plate_١.gcode', 'Metadata/plate_1.gcode'],
        'plate_١.gcode',
      ),
    ).toEqual({ kind: 'selected', name: 'Metadata/plate_١.gcode' })
  })

  it('falls back only to a sole candidate when the hint is absent or missing', () => {
    expect(
      selectPlateArchiveMember(
        ['notes.txt', 'Metadata/plate_2.gcode'],
        'job.gcode',
      ),
    ).toEqual({ kind: 'selected', name: 'Metadata/plate_2.gcode' })
    expect(
      selectPlateArchiveMember(['Metadata/plate_2.gcode'], 'plate_3.gcode'),
    ).toEqual({ kind: 'selected', name: 'Metadata/plate_2.gcode' })
    expect(
      selectPlateArchiveMember(
        ['Metadata/plate_1.gcode', 'Metadata/plate_2.gcode'],
        'plate_3.gcode',
      ),
    ).toEqual({ kind: 'unavailable', reason: 'ambiguous' })
    expect(
      selectPlateArchiveMember(
        ['Metadata/plate_1.gcode', 'Metadata/plate_2.gcode'],
        'job.gcode',
      ),
    ).toEqual({ kind: 'unavailable', reason: 'ambiguous' })
  })

  it('does not match other paths, spelling, case, or suffixes', () => {
    expect(
      selectPlateArchiveMember(
        [
          'metadata/plate_1.gcode',
          'nested/Metadata/plate_1.gcode',
          'Metadata/plate_1.gcode.bak',
          'Metadata/plate_x.gcode',
        ],
        '',
      ),
    ).toEqual({ kind: 'unavailable', reason: 'missing' })
    expect(selectPlateArchiveMember([], '')).toEqual({
      kind: 'unavailable',
      reason: 'missing',
    })
  })

  it('refuses duplicate candidate identity, including a hinted duplicate', () => {
    const duplicates = ['Metadata/plate_1.gcode', 'Metadata/plate_1.gcode']
    expect(selectPlateArchiveMember(duplicates, 'plate_1.gcode')).toEqual({
      kind: 'unavailable',
      reason: 'ambiguous',
    })
    expect(selectPlateArchiveMember(duplicates, 'job.gcode')).toEqual({
      kind: 'unavailable',
      reason: 'ambiguous',
    })
  })

  it('rejects unsafe or malformed input rather than silently choosing a candidate', () => {
    for (const name of [
      '../plate_1.gcode',
      '/absolute',
      'C:/x',
      'a/./b',
      'a\\b',
      'x\0y',
      'x\n',
      '\ud800',
    ]) {
      expect(
        selectPlateArchiveMember(['Metadata/plate_1.gcode', name], ''),
      ).toEqual({ kind: 'refused', reason: 'unsafe-name' })
    }
    expect(selectPlateArchiveMember([''], '')).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
    expect(
      selectPlateArchiveMember(['Metadata/plate_1.gcode'], '../plate_1.gcode'),
    ).toEqual({ kind: 'refused', reason: 'unsafe-name' })
    expect(selectPlateArchiveMember([null] as unknown as string[], '')).toEqual(
      { kind: 'refused', reason: 'invalid-input' },
    )
  })

  it('enforces member count, UTF-8 name bytes, and filename length', () => {
    expect(selectPlateArchiveMember(Array(1024).fill('notes'), '')).toEqual({
      kind: 'unavailable',
      reason: 'missing',
    })
    expect(selectPlateArchiveMember(Array(1025).fill('notes'), '')).toEqual({
      kind: 'refused',
      reason: 'limit',
    })
    expect(
      selectPlateArchiveMember(['x'.repeat(255)], 'x'.repeat(4096)),
    ).toEqual({ kind: 'unavailable', reason: 'missing' })
    expect(selectPlateArchiveMember(['x'.repeat(256)], '')).toEqual({
      kind: 'refused',
      reason: 'limit',
    })
    expect(selectPlateArchiveMember(['é'.repeat(128)], '')).toEqual({
      kind: 'refused',
      reason: 'limit',
    })
    expect(selectPlateArchiveMember([], 'x'.repeat(4097))).toEqual({
      kind: 'refused',
      reason: 'limit',
    })
  })

  it('does not mutate supplied names', () => {
    const names = Object.freeze([
      'Metadata/plate_2.gcode',
      'Metadata/plate_1.gcode',
    ])
    expect(selectPlateArchiveMember(names, 'plate_2')).toEqual({
      kind: 'selected',
      name: 'Metadata/plate_2.gcode',
    })
    expect(names).toEqual(['Metadata/plate_2.gcode', 'Metadata/plate_1.gcode'])
  })
})
