// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  prepareCachedOfdPreset,
  prepareOfdPreset,
} from '../../../packages/shared/src/orca-spooler/spooler-ofd-preset-validation'

const profile = {
  id: 'pla/1',
  profile_name: 'Example PLA (OFD)',
  inherits: 'Generic PLA @System',
}
const preset = {
  name: 'Example PLA (OFD)',
  inherits: 'Generic PLA @System',
  nozzle_temperature: ['210', 'nil'],
  filament_density: ['1.24'],
  fan_max_speed: ['100%'],
  filament_notes: ['Untuned'],
  filament_id: 'ignored',
}

describe('OFD preset preparation', () => {
  it('preserves source values, units and ordering while excluding metadata', () => {
    expect(
      prepareOfdPreset({ profile, preset, parents: ['Generic PLA @System'] }),
    ).toEqual({
      kind: 'prepared',
      values: {
        nozzle_temperature: ['210', 'nil'],
        filament_density: ['1.24'],
        fan_max_speed: ['100%'],
        filament_notes: ['Untuned'],
      },
    })
  })
  it('refuses malformed data, unknown fields and unavailable parents', () => {
    expect(prepareOfdPreset({ profile, preset: null }).kind).toBe('refused')
    expect(
      prepareOfdPreset({
        profile,
        preset: { ...preset, nozzle_temperature: ['Infinity'] },
      }).kind,
    ).toBe('refused')
    expect(
      prepareOfdPreset({
        profile,
        preset: { ...preset, nozzle_temperature: [] },
      }).kind,
    ).toBe('refused')
    expect(
      prepareOfdPreset({ profile, preset: { ...preset, surprise: ['1'] } })
        .kind,
    ).toBe('refused')
    expect(prepareOfdPreset({ profile, preset, parents: [] }).kind).toBe(
      'refused',
    )
    expect(
      prepareOfdPreset({ profile, preset: { ...preset, inherits: 'Other' } })
        .kind,
    ).toBe('refused')
    expect(
      prepareOfdPreset({ profile, preset: { ...preset, name: '../bad (OFD)' } })
        .kind,
    ).toBe('refused')
  })
  it('matches Python finite numeric syntax including Unicode digits and separators', () => {
    expect(
      prepareOfdPreset({
        profile,
        preset: {
          name: profile.profile_name,
          inherits: profile.inherits,
          filament_cost: ['1_000', '١٢.٣', '１２.５', '+１e２', '1%%', ' 1_2 '],
        },
      }),
    ).toEqual({
      kind: 'prepared',
      values: {
        filament_cost: ['1_000', '١٢.٣', '１２.５', '+１e２', '1%%', ' 1_2 '],
      },
    })
    for (const value of ['1__0', '1%  ', '1e999', '0x10', '\ufeff1']) {
      expect(
        prepareOfdPreset({
          profile,
          preset: {
            name: profile.profile_name,
            inherits: profile.inherits,
            filament_cost: [value],
          },
        }).kind,
      ).toBe('refused')
    }
  })
  it('counts Unicode characters in preset names as Python does', () => {
    const name = `${'😀'.repeat(114)} (OFD)`
    expect(
      prepareOfdPreset({
        profile: { ...profile, profile_name: name },
        preset: { name, inherits: profile.inherits },
      }),
    ).toEqual({ kind: 'prepared', values: {} })
  })
  it('selects exact IDs rather than colliding sanitized filenames and refuses duplicates', () => {
    expect(
      prepareCachedOfdPreset({
        profile,
        snapshots: [
          { id: 'pla_1', preset: null },
          { id: 'pla/1', preset },
        ],
      }).kind,
    ).toBe('prepared')
    expect(prepareCachedOfdPreset({ profile, snapshots: [] })).toEqual({
      kind: 'refused',
      reason: 'O preset ainda não foi fornecido.',
    })
    expect(
      prepareCachedOfdPreset({
        profile,
        snapshots: [
          { id: 'pla/1', preset },
          { id: 'pla/1', preset },
        ],
      }).kind,
    ).toBe('refused')
  })
  it('reports the first invalid field in insertion order', () => {
    expect(
      prepareOfdPreset({
        profile,
        preset: {
          name: 'Example PLA (OFD)',
          inherits: 'Generic PLA @System',
          filament_cost: ['not a number'],
          nozzle_temperature: ['also invalid'],
        },
      }),
    ).toEqual({
      kind: 'refused',
      reason: 'filament_cost deve conter números finitos ou nil.',
    })
  })
  it('explains missing or malformed inputs and duplicate snapshot identities', () => {
    expect(prepareOfdPreset({ profile, preset: undefined })).toEqual({
      kind: 'refused',
      reason: 'O arquivo OFD não contém um preset.',
    })
    expect(prepareOfdPreset({ profile: null, preset })).toEqual({
      kind: 'refused',
      reason: 'Perfil OFD inválido: informe nome e perfil pai.',
    })
    expect(
      prepareCachedOfdPreset({
        profile,
        snapshots: [
          { id: 'pla/1', preset },
          { id: 'pla/1', preset: null },
        ],
      }),
    ).toEqual({
      kind: 'refused',
      reason: 'Há mais de um preset armazenado para este identificador.',
    })
  })
  it('refuses oversized text and invalid parent snapshots with actionable reasons', () => {
    expect(
      prepareOfdPreset({
        profile,
        preset: { ...preset, filament_notes: ['x'.repeat(4097)] },
      }),
    ).toEqual({
      kind: 'refused',
      reason: 'filament_notes deve conter uma lista limitada de textos.',
    })
    expect(prepareOfdPreset({ profile, preset, parents: [42] })).toEqual({
      kind: 'refused',
      reason: 'Lista de perfis pais inválida ou extensa demais.',
    })
    expect(prepareOfdPreset({ profile, preset, parents: [] })).toEqual({
      kind: 'refused',
      reason: 'O perfil pai Generic PLA @System não está disponível.',
    })
  })
  it('bounds supplied data and accepts finite exponent, zero and nil', () => {
    expect(
      prepareOfdPreset({
        profile,
        preset: {
          name: profile.profile_name,
          inherits: profile.inherits,
          filament_cost: ['0', '-1.2e+3', 'nil'],
        },
      }),
    ).toEqual({
      kind: 'prepared',
      values: { filament_cost: ['0', '-1.2e+3', 'nil'] },
    })
    expect(
      prepareOfdPreset({
        profile,
        preset: { ...preset, filament_cost: Array(129).fill('1') },
      }).kind,
    ).toBe('refused')
    expect(
      prepareCachedOfdPreset({ profile, snapshots: Array(257).fill(null) })
        .kind,
    ).toBe('refused')
  })
})
