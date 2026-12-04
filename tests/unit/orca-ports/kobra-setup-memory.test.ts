// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  cleanKobraSetupMemory,
  rememberedKobraSetupFor,
  rememberKobraSetup,
  kobraTrayList,
} from '../../../packages/shared/src/orca-kobra/kobra-setup-memory'

describe('Kobra setup memory', () => {
  it('cleans malformed options, truncates printer names, and rejects a malformed root', () => {
    expect(
      cleanKobraSetupMemory({
        printer: { auto_leveling: true, timelapse: 1, unknown: false },
        '': {},
        bad: null,
        ['x'.repeat(121)]: { flow_calibration: false },
      }),
    ).toEqual({
      ok: true,
      memory: {
        printer: { auto_leveling: true },
        ['x'.repeat(120)]: { flow_calibration: false },
      },
    })
    expect(cleanKobraSetupMemory([])).toEqual({
      ok: false,
      reason: 'invalid-memory',
    })
  })

  it('keeps the last 16 input entries before dropping malformed ones', () => {
    const value = Object.fromEntries(
      Array.from({ length: 17 }, (_, index) => [
        `p${index}`,
        index === 16 ? null : { timelapse: true },
      ]),
    )
    const result = cleanKobraSetupMemory(value)
    expect(result.ok && Object.keys(result.memory)).toEqual([
      'p1',
      'p2',
      'p3',
      'p4',
      'p5',
      'p6',
      'p7',
      'p8',
      'p9',
      'p10',
      'p11',
      'p12',
      'p13',
      'p14',
      'p15',
    ])
  })

  it('replaces old options instead of reusing stale values and moves the printer to newest', () => {
    const result = rememberKobraSetup(
      { first: { timelapse: true }, second: { auto_leveling: true } },
      'first',
      { flow_calibration: 1, timelapse: [], ignored: true },
    )
    expect(result).toEqual({
      ok: true,
      memory: {
        second: { auto_leveling: true },
        first: { flow_calibration: true, timelapse: false },
      },
    })
    if (!result.ok) throw new Error(result.reason)
    expect(Object.keys(result.memory)).toEqual(['second', 'first'])
    expect(rememberedKobraSetupFor(result.memory, 'first')).toEqual({
      flow_calibration: true,
      timelapse: false,
    })
    expect(rememberedKobraSetupFor(result.memory, 'missing')).toEqual({})
  })

  it('refuses printer keys whose insertion order JavaScript cannot preserve', () => {
    expect(
      cleanKobraSetupMemory({ '2': { timelapse: true }, printer: {} }),
    ).toEqual({ ok: false, reason: 'unordered-printer-key' })
    expect(
      rememberKobraSetup({ printer: {} }, '0', { timelapse: true }),
    ).toEqual({ ok: false, reason: 'unordered-printer-key' })
    expect(rememberKobraSetup({ '12': {} }, 'printer', {})).toEqual({
      ok: false,
      reason: 'unordered-printer-key',
    })
    expect(cleanKobraSetupMemory({ '01': { timelapse: true } })).toEqual({
      ok: true,
      memory: { '01': { timelapse: true } },
    })
  })

  it('refuses oversized input before making a result', () => {
    const oversized = Object.fromEntries(
      Array.from({ length: 4097 }, (_, i) => [`p${i}`, {}]),
    )
    expect(cleanKobraSetupMemory(oversized)).toEqual({
      ok: false,
      reason: 'input-too-large',
    })
    expect(rememberKobraSetup({}, 'printer', oversized)).toEqual({
      ok: false,
      reason: 'input-too-large',
    })
  })

  it('limits remembered printers to the most recent 16', () => {
    const memory = Object.fromEntries(
      Array.from({ length: 16 }, (_, index) => [
        `p${index}`,
        { timelapse: true },
      ]),
    )
    const result = rememberKobraSetup(memory, 'new', { auto_leveling: false })
    expect(result.ok && Object.keys(result.memory)).toEqual([
      'p1',
      'p2',
      'p3',
      'p4',
      'p5',
      'p6',
      'p7',
      'p8',
      'p9',
      'p10',
      'p11',
      'p12',
      'p13',
      'p14',
      'p15',
      'new',
    ])
  })

  it('builds sparse tray lists in project filament order without carrying unselected mappings', () => {
    expect(
      kobraTrayList({
        size: 2,
        trays: { 0: 5, 3: 8 },
        filaments: [
          { index: 3, colour: '#123456', type: 'PLA' },
          { index: 1, colour: '', type: 'unknown' },
        ],
      }),
    ).toEqual({
      ok: true,
      ids: [-1, -1, -1, 8],
      filaments: [
        { colour: '#FFFFFF', type: '' },
        { colour: '', type: 'unknown' },
        { colour: '#FFFFFF', type: '' },
        { colour: '#123456', type: 'PLA' },
      ],
    })
    expect(
      kobraTrayList({
        size: 0,
        trays: {},
        filaments: [{ index: 0, colour: '', type: '' }],
      }),
    ).toEqual({ ok: false, reason: 'invalid-input' })
    expect(kobraTrayList({ size: 4097, trays: {}, filaments: [] })).toEqual({
      ok: false,
      reason: 'input-too-large',
    })
    expect(kobraTrayList({ size: 1, trays: { 0: -2 }, filaments: [] })).toEqual(
      { ok: false, reason: 'invalid-input' },
    )
  })
})
