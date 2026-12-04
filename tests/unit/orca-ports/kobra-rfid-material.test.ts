// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  materialFamily,
  normalizeMaterial,
  parseCombinedRfidType,
  rfidVariantTokens,
} from '../../../packages/shared/src/orca-kobra/kobra-rfid-material.ts'

describe('Kobra RFID material helpers', () => {
  it('normalizes aliases and preserves unknown labels', () => {
    expect(normalizeMaterial('  pla_plus  ')).toEqual({
      kind: 'ok',
      value: 'PLA+',
    })
    expect(normalizeMaterial('silk-pla')).toEqual({
      kind: 'ok',
      value: 'PLA SILK',
    })
    expect(normalizeMaterial('custom__blend')).toEqual({
      kind: 'ok',
      value: 'CUSTOM  BLEND',
    })
    expect(normalizeMaterial('pa66')).toEqual({ kind: 'ok', value: 'PA' })
    expect(normalizeMaterial('')).toEqual({ kind: 'ok', value: '' })
  })
  it('finds source families in prefix order', () => {
    expect(materialFamily('PETG Plus')).toEqual({ kind: 'ok', value: 'PETG' })
    expect(materialFamily('PLA silk')).toEqual({ kind: 'ok', value: 'PLA' })
    expect(materialFamily('tpe')).toEqual({ kind: 'ok', value: 'TPU' })
    expect(materialFamily('other blend')).toEqual({
      kind: 'ok',
      value: 'OTHER BLEND',
    })
    expect(materialFamily('')).toEqual({ kind: 'ok', value: '' })
  })
  it('resolves known vendors and leaves plain or unknown labels unresolved', () => {
    expect(parseCombinedRfidType('geeetech PLA Bas', ['GEEETECH'])).toEqual({
      kind: 'ok',
      value: { vendor: 'GEEETECH', family: 'PLA' },
    })
    expect(
      parseCombinedRfidType('vendor X blend', ['Vendor', 'VENDOR']),
    ).toEqual({ kind: 'ok', value: { vendor: 'VENDOR', family: 'X BLEND' } })
    expect(parseCombinedRfidType('PLA', ['PLA'])).toEqual({
      kind: 'ok',
      value: { vendor: '', family: '' },
    })
    expect(parseCombinedRfidType('Unknown PLA', ['Vendor'])).toEqual({
      kind: 'ok',
      value: { vendor: '', family: '' },
    })
    expect(rfidVariantTokens(' GEEETECH\tPLA Bas Silk ')).toEqual({
      kind: 'ok',
      value: ['bas', 'silk'],
    })
  })
  it('refuses malformed and oversized inputs at the boundary', () => {
    expect(normalizeMaterial(null)).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
    expect(parseCombinedRfidType('V PLA', ['V', null])).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
    expect(rfidVariantTokens('x'.repeat(1025))).toEqual({
      kind: 'refused',
      reason: 'input-too-long',
    })
    expect(normalizeMaterial('x'.repeat(1024))).toEqual({
      kind: 'ok',
      value: 'X'.repeat(1024),
    })
    expect(parseCombinedRfidType('V PLA', Array(1025).fill('V'))).toEqual({
      kind: 'refused',
      reason: 'input-too-long',
    })
  })
})
