import { describe, expect, test } from 'vitest'
import {
  EMPTY_OVERRIDE,
  MACHINE_PROFILE_FIELDS,
  detectedProfile,
  machineProfileView,
  type MachineProfileAudit,
  type MachineProfileOverride,
} from '../../apps/farm/server/utils/machine-profile.ts'

const snapshot = {
  printerKey: 'moonraker-made-up',
  state: 'idle',
  progress: 0,
  observedAt: 1,
}
const stored: MachineProfileOverride & MachineProfileAudit = {
  ...EMPTY_OVERRIDE,
  model: 'Modelo do dono',
  compatibleModels: ['Modelo A'],
  updatedBy: 'made-up-editor',
  updatedAt: 7,
}

describe('profile view keeps editor identity out of the override', () => {
  test('audit fields appear only at the top level of the view', () => {
    const view = machineProfileView('a', detectedProfile(null), stored)
    expect(Object.keys(view.override).sort()).toEqual(
      Object.keys(EMPTY_OVERRIDE).sort(),
    )
    expect(view).toMatchObject({ updatedBy: 'made-up-editor', updatedAt: 7 })
    expect(view.override.model).toBe('Modelo do dono')
    expect(view.override.compatibleModels).toEqual(['Modelo A'])
  })

  test('redacting the top-level editor leaves no copy of the account id', () => {
    // The profile store redacts exactly this way for members who cannot edit.
    const redacted = {
      ...machineProfileView('a', detectedProfile(null), stored),
      updatedBy: null,
    }
    expect(JSON.stringify(redacted)).not.toContain('made-up-editor')
  })

  test('building the view does not mutate or share the stored row', () => {
    const row = Object.freeze({
      ...stored,
      compatibleModels: ['Modelo A'],
    })
    const view = machineProfileView('a', detectedProfile(null), row)
    view.override.compatibleModels.push('Modelo B')
    expect(row.compatibleModels).toEqual(['Modelo A'])
    expect(row.updatedBy).toBe('made-up-editor')
  })
})

describe('detected profile observation boundaries', () => {
  test('the machine model takes precedence over the identity model', () => {
    const profile = detectedProfile({
      ...snapshot,
      identity: { model: 'Identidade' },
      machine: { model: 'Maquina' },
    })
    expect(profile.model).toBe('Maquina')
  })

  test.each([
    ['NaN nozzle', { nozzleDiametersMm: [Number.NaN] }],
    ['non-finite bed axis', { bedSizeMm: { x: 220, y: Infinity, z: 250 } }],
    ['non-finite hotend limit', { maxHotendCelsius: Infinity }],
    ['zero bed limit', { maxBedCelsius: 0 }],
    ['string hotend limit', { maxHotendCelsius: '260' }],
  ])('detects nothing from a snapshot with a %s', (_name, machine) => {
    const profile = detectedProfile({
      ...snapshot,
      identity: { model: 'Identidade' },
      machine,
    })
    expect(Object.values(profile)).toEqual(
      Array(MACHINE_PROFILE_FIELDS.length).fill(null),
    )
  })

  test('unreported values stay unknown beside the reported ones', () => {
    expect(
      detectedProfile({ ...snapshot, machine: { maxBedCelsius: 100 } }),
    ).toEqual({
      model: null,
      nozzleDiameterMm: null,
      bedSizeXMm: null,
      bedSizeYMm: null,
      bedSizeZMm: null,
      maxHotendTemperatureCelsius: null,
      maxBedTemperatureCelsius: 100,
      kinematics: null,
    })
  })
})
