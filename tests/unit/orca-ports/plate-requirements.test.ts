// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  plateRequirements,
  splitList,
} from '../../../packages/shared/src/orca-spooler/plate-requirements'

describe('plate requirements', () => {
  it('uses the final grams footer and preserves slot identity and order', () => {
    expect(
      plateRequirements(
        ['; filament used [g] = 99', '; filament used [g] = 12.5, 0, 3.25'],
        {
          filament_settings_id: '"PLA Basic";"PETG"',
          filament_colour: '#fff;#000;#abc',
          filament_type: 'PLA;PETG',
          filament_vendor: 'A;B',
          printer_model: 'BAMBU Lab',
        },
      ),
    ).toEqual({
      ok: true,
      slots: [
        {
          n: 1,
          grams: 12.5,
          preset: 'PLA Basic',
          colour: '#fff',
          material: 'PLA',
          vendor: 'A',
          ams: true,
        },
        {
          n: 2,
          grams: 0,
          preset: 'PETG',
          colour: '#000',
          material: 'PETG',
          vendor: 'B',
          ams: true,
        },
        {
          n: 3,
          grams: 3.25,
          preset: null,
          colour: '#abc',
          material: null,
          vendor: null,
          ams: true,
        },
      ],
    })
  })
  it('follows upstream splitting and numeric extraction for malformed text', () => {
    expect(splitList('"a";;""; b ')).toEqual(['a', '', 'b'])
    expect(splitList('a;; b ')).toEqual(['a', '', 'b'])
    expect(
      plateRequirements(['; filament used [g] = -1.5; .5; 1e3'], {
        filament_settings_id: '',
        printer_model: 'Other',
      }),
    ).toEqual({
      ok: true,
      slots: [
        {
          n: 1,
          grams: -1.5,
          preset: '',
          colour: null,
          material: null,
          vendor: null,
          ams: false,
        },
        {
          n: 2,
          grams: 5,
          preset: null,
          colour: null,
          material: null,
          vendor: null,
          ams: false,
        },
        {
          n: 3,
          grams: 1,
          preset: null,
          colour: null,
          material: null,
          vendor: null,
          ams: false,
        },
        {
          n: 4,
          grams: 3,
          preset: null,
          colour: null,
          material: null,
          vendor: null,
          ams: false,
        },
      ],
    })
  })
  it('distinguishes absent and empty data and does not infer usage', () => {
    expect(plateRequirements([' ; filament used [g] = 12'], {})).toEqual({
      ok: true,
      slots: [],
    })
    expect(
      plateRequirements(
        ['; filament used [g] = 1', '; filament used [g] = none'],
        {},
      ),
    ).toEqual({ ok: true, slots: [] })
    expect(
      plateRequirements(['; filament used [g] = 1'], { filament_colour: '' }),
    ).toEqual({
      ok: true,
      slots: [
        {
          n: 1,
          grams: 1,
          preset: null,
          colour: '',
          material: null,
          vendor: null,
          ams: null,
        },
      ],
    })
  })
  it('keeps identical filament identities as distinct ordered slots', () => {
    expect(
      plateRequirements(['; filament used [g] = 4, 7'], {
        filament_settings_id: 'Same;Same',
        filament_colour: '#fff;#fff',
        filament_type: 'PLA;PLA',
        filament_vendor: 'Maker;Maker',
      }),
    ).toEqual({
      ok: true,
      slots: [
        {
          n: 1,
          grams: 4,
          preset: 'Same',
          colour: '#fff',
          material: 'PLA',
          vendor: 'Maker',
          ams: null,
        },
        {
          n: 2,
          grams: 7,
          preset: 'Same',
          colour: '#fff',
          material: 'PLA',
          vendor: 'Maker',
          ams: null,
        },
      ],
    })
  })
  it('refuses invalid and oversized inputs without partial output', () => {
    expect(plateRequirements([1] as unknown as string[], {})).toEqual({
      ok: false,
      reason: 'invalid-input',
    })
    expect(
      plateRequirements([], { filament_type: 5 } as unknown as {}),
    ).toEqual({ ok: false, reason: 'invalid-input' })
    expect(plateRequirements(Array(10001).fill(''), {})).toEqual({
      ok: false,
      reason: 'limit-exceeded',
    })
    expect(plateRequirements(['x'.repeat(1000001)], {})).toEqual({
      ok: false,
      reason: 'limit-exceeded',
    })
    expect(
      plateRequirements(
        ['; filament used [g] = ' + Array(257).fill('1').join(',')],
        {},
      ),
    ).toEqual({ ok: false, reason: 'limit-exceeded' })
    expect(
      plateRequirements([], {
        filament_type: Array(257).fill('PLA').join(';'),
      }),
    ).toEqual({ ok: false, reason: 'limit-exceeded' })
  })
})
