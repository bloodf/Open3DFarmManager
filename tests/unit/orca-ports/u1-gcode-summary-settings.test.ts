// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import {
  readU1GcodeSettings,
  splitU1GcodeList,
} from '../../../packages/shared/src/orca-u1/u1-gcode-summary-settings'

describe('U1 gcode settings', () => {
  it('uses the last tail value and fills missing keys from the first header value', () => {
    expect(
      readU1GcodeSettings([
        '; key = header',
        '; first = one',
        '; first = two',
        'G1 X1',
        '; key = tail',
        '; key = last',
        '; bad-key = no',
        '; filament used [g] = 1.2',
      ]),
    ).toEqual({ key: 'last', first: 'two', 'filament used [g]': '1.2' })
    const lines = Array.from({ length: 6402 }, () => 'G1')
    lines[0] = '; header = first'
    lines[399] = '; edge = header'
    lines[400] = '; excluded = middle'
    lines[401] = '; excluded = middle'
    lines[402] = '; tail = first'
    lines[6401] = '; header = last'
    expect(readU1GcodeSettings(lines)).toEqual({
      header: 'last',
      edge: 'header',
      tail: 'first',
    })
  })
  it('preserves empty, unknown, and unusual keys safely', () => {
    expect(
      readU1GcodeSettings([
        '; __proto__ = value',
        '; empty = ',
        '; Name (mm) = unknown',
        ' ; ignored = x',
      ]),
    ).toEqual({ ['__proto__']: 'value', empty: '', 'Name (mm)': 'unknown' })
  })
})

describe('U1 gcode list', () => {
  it('keeps name commas and chooses numeric separators', () => {
    expect(splitU1GcodeList(' "PLA, silk"; "PETG" ')).toEqual([
      'PLA, silk',
      'PETG',
    ])
    expect(splitU1GcodeList('1, 2,,3', true)).toEqual(['1', '2', '', '3'])
    expect(splitU1GcodeList('1,2; 3', true)).toEqual(['1,2', '3'])
    expect(splitU1GcodeList('1,2')).toEqual(['1,2'])
  })
  it('preserves upstream empty and boundary behavior', () => {
    expect(splitU1GcodeList(null)).toEqual([])
    expect(splitU1GcodeList(' "" ')).toEqual([])
    expect(splitU1GcodeList(';')).toEqual(['', ''])
    expect(splitU1GcodeList('  " a "  ')).toEqual(['a'])
    expect(splitU1GcodeList(Array(34).fill('x').join(';'))).toHaveLength(34)
  })
})
