// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee.

import { describe, expect, it } from 'vitest'
import { holdChoice } from '../../../packages/shared/src/orca-embedder/embedder-hold-choice.ts'

describe('holdChoice', () => {
  const settings = { magnet_grade: 'N42', fridge_surface: 'stainless' } as const

  it('resolves omitted fields independently from Settings and built-in defaults', () => {
    expect(holdChoice({}, {})).toEqual(['N35', 'steel'])
    expect(holdChoice({}, settings)).toEqual(['N42', 'stainless'])
    expect(holdChoice({}, { magnet_grade: 'N52' })).toEqual(['N52', 'steel'])
    expect(holdChoice({ magnet_grade: 'ferrite' }, settings)).toEqual([
      'ferrite',
      'stainless',
    ])
    expect(holdChoice({ fridge_surface: 'board' }, settings)).toEqual([
      'N42',
      'board',
    ])
  })

  it.each([
    ['N35', 'steel'],
    ['N42', 'stainless'],
    ['N52', 'board'],
    ['ferrite', 'steel'],
  ])('uses supported request values %s and %s', (grade, surface) => {
    expect(
      holdChoice({ magnet_grade: grade, fridge_surface: surface }, settings),
    ).toEqual([grade, surface])
  })

  it.each([
    [''],
    [null],
    [undefined],
    [42],
    [false],
    [['N52']],
    ['n52'],
    ['constructor'],
  ])('refuses an explicit invalid magnet grade %j', (magnet_grade) => {
    expect(() => holdChoice({ magnet_grade }, settings)).toThrow(
      expect.objectContaining({
        code: 'bad_request',
        detail: 'magnet_grade is one of N35, N42, N52, ferrite',
      }),
    )
  })

  it.each([
    [''],
    [null],
    [undefined],
    [42],
    [false],
    [['steel']],
    ['glass'],
    ['__proto__'],
  ])('refuses an explicit invalid fridge surface %j', (fridge_surface) => {
    expect(() => holdChoice({ fridge_surface }, settings)).toThrow(
      expect.objectContaining({
        code: 'bad_request',
        detail: 'fridge_surface is one of steel, stainless, board',
      }),
    )
  })
})
