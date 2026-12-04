// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  presetProblem,
  spoolLink,
} from '../../../packages/shared/src/orca-spooler/filament-preset-validation'

describe('filament preset validation', () => {
  it('checks inherited settings and preserves standalone serialized settings', () => {
    expect(
      presetProblem({
        inherits: 'PLA',
        nozzle_temperature: ['205', 'nil', '1e2%'],
        filament_notes: ['notes'],
      }),
    ).toEqual({ kind: 'suitable' })
    expect(
      presetProblem({ inherits: '', unknown_setting: 'serialized' }),
    ).toEqual({ kind: 'suitable' })
    expect(presetProblem({ inherits: 'PLA', unknown_setting: ['1'] })).toEqual({
      kind: 'refused',
      reason: 'unknown_setting is not a filament setting',
    })
    expect(presetProblem({ name: 1 })).toEqual({
      kind: 'refused',
      reason: 'name is not text',
    })
    expect(presetProblem({ nozzle_temperature: [] })).toEqual({
      kind: 'refused',
      reason: 'nozzle_temperature is not a bounded list of text',
    })
    expect(presetProblem({ nozzle_temperature: ['1,2'] })).toEqual({
      kind: 'refused',
      reason: 'nozzle_temperature is not a number',
    })
    expect(presetProblem({ nozzle_temperature: ['inf'] })).toEqual({
      kind: 'refused',
      reason: 'nozzle_temperature is not a number',
    })
    expect(presetProblem({})).toEqual({ kind: 'suitable' })
  })
  it('uses spool before filament and checks explicit compatibility without conflating identities', () => {
    const identity = {
      farmSpoolId: '7',
      sourceId: 'farm-b',
      sourceSpoolId: '7',
    }
    const snapshot = {
      selected: 'A',
      userCompat: {
        Own: { now: false, printers: ['B'], cond: 'x' },
        Filament: { now: true, printers: [], cond: '' },
      },
    }
    const spool = {
      extra: { orca_filament_preset: '"Own"' },
      filament: { extra: { orca_filament_preset: 'Filament' } },
    }
    expect(spoolLink(identity, spool, 'B', snapshot)).toEqual({
      kind: 'linked',
      identity: { farmSpoolId: '7', sourceId: 'farm-b', sourceSpoolId: '7' },
      name: 'Own',
      origin: 'spool',
    })
    expect(spoolLink(identity, spool, 'A', snapshot)).toEqual({
      kind: 'refused',
      identity: { farmSpoolId: '7', sourceId: 'farm-b', sourceSpoolId: '7' },
      reason: 'incompatible',
    })
    expect(
      spoolLink(identity, { filament: spool.filament }, 'C', snapshot),
    ).toEqual({
      kind: 'linked',
      identity: { farmSpoolId: '7', sourceId: 'farm-b', sourceSpoolId: '7' },
      name: 'Filament',
      origin: 'filament',
    })
    expect(spoolLink(identity, null, 'A', snapshot)).toEqual({
      kind: 'refused',
      identity: { farmSpoolId: '7', sourceId: 'farm-b', sourceSpoolId: '7' },
      reason: 'no link',
    })
    expect(
      spoolLink(
        identity,
        { extra: { orca_filament_preset: '_local/spooler/a' } },
        'A',
        snapshot,
      ),
    ).toEqual({
      kind: 'refused',
      identity: { farmSpoolId: '7', sourceId: 'farm-b', sourceSpoolId: '7' },
      reason: 'preset unavailable',
    })
    expect(
      spoolLink(
        identity,
        { extra: { orca_filament_preset: 'Own' } },
        'C',
        snapshot,
      ),
    ).toEqual({
      kind: 'refused',
      identity: { farmSpoolId: '7', sourceId: 'farm-b', sourceSpoolId: '7' },
      reason: 'incompatible',
    })
  })
  it('refuses oversized snapshots and truncates link names to the upstream limit', () => {
    const identity = { farmSpoolId: 'a', sourceId: 's', sourceSpoolId: 'b' }
    expect(
      spoolLink(identity, null, 'x'.repeat(1025), {
        selected: '',
        userCompat: {},
      }),
    ).toEqual({
      kind: 'refused',
      identity: { farmSpoolId: 'a', sourceId: 's', sourceSpoolId: 'b' },
      reason: 'snapshot limit',
    })
    expect(
      spoolLink(
        identity,
        { extra: { orca_filament_preset: 'x'.repeat(257) } },
        'A',
        {
          selected: 'A',
          userCompat: {
            ['x'.repeat(256)]: { now: true, printers: [], cond: '' },
          },
        },
      ),
    ).toEqual({
      kind: 'linked',
      identity: { farmSpoolId: 'a', sourceId: 's', sourceSpoolId: 'b' },
      name: 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      origin: 'spool',
    })
  })
})
