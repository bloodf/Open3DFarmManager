// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import {
  OrganizerPlanError,
  organizerErrorArgs,
  organizerErrorEn,
  organizerFailureText,
  organizerResultMsg,
} from '../../../packages/shared/src/orca-organizer/organizer-result-status'

describe('organizer result status', () => {
  it('maps structured and unexpected errors', () => {
    expect(
      organizerErrorArgs(
        new OrganizerPlanError('bad', 'bad_copies', { max: 300 }),
      ),
    ).toEqual({ code: 'bad_copies', max: 300 })
    expect(organizerErrorArgs(new Error('bad'))).toEqual({ code: 'unexpected' })
    expect(organizerErrorEn({ code: 'bad_copies', max: 300 })).toEqual([
      'The number of copies must be a whole number from 1 to 300.',
      'Enter a number of copies such as 10, or leave it empty to fill the plate, and try again.',
    ])
    expect(
      organizerErrorEn({ code: 'plate_gone', plate: 2, plates: 1 })[0],
    ).toBe('Plate 2 does not exist: the project has 1 plate.')
    expect(
      organizerErrorEn({ code: 'plate_gone', plate: 2, plates: 0 })[0],
    ).toBe('Plate 2 does not exist: the project has 0 plates.')
    expect(organizerErrorEn({ code: 'bed_small', res: 0.5 })[0]).toBe(
      'The bed is smaller than the 0.5 mm grid used to place parts.',
    )
    expect(() => organizerErrorEn({ code: 'bad_copies' })).toThrow()
  })
  it('includes details only for unknown errors', () => {
    expect(
      organizerFailureText(
        'arrange',
        'Plate 1',
        { code: 'no_model' },
        'secret',
      ),
    ).toBe(
      'Plate 1: could not arrange.\nThe project file has no 3D model.\nNext: Save the project again in OrcaSlicer and retry.',
    )
    expect(
      organizerFailureText('fill', 'Plate 1', { code: 'unknown' }, 'oops'),
    ).toBe(
      'Plate 1: could not fill.\nSomething unexpected went wrong.\nNext: Try again. If it keeps happening, the details below help to diagnose it.\nDetails: oops',
    )
  })
  it('maps result boundaries and copies unplaced names', () => {
    const report = {
      placed: 2,
      added: 0,
      primeTower: false,
      spacing: 2,
      unplaced: ['part'],
    }
    const result = organizerResultMsg(report, {
      copies: 0,
      spacing: 2,
      step: 0,
    })
    expect(result).toEqual({
      placed: 2,
      added: 0,
      by_object: {},
      limit: false,
      max: 0,
      tower: false,
      clearance: null,
      keep: true,
      right: false,
      unplaced: ['part'],
    })
    expect(result.unplaced).not.toBe(report.unplaced)
    expect(
      organizerResultMsg(
        {
          ...report,
          added: 3,
          addedByObject: { part: 3 },
          primeTower: true,
          spacing: 4,
        },
        { copies: 3, spacing: 2, step: 90 },
      ),
    ).toEqual({
      placed: 2,
      added: 3,
      by_object: { part: 3 },
      limit: true,
      max: 3,
      tower: true,
      clearance: 4,
      keep: false,
      right: true,
      unplaced: ['part'],
    })
  })
})
