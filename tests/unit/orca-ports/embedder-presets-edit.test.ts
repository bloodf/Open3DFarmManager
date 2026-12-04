// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/presets.py.
import { describe, expect, it } from 'vitest'
import {
  defaultLabel,
  deletePreset,
  find,
  PresetError,
  upsert,
} from '../../../packages/shared/src/orca-embedder/embedder-presets-edit'

describe('embedder preset edits', () => {
  it('finds builtin presets and formats dimensions', () => {
    expect(find('nfc-card')).toMatchObject({
      id: 'nfc-card',
      label: 'NFC card',
      kind: 'nfc',
      shape: 'block',
      l: 85.6,
      w: 54,
      t: 0.9,
      d: 85.6,
      builtin: true,
    })
    const magnet = find('magnet-disc-3x1')
    expect(Reflect.set(magnet!, 'label', 'changed')).toBe(false)
    expect(find('magnet-disc-3x1')?.label).toBe('3x1 magnet')
    expect(find('missing')).toBeUndefined()
    expect(defaultLabel('nut', 'disc', 5.5, 5.5, 2.4)).toBe('5.5x2.4 nut')
    expect(defaultLabel('nut', 'disc', 1234.125, 0, 1234.625)).toBe(
      '1234.12x1234.62 nut',
    )
    expect(defaultLabel('nfc', 'block', 85.6, 54, 0.9)).toBe('85.6x54x0.9 NFC')
  })
  it('adds, replaces in place, and deletes presets', () => {
    const first = upsert([], {
      id: 'user-a',
      name: '  My   magnet ',
      kind: 'magnet',
      shape: 'disc',
      d: 5,
      t: 2,
    })
    expect(first).toEqual([
      {
        id: 'user-a',
        name: 'My magnet',
        kind: 'magnet',
        shape: 'disc',
        d: 5,
        t: 2,
        builtin: false,
      },
    ])
    const second = upsert(first, {
      id: 'user-b',
      name: 'Block',
      kind: 'nut',
      shape: 'block',
      l: 3,
      w: 4,
      t: 1,
    })
    const replaced = upsert(second, {
      id: 'user-a',
      name: 'Changed',
      kind: 'nfc',
      shape: 'disc',
      d: 10,
      t: 0.4,
    })
    expect(replaced.map((p) => p.name)).toEqual(['Changed', 'Block'])
    expect(deletePreset(replaced, 'user-a')).toEqual([
      {
        id: 'user-b',
        name: 'Block',
        kind: 'nut',
        shape: 'block',
        l: 3,
        w: 4,
        t: 1,
        builtin: false,
      },
    ])
    expect(() => deletePreset(replaced, 'missing')).toThrowError(
      new PresetError('unknown_preset', 'missing'),
    )
  })
  it('preserves upstream serialization, coercion and generated ids', () => {
    expect(find('magnet-disc-3x1')?.as_dict()).toEqual({
      id: 'magnet-disc-3x1',
      name: '3x1 magnet',
      kind: 'magnet',
      shape: 'disc',
      d: 3,
      t: 1,
      builtin: true,
    })
    expect(defaultLabel('magnet', 'disc', 999999.9, 0, 0.0000123456)).toBe(
      '1e+06x1.23456e-05 magnet',
    )
    const result = upsert([], {
      name: true,
      kind: 'magnet',
      shape: 'disc',
      d: 1,
      t: 1,
    })
    expect(result[0]).toMatchObject({
      name: 'True',
      kind: 'magnet',
      shape: 'disc',
      d: 1,
      t: 1,
      builtin: false,
    })
    expect(result[0]?.id).toMatch(/^user-[0-9a-f]{8}$/)
  })
  it('rejects invalid input and limits the list', () => {
    expect(() => upsert([], null)).toThrowError(
      new PresetError('bad_preset', 'a preset must be an object'),
    )
    expect(() =>
      upsert([], {
        id: 'user-a',
        name: 'x',
        kind: 'magnet',
        shape: 'disc',
        d: true,
        t: 1,
      }),
    ).toThrowError(new PresetError('bad_dimension', 'd must be a number'))
    expect(() =>
      upsert([], {
        id: 'user-a',
        name: 'x',
        kind: 'magnet',
        shape: 'disc',
        d: 301,
        t: 1,
      }),
    ).toThrowError(
      new PresetError('bad_dimension', 'd must be between 0 and 300 mm'),
    )
    expect(() =>
      upsert(
        Array.from({ length: 200 }, (_, i) => ({ id: `user-${i}` })),
        { id: 'user-new', name: 'x', kind: 'nut', shape: 'disc', d: 1, t: 1 },
      ),
    ).toThrowError(new PresetError('too_many_presets', 'at most 200 presets'))
  })
})
