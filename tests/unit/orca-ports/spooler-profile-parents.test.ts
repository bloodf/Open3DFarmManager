// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  parentPrinterCompatibility,
  selectProfileParents,
} from '../../../packages/shared/src/orca-spooler/spooler-profile-parents'

describe('filament profile parents', () => {
  it('filters and keeps source order, splits config and takes the last type per exact base', () => {
    expect(
      selectProfileParents([
        {
          name: 'Generic PLA @A',
          isSystem: true,
          isDefault: false,
          compatiblePrinters: '"Printer A";"Printer B"',
          filamentVendor: 'Generic;Other',
          filamentType: 'PLA;PETG',
        },
        { name: 'fdm_root', isSystem: true, isDefault: false },
        { name: 'PLA @Base', isSystem: true, isDefault: false },
        { name: 'PLA base', isSystem: true, isDefault: false },
        { name: 'Template PLA', isSystem: true, isDefault: false },
        { name: 'user', isSystem: false, isDefault: false },
        { name: 'default', isSystem: true, isDefault: true },
        {
          name: 'conditional',
          isSystem: true,
          isDefault: false,
          compatiblePrintersCondition: 'printer_model == X',
        },
        {
          name: 'Generic PLA @B',
          isSystem: true,
          isDefault: false,
          filamentType: 'PETG',
        },
        { name: 'alpha', isSystem: true, isDefault: false },
      ]),
    ).toEqual({
      kind: 'ok',
      candidates: [
        {
          name: 'Generic PLA @A',
          vendor: 'Generic',
          type: 'PLA',
          printers: ['Printer A', 'Printer B'],
          printerFacts: 'listed',
          materialFacts: 'known',
        },
        {
          name: 'Generic PLA @B',
          vendor: '',
          type: 'PETG',
          printers: [],
          printerFacts: 'unspecified',
          materialFacts: 'known',
        },
        {
          name: 'alpha',
          vendor: '',
          type: '',
          printers: [],
          printerFacts: 'unspecified',
          materialFacts: 'unknown',
        },
      ],
      bases: [
        { name: 'alpha', type: '' },
        { name: 'Generic PLA', type: 'PETG' },
      ],
    })
  })
  it('keeps listed printer identity exact and reports missing facts as unknown', () => {
    const result = selectProfileParents([
      {
        name: 'PLA',
        isSystem: true,
        isDefault: false,
        compatiblePrinters: 'A;B',
        compatiblePrintersCondition: 'ignored when listed',
      },
      { name: 'Other', isSystem: true, isDefault: false },
    ])
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    const first = result.candidates[0]
    const second = result.candidates[1]
    if (!first || !second) throw new Error('missing candidates')
    expect([
      parentPrinterCompatibility(first, 'A'),
      parentPrinterCompatibility(first, 'a'),
      parentPrinterCompatibility(first, null),
      parentPrinterCompatibility(second, 'A'),
    ]).toEqual([
      { kind: 'ok', compatibility: 'compatible' },
      { kind: 'ok', compatibility: 'incompatible' },
      { kind: 'ok', compatibility: 'unknown' },
      { kind: 'ok', compatibility: 'unknown' },
    ])
    expect(
      parentPrinterCompatibility({ ...first, printers: null }, 'A'),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(
      parentPrinterCompatibility(
        { ...first, printerFacts: 'unspecified' },
        'A',
      ),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(parentPrinterCompatibility(first, 'x'.repeat(4097))).toEqual({
      kind: 'refused',
      reason: 'limit-exceeded',
    })
    expect(
      parentPrinterCompatibility(
        { ...first, printers: Array(4097).fill('A') },
        'A',
      ),
    ).toEqual({ kind: 'refused', reason: 'limit-exceeded' })
  })
  it('refuses malformed values and bounded oversized input', () => {
    expect(selectProfileParents(null)).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
    expect(
      selectProfileParents([{ name: '', isSystem: true, isDefault: false }]),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(
      selectProfileParents([{ name: 'x', isSystem: 'true', isDefault: false }]),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(
      selectProfileParents([
        { name: 'x', isSystem: true, isDefault: false, filamentType: ['PLA'] },
      ]),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(selectProfileParents(Array(10001).fill(null))).toEqual({
      kind: 'refused',
      reason: 'limit-exceeded',
    })
    expect(
      selectProfileParents([
        { name: 'x'.repeat(4097), isSystem: true, isDefault: false },
      ]),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(selectProfileParents([])).toEqual({
      kind: 'ok',
      candidates: [],
      bases: [],
    })
  })
})
