// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  plan,
  validName,
  validNames,
  validVideoName,
  videoRows,
} from '../../../packages/shared/src/orca-kobra/kobra-file-plans'

describe('Kobra file plans', () => {
  it('validates unchanged names and limits before deduplication', () => {
    expect(validName(' print.gcode ')).toBe(' print.gcode ')
    expect(validName('😀'.repeat(255))).toBe('😀'.repeat(255))
    for (const v of [
      '',
      ' ',
      '.',
      '..',
      'a/b',
      'a\\b',
      'a\n',
      'a\x7f',
      'x'.repeat(256),
      null,
    ])
      expect(() => validName(v)).toThrow()
    expect(validNames(['a', 'b', 'a'])).toEqual(['a', 'b'])
    expect(validNames(Array(200).fill('a'))).toEqual(['a'])
    expect(() => validNames(Array(201).fill('a'))).toThrow()
    expect(() => validNames([])).toThrow()
    expect(validVideoName('PRINT.MP4')).toBe('PRINT.MP4')
    for (const v of ['.mp4', 'x.mov', '../a.mp4'])
      expect(() => validVideoName(v)).toThrow()
  })
  it('keeps valid video rows and their units', () => {
    expect(
      videoRows([
        {
          filename: 'a.MP4',
          name: '  print  ',
          created: 123,
          duration: 2.5,
          size: 42,
        },
        { filename: 'b.mp4', name: ' ', duration: -1, created: true },
        { filename: '../bad.mp4' },
        null,
      ]),
    ).toEqual([
      {
        filename: 'a.MP4',
        name: '  print  ',
        created: 123,
        duration: 2.5,
        size: 42,
        empty: false,
      },
      {
        filename: 'b.mp4',
        name: 'b',
        created: 0,
        duration: -1,
        size: 0,
        empty: true,
      },
    ])
    expect(videoRows(null)).toEqual([])
  })
  it('plans metadata and actual slot fallback without commanding a printer', () => {
    const slots = [
      {
        status: 5,
        box_id: 0,
        global_index: 1,
        type: ' PLA ',
        color: [300, -1, 12.9],
      },
      { status: 5, box_id: 0, global_index: 3, type: 'PETG', color: [1, 2, 3] },
      { status: 0, box_id: 0, global_index: 4, type: 'ABS', color: [] },
    ]
    expect(
      plan(
        {
          printer_model: 'Anycubic Kobra X 0.4 nozzle',
          estimated_time_s: 3.9,
          layer_count: -1,
          total_filament_used: 2.675,
          nozzle_diameter: 1.125,
          print_parameters: {
            basic_info: { layer_height: 0.2 },
            temperatures: { nozzle_temp: 210.9, bed_temp: true },
          },
          paint_infos: [
            {
              paint_index: 1,
              material_type: ' pla ',
              paint_color: [255, 0, 1],
              filament_used: 1.235,
            },
            { paint_index: 2, material_type: 'PLA' },
            { paint_index: 4 },
            { paint_index: true },
          ],
        },
        slots,
        'ace_hub',
      ),
    ).toEqual({
      info: {
        estimated_s: 3,
        layers: null,
        filament_g: 2.67,
        layer_height: 0.2,
        nozzle_temp: 210,
        bed_temp: null,
        nozzle: 1.12,
        printer_model: 'Anycubic Kobra X 0.4 nozzle',
        model_ok: true,
      },
      materials: [
        {
          paint_index: 1,
          material: 'PLA',
          colour: '#FF0001',
          grams: 1.24,
          slot: 1,
          slot_type: ' PLA ',
          slot_colour: '#FF000C',
          check: 'ok',
        },
        {
          paint_index: 2,
          material: 'PLA',
          colour: '',
          grams: 0,
          slot: 3,
          slot_type: 'PETG',
          slot_colour: '#010203',
          check: 'differs',
        },
        {
          paint_index: 4,
          material: '',
          colour: '',
          grams: 0,
          slot: null,
          slot_type: '',
          slot_colour: '',
          check: 'missing',
        },
      ],
    })
    expect(
      plan(
        { printer_model: 'Other', paint_infos: [{ paint_index: 0 }] },
        [],
        'external',
        '',
        'unknown',
      ),
    ).toEqual({
      info: {
        estimated_s: null,
        layers: null,
        filament_g: null,
        layer_height: null,
        nozzle_temp: null,
        bed_temp: null,
        nozzle: null,
        printer_model: 'Other',
        model_ok: true,
      },
      materials: [
        {
          paint_index: 0,
          material: '',
          colour: '',
          grams: 0,
          slot: null,
          slot_type: '',
          slot_colour: '',
          check: 'missing',
        },
      ],
    })
    expect(
      plan({ printer_model: 'Kobra 3' }, [], 'external').info.model_ok,
    ).toBe(false)
  })
})
