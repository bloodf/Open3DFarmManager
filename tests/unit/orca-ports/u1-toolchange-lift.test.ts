// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import { prepareByObjectToolchangeLift } from '../../../packages/shared/src/orca-u1/u1-toolchange-lift.ts'

const marker = '; u1control: absolute tool-change lift (Snapmaker Orca #958)'

describe('per-object toolchange lift preparation', () => {
  it('uses the profile height for a small hop and preserves surrounding commands', () => {
    expect(
      prepareByObjectToolchangeLift([
        '; print_sequence = by object',
        '; Change Tool0 -> Tool1',
        '; comment',
        'G91',
        'G1 Z1.5 F600',
        'G90',
        'T1',
        'M117 keep',
        '; max_print_height = 240',
      ]),
    ).toEqual({
      kind: 'prepared',
      changes: 1,
      lines: [
        '; print_sequence = by object',
        '; Change Tool0 -> Tool1',
        '; comment',
        marker,
        'G90',
        'G1 Z240 F600',
        'T1',
        'M117 keep',
        '; max_print_height = 240',
      ],
    })
  })

  it('uses the original target above the threshold and formats it like the source', () => {
    expect(
      prepareByObjectToolchangeLift([
        '; print_sequence = by_object',
        '; Change Tool2 -> Tool0',
        'G91',
        'G1 Z10.1234567 F600',
        'G90',
        'T0',
      ]),
    ).toEqual({
      kind: 'prepared',
      changes: 1,
      lines: [
        '; print_sequence = by_object',
        '; Change Tool2 -> Tool0',
        marker,
        'G90',
        'G1 Z10.1235 F600',
        'T0',
      ],
    })
  })

  it('leaves unrelated commands, interrupted blocks, and layer printing intact', () => {
    const lines = [
      '; print_sequence = by object',
      '; Change Tool0 -> Tool1',
      'M117 still executable',
      'G91',
      'G1 Z2 F600',
      'G90',
      'T1',
    ]
    expect(prepareByObjectToolchangeLift(lines)).toEqual({
      kind: 'prepared',
      changes: 0,
      lines,
    })
    expect(
      prepareByObjectToolchangeLift(lines, { print_sequence: 'by layer' }),
    ).toEqual({ kind: 'prepared', changes: 0, lines })
  })

  it('refuses missing height and malformed matching numbers instead of returning a partial transform', () => {
    expect(
      prepareByObjectToolchangeLift([
        '; print_sequence = by object',
        '; Change Tool0 -> Tool1',
        'G91',
        'G1 Z1.5 F600',
        'G90',
      ]),
    ).toEqual({ kind: 'refused', reason: 'missing-height' })
    expect(
      prepareByObjectToolchangeLift([
        '; print_sequence = by object',
        '; max_print_height = 1..2',
      ]),
    ).toEqual({ kind: 'refused', reason: 'invalid-number' })
    expect(
      prepareByObjectToolchangeLift([
        '; print_sequence = by object',
        '; Change Tool0 -> Tool1',
        'G91',
        'G1 Z. F600',
        'G90',
      ]),
    ).toEqual({ kind: 'refused', reason: 'invalid-number' })
  })

  it('bounds input and refuses embedded line breaks', () => {
    expect(prepareByObjectToolchangeLift(['G90\nG91'])).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
    expect(
      prepareByObjectToolchangeLift(['x'.repeat(16 * 1024 * 1024 + 1)]),
    ).toEqual({ kind: 'refused', reason: 'input-limit' })
  })
})
