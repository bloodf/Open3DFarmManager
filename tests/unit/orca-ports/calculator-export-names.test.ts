// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc
import { describe, expect, it } from 'vitest'
import {
  safeExportName,
  splitExportMsg,
} from '../../../packages/shared/src/orca-calculator/calculator-export-names'

describe('calculator export names', () => {
  it('reduces source paths, normalizes names and preserves supported extensions', () => {
    expect(safeExportName('folder\\relatório.CSV')).toEqual({
      kind: 'ok',
      name: 'relat_rio.csv',
    })
    expect(safeExportName('/folder/..hello.HTML')).toEqual({
      kind: 'ok',
      name: 'hello.html',
    })
    expect(safeExportName('CON.x.html')).toEqual({
      kind: 'ok',
      name: '_CON.x.html',
    })
    expect(safeExportName('quote-1.csv')).toEqual({
      kind: 'ok',
      name: 'quote-1.csv',
    })
  })

  it('refuses unsafe, missing, denied and unsupported names', () => {
    expect(safeExportName('../file.csv')).toEqual({
      kind: 'refused',
      reason: 'unsafe',
    })
    expect(safeExportName('file\0.csv')).toEqual({
      kind: 'refused',
      reason: 'unsafe',
    })
    expect(safeExportName(null)).toEqual({ kind: 'refused', reason: 'name' })
    expect(safeExportName('folder/')).toEqual({
      kind: 'refused',
      reason: 'extension',
    })
    expect(safeExportName('secrets.csv')).toEqual({
      kind: 'refused',
      reason: 'denied',
    })
    expect(safeExportName('file.txt')).toEqual({
      kind: 'refused',
      reason: 'extension',
    })
    expect(safeExportName(`${'a'.repeat(16385)}.csv`)).toEqual({
      kind: 'refused',
      reason: 'input-too-large',
    })
    expect(safeExportName(`${'a'.repeat(100)}.csv`)).toEqual({
      kind: 'ok',
      name: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.csv',
    })
  })

  it('splits the first newline and retains the remaining error in order', () => {
    expect(
      splitExportMsg('  /tmp/part.gcode  \n error one\nerror two  '),
    ).toEqual({
      kind: 'ok',
      path: '/tmp/part.gcode',
      error: 'error one\nerror two',
    })
    expect(splitExportMsg(' part.gcode ')).toEqual({
      kind: 'ok',
      path: 'part.gcode',
      error: null,
    })
    expect(splitExportMsg('x\n  ')).toEqual({
      kind: 'ok',
      path: 'x',
      error: null,
    })
    expect(splitExportMsg(null)).toEqual({ kind: 'ok', path: '', error: null })
    expect(splitExportMsg('x'.repeat(16385))).toEqual({
      kind: 'refused',
      reason: 'input-too-large',
    })
  })
})
