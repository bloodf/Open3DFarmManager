// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc
import { describe, expect, it } from 'vitest'
import { classifyDeniedFields } from '../../../packages/shared/src/orca-calculator/calculator-denied-fields'

describe('calculator export path classification', () => {
  it('classifies whole components and suffixes with both separators and case', () => {
    expect(
      classifyDeniedFields([
        { path: 'exports/report.csv' },
        { path: 'root/CONFIG/report.csv' },
        { path: 'root\\Secrets\\report.html' },
        { path: 'root/a.CoNf/child' },
        { path: 'root/preferences.INI' },
        { path: 'root/certs/report' },
        { path: 'root/secretary/configuration.csv' },
        { path: 'root/conf.csv' },
        { path: '' },
        { path: '/cert//' },
      ]),
    ).toEqual({
      kind: 'success',
      denied: [false, true, true, true, true, true, false, false, false, true],
    })
  })

  it('preserves record identity and data and returns no supplied values', () => {
    const record = {
      path: 'secret/report.csv',
      settings: { retained: 'value' },
    }
    const input = [
      record,
      { path: 'reports/report.csv', settings: { retained: 'value' } },
    ]
    expect(classifyDeniedFields(input)).toEqual({
      kind: 'success',
      denied: [true, false],
    })
    expect(input[0]).toBe(record)
    expect(input).toEqual([
      { path: 'secret/report.csv', settings: { retained: 'value' } },
      { path: 'reports/report.csv', settings: { retained: 'value' } },
    ])
  })

  it('refuses malformed and missing paths without returning partial results', () => {
    expect(classifyDeniedFields(null)).toEqual({
      kind: 'refused',
      reason: 'invalid-records',
    })
    expect(classifyDeniedFields([{ path: 'ok.csv' }, {}])).toEqual({
      kind: 'refused',
      reason: 'invalid-path',
      index: 1,
    })
    expect(classifyDeniedFields([{ path: 42 }])).toEqual({
      kind: 'refused',
      reason: 'invalid-path',
      index: 0,
    })
    expect(classifyDeniedFields([null])).toEqual({
      kind: 'refused',
      reason: 'invalid-path',
      index: 0,
    })
    expect(classifyDeniedFields([])).toEqual({ kind: 'success', denied: [] })
  })

  it('enforces bounded snapshots and accepts each boundary', () => {
    expect(classifyDeniedFields([{ path: 'a'.repeat(4096) }])).toEqual({
      kind: 'success',
      denied: [false],
    })
    expect(classifyDeniedFields([{ path: 'a'.repeat(4097) }])).toEqual({
      kind: 'refused',
      reason: 'path-too-long',
      index: 0,
    })
    expect(
      classifyDeniedFields(
        Array.from({ length: 1024 }, () => ({ path: 'cert' })),
      ),
    ).toEqual({ kind: 'success', denied: Array(1024).fill(true) })
    expect(
      classifyDeniedFields(
        Array.from({ length: 1025 }, () => ({ path: 'safe' })),
      ),
    ).toEqual({ kind: 'refused', reason: 'too-many-records' })
  })
})
