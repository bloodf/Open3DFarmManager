// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest'
import { toolChanges } from '../../../packages/shared/src/orca-u1/u1-toolchange-preview'

describe('u1control tool change preview', () => {
  it('counts switches, not selections or the initial tool', () => {
    expect(toolChanges([])).toBe(0)
    expect(toolChanges(['T0', 'T0', 'T1', 'T1', 'T0', 'T2'])).toBe(3)
    expect(toolChanges(['T000', 'T0', 'T01', 'T1'])).toBe(1)
  })

  it('accepts only the upstream line format and ignores other lines', () => {
    expect(
      toolChanges([
        'T0',
        ' T1',
        't1',
        'T-1',
        'T1 X2',
        'T1; comment',
        'T2 ; comment',
        'T3\n',
      ]),
    ).toBe(3)
    expect(
      toolChanges(['T0', 'T1\nextra', 'T2; comment\nextra', 'T3\ufeff', 'T0']),
    ).toBe(0)
    expect(toolChanges(['T0\r\n', 'T1\t; comment\n', 'T2\u001c'])).toBe(2)
  })

  it('compares decimal values without losing integer precision', () => {
    expect(
      toolChanges([
        'T9007199254740992',
        'T9007199254740993',
        'T09007199254740993',
      ]),
    ).toBe(1)
    expect(toolChanges(['T٠١', 'T1', 'T２'])).toBe(1)
    expect(() => toolChanges([`T${'1'.repeat(4301)}`])).toThrow(RangeError)
  })
})
