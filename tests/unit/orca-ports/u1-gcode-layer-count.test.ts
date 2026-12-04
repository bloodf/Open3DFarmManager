// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import { realTotalLayers } from '../../../packages/shared/src/orca-u1/u1-gcode-layer-count.ts'

describe('U1 real total layers', () => {
  it('counts both slicer markers and changes only the last total field on each stats line', () => {
    expect(
      realTotalLayers([
        '; print_sequence = by layer',
        'G1 X2 Y3',
        '; CHANGE_LAYER',
        ' ; LAYER_CHANGE ',
        'SET_PRINT_STATS_INFO TOTAL_LAYER=98 CURRENT_LAYER=1 TOTAL_LAYER=99 ; keep',
        '  set_print_stats_info TOTAL_LAYER=5 EXTRA=2',
        'M117 TOTAL_LAYER=8',
      ]),
    ).toEqual({
      kind: 'updated',
      totalLayers: 2,
      lines: [
        '; print_sequence = by layer',
        'G1 X2 Y3',
        '; CHANGE_LAYER',
        ' ; LAYER_CHANGE ',
        'SET_PRINT_STATS_INFO TOTAL_LAYER=98 CURRENT_LAYER=1 TOTAL_LAYER=2 ; keep',
        '  set_print_stats_info TOTAL_LAYER=2 EXTRA=2',
        'M117 TOTAL_LAYER=8',
      ],
    })
  })

  it('preserves trailing comments and ignores a total field found only in a comment', () => {
    expect(
      realTotalLayers([
        '; CHANGE_LAYER',
        'SET_PRINT_STATS_INFO TOTAL_LAYER=8 ; TOTAL_LAYER=99',
        'SET_PRINT_STATS_INFO CURRENT_LAYER=1 ; TOTAL_LAYER=42',
        'G1 X3 ; TOTAL_LAYER=55',
      ]),
    ).toEqual({
      kind: 'updated',
      totalLayers: 1,
      lines: [
        '; CHANGE_LAYER',
        'SET_PRINT_STATS_INFO TOTAL_LAYER=1 ; TOTAL_LAYER=99',
        'SET_PRINT_STATS_INFO CURRENT_LAYER=1 ; TOTAL_LAYER=42',
        'G1 X3 ; TOTAL_LAYER=55',
      ],
    })
    const lines = ['; CHANGE_LAYER', 'SET_PRINT_STATS_INFO ; TOTAL_LAYER=42']
    expect(realTotalLayers(lines)).toEqual({
      kind: 'unchanged',
      lines,
      reason: 'no-target',
    })
  })

  it('leaves by-object jobs alone using the last sequence metadata', () => {
    const lines = [
      '; print_sequence = by layer',
      '; print_sequence = by_object',
      '; CHANGE_LAYER',
      'SET_PRINT_STATS_INFO TOTAL_LAYER=10',
    ]
    expect(realTotalLayers(lines)).toEqual({
      kind: 'unchanged',
      lines,
      reason: 'by-object',
    })
    expect(realTotalLayers(lines, { print_sequence: 'by layer' })).toEqual({
      kind: 'updated',
      totalLayers: 1,
      lines: [
        '; print_sequence = by layer',
        '; print_sequence = by_object',
        '; CHANGE_LAYER',
        'SET_PRINT_STATS_INFO TOTAL_LAYER=1',
      ],
    })
  })

  it('retains files with no markers or no eligible target', () => {
    const noLayers = ['G1 X1', 'SET_PRINT_STATS_INFO TOTAL_LAYER=9']
    const noTarget = [
      '; LAYER_CHANGE',
      'SET_PRINT_STATS_INFO TOTAL_LAYER=bad',
      'G1 X2',
    ]
    expect(realTotalLayers(noLayers)).toEqual({
      kind: 'unchanged',
      lines: noLayers,
      reason: 'no-layers',
    })
    expect(realTotalLayers(noTarget)).toEqual({
      kind: 'unchanged',
      lines: noTarget,
      reason: 'no-target',
    })
  })

  it('refuses malformed height metadata and oversized input without partial output', () => {
    expect(
      realTotalLayers(['; max_print_height = 1.2.3', '; CHANGE_LAYER']),
    ).toEqual({ kind: 'refused', reason: 'invalid-max-print-height' })
    expect(realTotalLayers(['x'.repeat(65537)])).toEqual({
      kind: 'refused',
      reason: 'input-too-large',
    })
    expect(
      realTotalLayers([
        'x'.repeat(65536),
        '; CHANGE_LAYER',
        'SET_PRINT_STATS_INFO TOTAL_LAYER=3',
      ]).kind,
    ).toBe('updated')
  })
})
