// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
import { describe, expect, it } from 'vitest'
import {
  checkOrganizerParams,
  OrganizerParamsError,
} from '../../../packages/shared/src/orca-organizer/organizer-params.ts'

const valid = {
  plate: 1,
  spacing: 2,
  step: 30,
  res: 0.5,
  copies: 300,
  center: true,
  refine: false,
  fill: false,
}

describe('organizer parameters', () => {
  it('preserves valid inputs and unknown fields without converting units or numeric strings', () => {
    const params = {
      ...valid,
      spacing: '1_0.5',
      step: 0,
      res: '0.001',
      copies: 1,
      extra: 'kept',
    }
    expect(checkOrganizerParams(params)).toBe(params)
    expect(params).toEqual({
      plate: 1,
      spacing: '1_0.5',
      step: 0,
      res: '0.001',
      copies: 1,
      center: true,
      refine: false,
      fill: false,
      extra: 'kept',
    })
  })
  it.each([
    ['spacing', -1, 'bad_number'],
    ['spacing', true, 'bad_number'],
    ['spacing', ' ', 'bad_number'],
    ['step', -0.01, 'bad_step'],
    ['step', Infinity, 'bad_step'],
    ['res', 0, 'bad_res'],
    ['res', NaN, 'bad_res'],
    ['copies', 0, 'bad_copies'],
    ['copies', 301, 'bad_copies'],
    ['copies', 1.5, 'bad_copies'],
    ['copies', true, 'bad_copies'],
  ])('rejects %s=%s with %s', (field, value, code) => {
    try {
      checkOrganizerParams({ ...valid, [field]: value })
      throw new Error('accepted')
    } catch (error) {
      expect(error).toBeInstanceOf(OrganizerParamsError)
      expect(error).toMatchObject({ code })
    }
  })
  it.each([
    ['plate', 0],
    ['plate', true],
    ['plate', 1.5],
    ['center', 1],
    ['refine', 'false'],
    ['fill', null],
  ])('rejects %s=%s', (field, value) => {
    expect(() => checkOrganizerParams({ ...valid, [field]: value })).toThrow(
      RangeError,
    )
  })
  it('checks fields in upstream order', () => {
    expect(() =>
      checkOrganizerParams({ ...valid, plate: 0, spacing: -1 }),
    ).toThrow('plate')
    expect(() =>
      checkOrganizerParams({ ...valid, spacing: -1, step: -1 }),
    ).toThrow('spacing')
  })
})
