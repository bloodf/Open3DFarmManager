// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  autoMatch,
  colourDistance,
  hex6,
  initialTrays,
} from '../../../packages/shared/src/orca-kobra/kobra-material-auto-match'

const slots = [
  { status: 5, box_id: 0, box_pos: 0, index: 0, type: 'PLA', color: '#FFFFFF' },
  {
    status: 5,
    box_id: 0,
    box_pos: 0,
    index: 1,
    type: 'PLA PLUS',
    color: '#000000',
  },
]
const filaments = [
  { index: 0, type: 'PLA+', colour: '#000000' },
  { index: 1, type: 'PLA', colour: '#FFFFFF' },
  { index: 2, type: 'PETG', colour: '#000000' },
]
describe('Kobra material selection', () => {
  it('normalizes hex, alpha and invalid colours', () => {
    expect(hex6(' ##aabbccdd ')).toBe('#AABBCC')
    expect(hex6('abcxyz')).toBe('')
    expect(colourDistance('#000000', '#FFFFFF')).toBe(1)
    expect(colourDistance('bad', [255, 255, 255])).toBe(0)
  })
  it('matches globally, shares a fallback and preserves usable Orca choices', () => {
    expect(autoMatch(filaments, slots, 'ace_direct')).toEqual({
      kind: 'matched',
      trays: { 0: 1, 1: 0, 2: 1 },
    })
    expect(initialTrays([0, 9, -1], filaments, slots, 'ace_direct')).toEqual({
      kind: 'matched',
      trays: { 0: 0, 1: 0, 2: 1 },
    })
  })
  it('handles unavailable slots and bounds', () => {
    expect(autoMatch(filaments, slots, 'external')).toEqual({
      kind: 'matched',
      trays: { 0: -1, 1: -1, 2: -1 },
    })
    expect(
      autoMatch([{ index: -1, type: 'PLA', colour: null }], slots, 'ace_hub'),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(
      autoMatch(
        Array.from({ length: 257 }, () => filaments[0]!),
        slots,
        'ace_hub',
      ),
    ).toEqual({ kind: 'refused', reason: 'too-many-items' })
  })
})
it('orders ties by filament and tray, and filters all three modes', () => {
  const f = [
    { index: 4, type: 'PLA', colour: [0, 0, 0] },
    { index: 2, type: 'PLA', colour: [0, 0, 0] },
  ]
  const s = [
    {
      status: 5,
      box_id: -1,
      box_pos: 1,
      index: 1,
      type: 'PLA',
      color: [0, 0, 0],
    },
    {
      status: 5,
      box_id: 0,
      box_pos: 0,
      index: 0,
      type: 'PLA SILK',
      color: [0, 0, 0],
    },
    {
      status: 5,
      box_id: 0,
      box_pos: 0,
      index: 2,
      type: 'PLA',
      color: [255, 255, 255],
    },
  ]
  expect(autoMatch(f, s, 'ace_hub')).toEqual({
    kind: 'matched',
    trays: { 2: 5, 4: 2 },
  })
  expect(autoMatch(f, s, 'ace_direct')).toEqual({
    kind: 'matched',
    trays: { 2: 2, 4: 0 },
  })
  expect(autoMatch(f, s, 'external')).toEqual({
    kind: 'matched',
    trays: { 2: 5, 4: 5 },
  })
  expect(initialTrays([0, 0, 0, 0, 0], f, s, 'external')).toEqual({
    kind: 'matched',
    trays: { 2: 5, 4: 5 },
  })
  expect(autoMatch([f[0]!, f[0]!], [s[0]!, s[0]!], 'ace_hub')).toEqual({
    kind: 'matched',
    trays: { 4: 5 },
  })
  expect(colourDistance([0, 0, 0, 5], [255, 255, 255, 7])).toBe(1)
})
it('bounds inputs and accepts the maximum number of filaments', () => {
  expect(hex6('f'.repeat(1025))).toBe('')
  expect(hex6({})).toBe('')
  expect(
    autoMatch(
      [{ index: 0, type: 'x'.repeat(1025), colour: null }],
      slots,
      'ace_hub',
    ),
  ).toEqual({ kind: 'refused', reason: 'invalid-input' })
  expect(
    autoMatch(
      [{ index: 0, type: 'PLA', colour: [NaN, 0, 0] }],
      slots,
      'ace_hub',
    ),
  ).toEqual({ kind: 'refused', reason: 'invalid-input' })
  expect(
    autoMatch(
      [{ index: 0, type: 'PLA', colour: [1e308, 0, 0] }],
      slots,
      'ace_hub',
    ),
  ).toEqual({ kind: 'refused', reason: 'invalid-input' })
  expect(
    autoMatch(
      Array.from({ length: 256 }, () => ({
        index: 0,
        type: 'PLA',
        colour: null,
      })),
      [],
      'ace_hub',
    ),
  ).toEqual({ kind: 'matched', trays: { 0: -1 } })
})
