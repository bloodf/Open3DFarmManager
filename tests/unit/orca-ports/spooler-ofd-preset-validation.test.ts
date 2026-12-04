// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import { prepareCachedOfdPreset, prepareOfdPreset } from '../../../packages/shared/src/orca-spooler/spooler-ofd-preset-validation'

const profile = { id: 'pla/1', profile_name: 'Example PLA (OFD)', inherits: 'Generic PLA @System' }
const preset = { name: 'Example PLA (OFD)', inherits: 'Generic PLA @System', nozzle_temperature: ['210', 'nil'], filament_density: ['1.24'], fan_max_speed: ['100%'], filament_notes: ['Untuned'], filament_id: 'ignored' }

describe('OFD preset preparation', () => {
  it('preserves source values, units and ordering while excluding metadata', () => {
    expect(prepareOfdPreset({ profile, preset, parents: ['Generic PLA @System'] })).toEqual({ kind: 'prepared', values: { nozzle_temperature: ['210', 'nil'], filament_density: ['1.24'], fan_max_speed: ['100%'], filament_notes: ['Untuned'] } })
  })
  it('refuses malformed data, unknown fields and unavailable parents', () => {
    expect(prepareOfdPreset({ profile, preset: null }).kind).toBe('refused')
    expect(prepareOfdPreset({ profile, preset: { ...preset, nozzle_temperature: ['Infinity'] } }).kind).toBe('refused')
    expect(prepareOfdPreset({ profile, preset: { ...preset, nozzle_temperature: [] } }).kind).toBe('refused')
    expect(prepareOfdPreset({ profile, preset: { ...preset, surprise: ['1'] } }).kind).toBe('refused')
    expect(prepareOfdPreset({ profile, preset, parents: [] }).kind).toBe('refused')
    expect(prepareOfdPreset({ profile, preset: { ...preset, inherits: 'Other' } }).kind).toBe('refused')
    expect(prepareOfdPreset({ profile, preset: { ...preset, name: '../bad (OFD)' } }).kind).toBe('refused')
  })
  it('selects exact IDs rather than colliding sanitized filenames and refuses duplicates', () => {
    expect(prepareCachedOfdPreset({ profile, snapshots: [{ id: 'pla_1', preset: null }, { id: 'pla/1', preset }] }).kind).toBe('prepared')
    expect(prepareCachedOfdPreset({ profile, snapshots: [] })).toEqual({ kind: 'refused', reason: 'O preset ainda não foi fornecido.' })
    expect(prepareCachedOfdPreset({ profile, snapshots: [{ id: 'pla/1', preset }, { id: 'pla/1', preset }] }).kind).toBe('refused')
  })
  it('bounds supplied data and accepts finite exponent, zero and nil', () => {
    expect(prepareOfdPreset({ profile, preset: { name: profile.profile_name, inherits: profile.inherits, filament_cost: ['0', '-1.2e+3', 'nil'] } })).toEqual({ kind: 'prepared', values: { filament_cost: ['0', '-1.2e+3', 'nil'] } })
    expect(prepareOfdPreset({ profile, preset: { ...preset, filament_cost: Array(129).fill('1') } }).kind).toBe('refused')
    expect(prepareCachedOfdPreset({ profile, snapshots: Array(257).fill(null) }).kind).toBe('refused')
  })
})
