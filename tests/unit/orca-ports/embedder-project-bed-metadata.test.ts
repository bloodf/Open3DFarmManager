// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  projectBed,
  projectMetadata,
  projectSetting,
} from '../../../packages/shared/src/orca-embedder/embedder-project-bed-metadata'

describe('embedder project and bed metadata', () => {
  it('distinguishes absent, malformed, empty and populated snapshots', () => {
    expect(projectMetadata({ kind: 'missing' })).toEqual({
      ok: true,
      project: {},
      configSource: 'preset',
    })
    expect(projectMetadata({ kind: 'malformed' })).toEqual({
      ok: false,
      code: 'malformed-project',
    })
    const settings = { nozzle_diameter: ['0.4', '0.6'] }
    expect(projectMetadata({ kind: 'parsed', settings })).toEqual({
      ok: true,
      project: settings,
      configSource: 'project',
    })
    expect(projectMetadata({ kind: 'parsed', settings: {} })).toEqual({
      ok: true,
      project: {},
      configSource: 'preset',
    })
  })
  it('selects settings by key presence and the first list element', () => {
    expect(
      projectSetting({ nozzle: ['0.4', '0.6'] }, { nozzle: '0.8' }, 'nozzle'),
    ).toEqual({ kind: 'value', value: '0.4', source: 'project' })
    expect(projectSetting({ nozzle: [] }, { nozzle: '0.8' }, 'nozzle')).toEqual(
      { kind: 'value', value: null, source: 'project' },
    )
    expect(projectSetting({}, { nozzle: '0.8' }, 'nozzle')).toEqual({
      kind: 'value',
      value: '0.8',
      source: 'preset',
    })
    expect(projectSetting({}, {}, 'nozzle')).toEqual({ kind: 'missing' })
  })
  it('preserves the supplied polygon order and computes millimetre bounds', () => {
    expect(
      projectBed({ printable_area: ['10x20', '-5x30', '2x-4', '10x20'] }, {}),
    ).toEqual({
      kind: 'bed',
      pointsMm: [
        [10, 20],
        [-5, 30],
        [2, -4],
        [10, 20],
      ],
      boundsMm: [
        [-5, -4],
        [10, 30],
      ],
      source: 'project',
    })
    expect(
      projectBed({}, { printable_area: '0x0,220x0,220x220,0x220' }),
    ).toEqual({
      kind: 'bed',
      pointsMm: [
        [0, 0],
        [220, 0],
        [220, 220],
        [0, 220],
      ],
      boundsMm: [
        [0, 0],
        [220, 220],
      ],
      source: 'preset',
    })
    expect(projectBed({ printable_area: '0x0,0x0,0x0' }, {})).toEqual({
      kind: 'bed',
      pointsMm: [
        [0, 0],
        [0, 0],
        [0, 0],
      ],
      boundsMm: [
        [0, 0],
        [0, 0],
      ],
      source: 'project',
    })
  })
  it('distinguishes missing, malformed and bounded inputs without falling back from malformed project values', () => {
    expect(projectBed({}, {})).toEqual({ kind: 'missing' })
    expect(
      projectBed({ printable_area: null }, { printable_area: '0x0,1x0,0x1' }),
    ).toEqual({ kind: 'invalid', code: 'malformed-bed' })
    expect(projectBed({ printable_area: '0x0,1x0,nope' }, {})).toEqual({
      kind: 'invalid',
      code: 'malformed-bed',
    })
    expect(projectBed({ printable_area: '0x0,1x0' }, {})).toEqual({
      kind: 'invalid',
      code: 'malformed-bed',
    })
    expect(projectBed({ printable_area: Array(65).fill('0x0') }, {})).toEqual({
      kind: 'invalid',
      code: 'limit-exceeded',
    })
  })
  it('refuses unbounded or non-JSON settings at each public boundary', () => {
    expect(projectSetting({}, {}, 'x'.repeat(1025))).toEqual({
      kind: 'invalid',
      code: 'limit-exceeded',
    })
    expect(
      projectSetting({ nozzle: 'x'.repeat(1048577) }, {}, 'nozzle'),
    ).toEqual({ kind: 'invalid', code: 'limit-exceeded' })
    expect(projectBed({}, { other: [undefined] })).toEqual({
      kind: 'invalid',
      code: 'malformed-settings',
    })
    expect(
      projectMetadata({ kind: 'parsed', settings: { bad: Infinity } }),
    ).toEqual({ ok: false, code: 'malformed-settings' })
    expect(
      projectMetadata({
        kind: 'parsed',
        settings: { values: Array(4096).fill(1) },
      }),
    ).toEqual({ ok: false, code: 'limit-exceeded' })
  })
})
