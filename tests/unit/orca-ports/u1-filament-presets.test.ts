// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee, src/u1control/trays.py.
import { describe, expect, it } from 'vitest'
import { resolveU1FilamentPreset } from '../../../packages/shared/src/orca-u1/u1-filament-presets'

describe('U1 filament presets', () => {
  it('uses a user preset parent and resolves nearest fields across files', () => {
    expect(
      resolveU1FilamentPreset('Custom', {
        index: {
          Custom: { user: true, inherits: 'PLA', file: '/p/custom.json' },
          PLA: { file: '/p/pla.json' },
        },
        files: {
          '/p/pla.json': {
            filament_id: ['  PF001  ', 'ignored'],
            inherits: 'Base',
          },
          '/p/Base.json': {
            filament_id: 'other',
            filament_type: [' PLA ', 'PETG'],
          },
        },
      }),
    ).toEqual({ kind: 'resolved', filamentId: 'PF001', filamentType: 'PLA' })
  })

  it('returns empty fields for unknown, malformed and missing records', () => {
    expect(
      resolveU1FilamentPreset('missing', { index: {}, files: {} }),
    ).toEqual({ kind: 'resolved', filamentId: '', filamentType: '' })
    expect(
      resolveU1FilamentPreset('bad', {
        index: { bad: { file: '/p/bad' } },
        files: { '/p/bad': ['not an object'] },
      }),
    ).toEqual({ kind: 'resolved', filamentId: '', filamentType: '' })
    expect(
      resolveU1FilamentPreset('partial', {
        index: { partial: { file: '/p/a' } },
        files: {
          '/p/a': {
            filament_id: [42, 'ignored'],
            filament_type: ' PETG ',
            inherits: 'missing',
          },
        },
      }),
    ).toEqual({ kind: 'resolved', filamentId: '', filamentType: 'PETG' })
  })

  it('stops after six files and retains values found so far', () => {
    const files = Object.fromEntries(
      Array.from({ length: 7 }, (_, i) => [
        `/p/${i}.json`,
        i === 6
          ? { filament_type: 'PLA' }
          : { filament_id: i === 0 ? 'id' : '', inherits: String(i + 1) },
      ]),
    )
    expect(
      resolveU1FilamentPreset('x', {
        index: { x: { file: '/p/0.json' } },
        files,
      }),
    ).toEqual({ kind: 'resolved', filamentId: 'id', filamentType: '' })
  })

  it('refuses oversized paths and malformed file references', () => {
    expect(
      resolveU1FilamentPreset('x', {
        index: { x: { file: 'a'.repeat(4097) } },
        files: {},
      }),
    ).toEqual({ kind: 'refused', reason: 'input-too-long' })
    expect(
      resolveU1FilamentPreset('x', { index: { x: { file: 123 } }, files: {} }),
    ).toEqual({ kind: 'refused', reason: 'invalid-index-entry' })
  })

  it('resolves lexical parent traversal using normalized snapshot paths', () => {
    expect(
      resolveU1FilamentPreset('x', {
        index: { x: { file: '/profiles/device/./child.json' } },
        files: {
          '/profiles/device/child.json': {
            filament_id: 'A',
            inherits: '../base',
          },
          '/profiles/base.json': { filament_type: 'PLA' },
        },
      }),
    ).toEqual({ kind: 'resolved', filamentId: 'A', filamentType: 'PLA' })
  })

  it('refuses object-valued flags without enumerating their properties', () => {
    const user = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error('must not enumerate')
        },
      },
    )
    expect(
      resolveU1FilamentPreset('x', {
        index: { x: { user, inherits: 'base' } },
        files: {},
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-index-entry' })
  })
})
