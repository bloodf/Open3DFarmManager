// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/settings.py.
import { describe, expect, it } from 'vitest'
import {
  cleanSetting,
  defaultSettings,
  effectiveSettings,
  updateSettings,
} from '../../../packages/shared/src/orca-embedder/embedder-settings-state'

describe('embedder settings snapshots', () => {
  it('distinguishes unknown keys, invalid values and valid boundaries', () => {
    expect(cleanSetting('unknown', 1)).toEqual({ kind: 'unknown-key' })
    expect(cleanSetting('xy_clearance', true)).toEqual({
      kind: 'invalid-value',
    })
    expect(cleanSetting('xy_clearance', 1.01)).toEqual({
      kind: 'invalid-value',
    })
    expect(cleanSetting('cover_nfc', 10)).toEqual({
      kind: 'ok',
      value: 10,
      idsUsed: 0,
    })
    expect(cleanSetting('ui_language', 'pt-BR')).toEqual({
      kind: 'ok',
      value: 'pt-BR',
      idsUsed: 0,
    })
    expect(cleanSetting('magnet_grade', 'N40')).toEqual({
      kind: 'invalid-value',
    })
  })
  it('cleans presets, preserves first identity and asks for generated identity', () => {
    const values = [
      {
        id: 'user-a',
        name: '  magnet  ',
        kind: 'magnet',
        shape: 'disc',
        d: 5,
        t: 2,
      },
      {
        id: 'user-a',
        name: 'duplicate',
        kind: 'nut',
        shape: 'disc',
        d: 3,
        t: 1,
      },
      { name: 'new', kind: 'nfc', shape: 'disc', d: 10, t: 1 },
      { name: '', kind: 'nut', shape: 'disc', d: 1, t: 1 },
    ]
    expect(cleanSetting('user_presets', values)).toEqual({
      kind: 'missing-generated-id',
    })
    expect(cleanSetting('user_presets', values, ['user-12345678'])).toEqual({
      kind: 'ok',
      idsUsed: 1,
      value: [
        {
          id: 'user-a',
          name: 'magnet',
          kind: 'magnet',
          shape: 'disc',
          d: 5,
          t: 2,
          builtin: false,
        },
        {
          id: 'user-12345678',
          name: 'new',
          kind: 'nfc',
          shape: 'disc',
          d: 10,
          t: 1,
          builtin: false,
        },
      ],
    })
  })
  it('keeps the last 500 valid pocket shapes in insertion order', () => {
    const shapes = Object.fromEntries(
      Array.from({ length: 502 }, (_, i) => [
        `p${i}`,
        i === 1 ? 'bad' : 'circle',
      ]),
    )
    const result = cleanSetting('pocket_shapes', shapes)
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(Object.keys(result.value as object).slice(0, 2)).toEqual([
      'p2',
      'p3',
    ])
    expect(Object.keys(result.value as object).slice(-2)).toEqual([
      'p500',
      'p501',
    ])
  })
  it('resets collection defaults before considering missing or invalid saved values', () => {
    const defaults = {
      ui_language: 'en',
      xy_clearance: 0.3,
      z_clearance: 0.4,
      cover_magnet: 2,
      cover_nfc: 1,
      magnet_grade: 'N42',
      fridge_surface: 'board',
      user_presets: [{ id: 'user-default', name: 'Default' }],
      pocket_shapes: { default: 'square' },
    }
    expect(effectiveSettings({ saved: {}, defaults })).toEqual({
      kind: 'ok',
      changed: false,
      idsUsed: 0,
      saved: {},
      effective: {
        ui_language: 'en',
        xy_clearance: 0.3,
        z_clearance: 0.4,
        cover_magnet: 2,
        cover_nfc: 1,
        magnet_grade: 'N42',
        fridge_surface: 'board',
        user_presets: [],
        pocket_shapes: {},
      },
    })
    expect(
      effectiveSettings({
        saved: { user_presets: null, pocket_shapes: [] },
        defaults,
      }),
    ).toEqual({
      kind: 'ok',
      changed: false,
      idsUsed: 0,
      saved: { user_presets: null, pocket_shapes: [] },
      effective: {
        ui_language: 'en',
        xy_clearance: 0.3,
        z_clearance: 0.4,
        cover_magnet: 2,
        cover_nfc: 1,
        magnet_grade: 'N42',
        fridge_surface: 'board',
        user_presets: [],
        pocket_shapes: {},
      },
    })
    expect(defaults.user_presets).toEqual([
      { id: 'user-default', name: 'Default' },
    ])
    expect(defaults.pocket_shapes).toEqual({ default: 'square' })
  })
  it('preserves saved state when Python equality treats false and zero as equal', () => {
    const saved = {
      user_presets: [
        {
          id: 'user-a',
          name: 'A',
          kind: 'magnet',
          shape: 'disc',
          d: 5,
          t: 2,
          builtin: 0,
        },
      ],
    }
    expect(
      updateSettings({
        saved,
        defaults: defaultSettings(),
        changes: { user_presets: saved.user_presets },
      }),
    ).toEqual({
      kind: 'ok',
      changed: false,
      idsUsed: 0,
      saved: {
        user_presets: [
          {
            id: 'user-a',
            name: 'A',
            kind: 'magnet',
            shape: 'disc',
            d: 5,
            t: 2,
            builtin: 0,
          },
        ],
      },
      effective: {
        ui_language: 'auto',
        xy_clearance: 0.2,
        z_clearance: 0.2,
        cover_magnet: 1,
        cover_nfc: 0.6,
        magnet_grade: 'N35',
        fridge_surface: 'steel',
        user_presets: [
          {
            id: 'user-a',
            name: 'A',
            kind: 'magnet',
            shape: 'disc',
            d: 5,
            t: 2,
            builtin: false,
          },
        ],
        pocket_shapes: {},
      },
    })
  })
  it('merges valid saved values and updates without mutating snapshots', () => {
    const defaults = defaultSettings()
    const saved = {
      xy_clearance: 0.5,
      cover_nfc: -1,
      unknown: 'keep',
      pocket_shapes: { a: 'square', b: 'bad' },
    }
    const changes = {
      xy_clearance: 2,
      cover_nfc: 3,
      unknown: 'discard',
      magnet_grade: 'N52',
    }
    expect(updateSettings({ saved, defaults, changes })).toEqual({
      kind: 'ok',
      changed: true,
      idsUsed: 0,
      saved: {
        xy_clearance: 0.5,
        cover_nfc: 3,
        unknown: 'keep',
        pocket_shapes: { a: 'square', b: 'bad' },
        magnet_grade: 'N52',
      },
      effective: {
        ui_language: 'auto',
        xy_clearance: 0.5,
        z_clearance: 0.2,
        cover_magnet: 1,
        cover_nfc: 3,
        magnet_grade: 'N52',
        fridge_surface: 'steel',
        user_presets: [],
        pocket_shapes: { a: 'square' },
      },
    })
    expect(saved).toEqual({
      xy_clearance: 0.5,
      cover_nfc: -1,
      unknown: 'keep',
      pocket_shapes: { a: 'square', b: 'bad' },
    })
    expect(changes).toEqual({
      xy_clearance: 2,
      cover_nfc: 3,
      unknown: 'discard',
      magnet_grade: 'N52',
    })
    expect(effectiveSettings({ saved: {}, defaults })).toEqual({
      kind: 'ok',
      changed: false,
      idsUsed: 0,
      saved: {},
      effective: {
        ui_language: 'auto',
        xy_clearance: 0.2,
        z_clearance: 0.2,
        cover_magnet: 1,
        cover_nfc: 0.6,
        magnet_grade: 'N35',
        fridge_surface: 'steel',
        user_presets: [],
        pocket_shapes: {},
      },
    })
  })
})
