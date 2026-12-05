// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/spoolman_sync.py
// Literal parity fixtures: expected values were produced by running the pinned upstream
// functions with stubbed settings, notices and sends. Synthetic values, no hardware captures.
import { describe, expect, test } from 'vitest'
import {
  CalibrationSettingsError,
  answer_calibration,
  answer_calibration_done,
  calibration_asks,
  calibration_mode,
  offer_calibration,
  parse_calibration_mode,
  type CalibrationSettings,
  type CalibrationSettingsPatch,
} from '../../../packages/shared/src/orca-spooler/spooler-calibration-offers.ts'

const apply = (
  settings: CalibrationSettings,
  patch: CalibrationSettingsPatch | null,
) => (patch === null ? settings : { ...settings, ...patch })

const notice = (name: string) => ({
  kind: 'notice',
  level: 'info',
  template:
    'Spooler: {name} has new calibrated values. Open Spooler to save them to Spoolman or skip them.',
  params: { name },
})

describe('parse_calibration_mode and calibration_mode', () => {
  test('only the exact known modes pass; anything else reads as ask', () => {
    expect(parse_calibration_mode('never')).toBe('never')
    expect(parse_calibration_mode('auto')).toBe('auto')
    expect(parse_calibration_mode('ask')).toBe('ask')
    expect(parse_calibration_mode('AUTO')).toBe('ask')
    expect(parse_calibration_mode(' auto')).toBe('ask')
    expect(parse_calibration_mode(['auto'])).toBe('ask')
    expect(parse_calibration_mode(undefined)).toBe('ask')
  })

  test('reads save_calibration from the settings snapshot', () => {
    expect(calibration_mode({})).toBe('ask')
    expect(calibration_mode({ save_calibration: 'auto' })).toBe('auto')
    expect(calibration_mode({ save_calibration: null })).toBe('ask')
  })
})

describe('calibration_asks', () => {
  test('drops invalid pairs, unknown keys and emptied sets; keeps order; stringifies like Python', () => {
    const settings = {
      calibration_asks: {
        'PLA Basic': {
          pressure_advance: ['0.04', '0.02'],
          filament_flow_ratio: [0.98, 1],
          nozzle_temperature: [215, null],
          enable_pressure_advance: [true, false],
          bogus_key: ['1', '2'],
          fan_min_speed: ['1', '2', '3'],
          fan_max_speed: '100',
        },
        Empty: { bogus: ['1', '2'] },
        NotDict: ['x'],
        PETG: {
          filament_max_volumetric_speed: [1e-5, 12.5],
          textured_plate_temp_initial_layer: ['70', '65'],
          filament_notes: [['a', "b'"], { k: 'x\ny' }],
        },
        Big: { filament_density: [1e16, 1e-4] },
      },
    }
    expect(calibration_asks(settings)).toEqual([
      {
        name: 'PLA Basic',
        changes: [
          {
            key: 'enable_pressure_advance',
            old: 'False',
            new: 'True',
            unit: '',
          },
          { key: 'filament_flow_ratio', old: '1', new: '0.98', unit: '' },
          { key: 'nozzle_temperature', old: 'None', new: '215', unit: '°C' },
          { key: 'pressure_advance', old: '0.02', new: '0.04', unit: '' },
        ],
      },
      {
        name: 'PETG',
        changes: [
          {
            key: 'filament_max_volumetric_speed',
            old: '12.5',
            new: '1e-05',
            unit: 'mm³/s',
          },
          {
            key: 'filament_notes',
            old: "{'k': 'x\\ny'}",
            new: `['a', "b'"]`,
            unit: '',
          },
          {
            key: 'textured_plate_temp_initial_layer',
            old: '65',
            new: '70',
            unit: '°C',
          },
        ],
      },
      {
        name: 'Big',
        changes: [
          {
            key: 'filament_density',
            old: '0.0001',
            new: '1e+16',
            unit: 'g/cm³',
          },
        ],
      },
    ])
  })

  test('a non-mapping store or no store means nothing is waiting', () => {
    expect(calibration_asks({ calibration_asks: [['PLA', {}]] })).toEqual([])
    expect(calibration_asks({})).toEqual([])
  })
})

describe('offer_calibration', () => {
  const old = { Old: { pressure_advance: ['0.03', '0.02'] } }

  test('a new set is stored as the newest and announced', () => {
    const settings = { calibration_asks: old }
    const result = offer_calibration(settings, 'New', {
      filament_flow_ratio: ['0.97', '1'],
    })
    expect(result.status).toBe('offered')
    if (result.status !== 'offered') return
    const after = apply(settings, result.patch)
    expect(after).toEqual({
      calibration_asks: {
        Old: { pressure_advance: ['0.03', '0.02'] },
        New: { filament_flow_ratio: ['0.97', '1'] },
      },
    })
    expect(Object.keys(after.calibration_asks as object)).toEqual([
      'Old',
      'New',
    ])
    expect(result.effects).toEqual([
      notice('New'),
      {
        kind: 'plate_message',
        message: {
          type: 'calibration',
          asks: [
            {
              name: 'Old',
              changes: [
                { key: 'pressure_advance', old: '0.02', new: '0.03', unit: '' },
              ],
            },
            {
              name: 'New',
              changes: [
                { key: 'filament_flow_ratio', old: '1', new: '0.97', unit: '' },
              ],
            },
          ],
        },
      },
    ])
  })

  test('the same set already waiting is left alone', () => {
    const settings = {
      calibration_asks: { New: { filament_flow_ratio: ['0.97', '1'] }, ...old },
    }
    expect(
      offer_calibration(settings, 'New', {
        filament_flow_ratio: ['0.97', '1'],
      }),
    ).toEqual({
      status: 'unchanged',
    })
  })

  test('a changed set replaces the waiting one and moves to the end', () => {
    const settings = {
      calibration_asks: { New: { filament_flow_ratio: ['0.97', '1'] }, ...old },
    }
    const result = offer_calibration(settings, 'New', {
      filament_flow_ratio: ['0.96', '1'],
    })
    if (result.status !== 'offered') throw new Error('expected an offer')
    const after = apply(settings, result.patch)
    expect(Object.keys(after.calibration_asks as object)).toEqual([
      'Old',
      'New',
    ])
    expect(after.calibration_asks).toEqual({
      Old: { pressure_advance: ['0.03', '0.02'] },
      New: { filament_flow_ratio: ['0.96', '1'] },
    })
  })

  test('skipped values are not asked again until the new values change', () => {
    const skipped = {
      calibration_skipped: { New: { filament_flow_ratio: '0.97' } },
    }
    // Only the new values are remembered: a different old value is still the skipped set.
    expect(
      offer_calibration(skipped, 'New', {
        filament_flow_ratio: ['0.97', '0.5'],
      }),
    ).toEqual({
      status: 'unchanged',
    })
    const result = offer_calibration(skipped, 'New', {
      filament_flow_ratio: ['0.98', '0.97'],
    })
    if (result.status !== 'offered') throw new Error('expected an offer')
    expect(apply(skipped, result.patch)).toEqual({
      calibration_skipped: { New: { filament_flow_ratio: '0.97' } },
      calibration_asks: { New: { filament_flow_ratio: ['0.98', '0.97'] } },
    })
  })

  test('a falsy skipped value reads as none; a truthy non-mapping raises without writing', () => {
    const empty = offer_calibration({ calibration_skipped: [] }, 'New', {
      filament_flow_ratio: ['0.98', '0.97'],
    })
    expect(empty.status).toBe('offered')
    let caught: unknown
    try {
      offer_calibration({ calibration_skipped: ['New'] }, 'New', {
        filament_flow_ratio: ['0.98', '0.97'],
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(CalibrationSettingsError)
    expect((caught as CalibrationSettingsError).writtenPatch).toBeNull()
  })

  test('a set with an unknown key never matches the filtered stored copy, so it is re-offered', () => {
    const changes = {
      filament_flow_ratio: ['0.97', '1'],
      bogus: ['1', '2'],
    } as const
    const settings = { calibration_asks: { New: changes } }
    const result = offer_calibration(settings, 'New', changes)
    if (result.status !== 'offered') throw new Error('expected an offer')
    expect(apply(settings, result.patch)).toEqual({
      calibration_asks: {
        New: { filament_flow_ratio: ['0.97', '1'], bogus: ['1', '2'] },
      },
    })
    expect(result.effects[1]).toEqual({
      kind: 'plate_message',
      message: {
        type: 'calibration',
        asks: [
          {
            name: 'New',
            changes: [
              { key: 'filament_flow_ratio', old: '1', new: '0.97', unit: '' },
            ],
          },
        ],
      },
    })
  })

  test('an empty set is stored and announced, but lists nothing; an empty skip matches it', () => {
    const result = offer_calibration({}, 'X', {})
    if (result.status !== 'offered') throw new Error('expected an offer')
    expect(result.patch).toEqual({ calibration_asks: { X: {} } })
    expect(result.effects).toEqual([
      notice('X'),
      { kind: 'plate_message', message: { type: 'calibration', asks: [] } },
    ])
    expect(
      offer_calibration({ calibration_skipped: { X: {} } }, 'X', {}),
    ).toEqual({
      status: 'unchanged',
    })
  })
})

describe('answer_calibration', () => {
  const two = {
    A: { pressure_advance: ['0.04', '0.02'] },
    B: { fan_min_speed: ['30', '20'] },
  }
  const asksB = {
    type: 'calibration',
    asks: [
      {
        name: 'B',
        changes: [{ key: 'fan_min_speed', old: '20', new: '30', unit: '%' }],
      },
    ],
  }

  test('Skip removes the set and remembers its new values', () => {
    const settings = {
      calibration_asks: two,
      calibration_skipped: { Z: { x: '1' } },
    }
    const result = answer_calibration(settings, {
      type: 'calibration_skip',
      name: 'A',
    })
    expect(result.status).toBe('answered')
    expect(apply(settings, result.patch)).toEqual({
      calibration_asks: { B: { fan_min_speed: ['30', '20'] } },
      calibration_skipped: { Z: { x: '1' }, A: { pressure_advance: '0.04' } },
    })
    if (result.status !== 'answered') return
    expect(result.effects).toEqual([{ kind: 'post', message: asksB }])
  })

  test('an answer for a set that is not waiting changes nothing and replies with the list', () => {
    const settings = { calibration_asks: { A: two.A } }
    const result = answer_calibration(settings, {
      type: 'calibration_skip',
      name: 'Q',
    })
    expect(result).toEqual({
      status: 'answered',
      name: 'Q',
      patch: null,
      effects: [
        {
          kind: 'post',
          message: {
            type: 'calibration',
            asks: [
              {
                name: 'A',
                changes: [
                  {
                    key: 'pressure_advance',
                    old: '0.02',
                    new: '0.04',
                    unit: '',
                  },
                ],
              },
            ],
          },
        },
      ],
    })
  })

  test('Skip with a truthy non-mapping skipped value raises after taking the set off the list', () => {
    let caught: unknown
    try {
      answer_calibration(
        { calibration_asks: { A: two.A }, calibration_skipped: ['A'] },
        { type: 'calibration_skip', name: 'A' },
      )
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(CalibrationSettingsError)
    expect((caught as CalibrationSettingsError).writtenPatch).toEqual({
      calibration_asks: {},
    })
  })

  test('a missing name reads as "" and a numeric name as its text', () => {
    const blank = answer_calibration(
      { calibration_asks: { '': two.A } },
      { type: 'calibration_skip', name: null },
    )
    expect(blank.name).toBe('')
    expect(blank.patch).toEqual({
      calibration_asks: {},
      calibration_skipped: { '': { pressure_advance: '0.04' } },
    })
    const numeric = answer_calibration(
      { calibration_asks: { '7': two.A } },
      { type: 'calibration_skip', name: 7 },
    )
    expect(numeric.name).toBe('7')
    expect(numeric.patch).toEqual({
      calibration_asks: {},
      calibration_skipped: { '7': { pressure_advance: '0.04' } },
    })
  })

  test('Save takes the set off the list and asks for a send; success forgets an earlier Skip', () => {
    const settings = {
      calibration_asks: two,
      calibration_skipped: { A: { pressure_advance: '0.05' }, Z: { x: '1' } },
    }
    const result = answer_calibration(settings, {
      type: 'calibration_save',
      name: 'A',
    })
    if (result.status !== 'send') throw new Error('expected a send')
    expect(result.name).toBe('A')
    expect(result.changes).toEqual({ pressure_advance: ['0.04', '0.02'] })
    const sending = apply(settings, result.patch)
    expect(sending.calibration_asks).toEqual({
      B: { fan_min_speed: ['30', '20'] },
    })

    const sent = { type: 'sent', ok: true, text: 'ok' }
    const done = answer_calibration_done(
      sending,
      result.name,
      result.changes,
      sent,
    )
    expect(apply(sending, done.patch)).toEqual({
      calibration_asks: { B: { fan_min_speed: ['30', '20'] } },
      calibration_skipped: { Z: { x: '1' } },
    })
    expect(done.effects).toEqual([
      { kind: 'post', message: sent },
      { kind: 'post', message: asksB },
    ])
  })

  test('a failed send puts the set back as the newest', () => {
    const settings = { calibration_asks: two }
    const result = answer_calibration(settings, { name: 'A' })
    if (result.status !== 'send') throw new Error('expected a send')
    const sending = apply(settings, result.patch)
    const sent = { type: 'sent', ok: false, text: 'down' }
    const done = answer_calibration_done(sending, 'A', result.changes, sent)
    const after = apply(sending, done.patch)
    expect(after).toEqual({
      calibration_asks: {
        B: { fan_min_speed: ['30', '20'] },
        A: { pressure_advance: ['0.04', '0.02'] },
      },
    })
    expect(Object.keys(after.calibration_asks as object)).toEqual(['B', 'A'])
    expect(done.effects[1]).toEqual({
      kind: 'post',
      message: {
        type: 'calibration',
        asks: [
          asksB.asks[0],
          {
            name: 'A',
            changes: [
              { key: 'pressure_advance', old: '0.02', new: '0.04', unit: '' },
            ],
          },
        ],
      },
    })
  })

  test('a failed send does not overwrite a newer set offered meanwhile', () => {
    const result = answer_calibration(
      { calibration_asks: { A: two.A } },
      { name: 'A' },
    )
    if (result.status !== 'send') throw new Error('expected a send')
    const meanwhile = {
      calibration_asks: { A: { pressure_advance: ['0.06', '0.04'] } },
    }
    const done = answer_calibration_done(meanwhile, 'A', result.changes, {
      ok: 0,
      text: 'down',
    })
    expect(done.patch).toBeNull()
    expect(done.effects).toEqual([
      { kind: 'post', message: { ok: 0, text: 'down' } },
      {
        kind: 'post',
        message: {
          type: 'calibration',
          asks: [
            {
              name: 'A',
              changes: [
                { key: 'pressure_advance', old: '0.04', new: '0.06', unit: '' },
              ],
            },
          ],
        },
      },
    ])
  })

  test('after a successful send, a corrupt skipped value raises only when it contains the name', () => {
    const changes = { pressure_advance: ['0.04', '0.02'] } as const
    expect(() =>
      answer_calibration_done(
        { calibration_asks: {}, calibration_skipped: 'xAx' },
        'A',
        changes,
        {
          ok: true,
        },
      ),
    ).toThrow(CalibrationSettingsError)
    const absent = answer_calibration_done(
      { calibration_asks: {}, calibration_skipped: ['B'] },
      'A',
      changes,
      { ok: 'yes' },
    )
    expect(absent).toEqual({
      patch: null,
      effects: [
        { kind: 'post', message: { ok: 'yes' } },
        { kind: 'post', message: { type: 'calibration', asks: [] } },
      ],
    })
  })
})
