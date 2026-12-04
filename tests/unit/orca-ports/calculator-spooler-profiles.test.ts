// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc
import { describe, expect, it } from 'vitest'
import {
  invertSpoolerProfiles,
  readSpoolerSnapshot,
  type SpoolerFileRecord,
  type SpoolerSnapshot,
} from '../../../packages/shared/src/orca-calculator/calculator-spooler-profiles'

const absent: SpoolerFileRecord = { kind: 'absent' }
const json = (value: unknown, sizeBytes = 100): SpoolerFileRecord => ({
  kind: 'file',
  sizeBytes,
  json: { kind: 'parsed', value },
})
const logFile: SpoolerFileRecord = {
  kind: 'file',
  sizeBytes: 12,
  json: { kind: 'not-read' },
}

function snapshot(files: Partial<SpoolerSnapshot['files']>): SpoolerSnapshot {
  return {
    files: {
      'presence.json': absent,
      'spooler.log': absent,
      'spooler_settings.json': absent,
      'profiles.json': absent,
      ...files,
    },
  }
}

const profiles = {
  filaments: {
    '3': { 'Bambu Lab X1C': 'Spooler/PLA Basic', 'Prusa MK4': 'Generic PLA' },
    '5': { 'Bambu Lab X1C': 'Spooler/PLA Basic', 'Prusa MK4': 'PETG' },
    abc: { p: 'Ignored' },
    '7': 'not a dict',
    '9': { p: '', q: 42 },
  },
  spools: { '12': { 'Bambu Lab X1C': 'Spooler/PLA Basic #12' } },
}

describe('invertSpoolerProfiles', () => {
  it('maps full preset names and last segments, first id wins', () => {
    const result = invertSpoolerProfiles(profiles, 'filaments')
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect([...result.presets]).toEqual([
      ['Spooler/PLA Basic', 3],
      ['PLA Basic', 3],
      ['Generic PLA', 3],
      ['PETG', 5],
    ])
  })

  it('reads the spools section separately', () => {
    const result = invertSpoolerProfiles(profiles, 'spools')
    expect(result.kind === 'ok' && [...result.presets]).toEqual([
      ['Spooler/PLA Basic #12', 12],
      ['PLA Basic #12', 12],
    ])
  })

  it('returns empty maps for missing or non-object sections', () => {
    for (const input of [null, {}, { filaments: [] }, { filaments: 'x' }, []]) {
      const result = invertSpoolerProfiles(input, 'filaments')
      expect(result.kind === 'ok' && result.presets.size).toBe(0)
    }
  })

  it('parses leading-zero keys as integers and keeps a trailing-slash empty segment', () => {
    const result = invertSpoolerProfiles(
      { filaments: { '007': { p: 'Folder/' } } },
      'filaments',
    )
    expect(result.kind === 'ok' && [...result.presets]).toEqual([
      ['Folder/', 7],
      ['', 7],
    ])
  })

  it('iterates integer-like keys ascending (documented JS-order deviation)', () => {
    const result = invertSpoolerProfiles(
      { filaments: { '10': { p: 'Shared' }, '2': { p: 'Shared' } } },
      'filaments',
    )
    expect(result.kind === 'ok' && result.presets.get('Shared')).toBe(2)
  })

  it('refuses non-ASCII digit keys and unsafe ids', () => {
    expect(
      invertSpoolerProfiles({ filaments: { '٣': { p: 'x' } } }, 'filaments'),
    ).toMatchObject({
      kind: 'refused',
      code: 'unsupported-profile-key',
    })
    expect(
      invertSpoolerProfiles({ filaments: { '²': 'no dict' } }, 'filaments'),
    ).toMatchObject({
      kind: 'ok',
    })
    expect(
      invertSpoolerProfiles(
        { filaments: { '9007199254740993': { p: 'x' } } },
        'filaments',
      ),
    ).toMatchObject({ kind: 'refused', code: 'profile-id-out-of-range' })
  })

  it('refuses sections over the id and preset limits', () => {
    const manyIds = Object.fromEntries(
      Array.from({ length: 10_001 }, (_, i) => [String(i), {}]),
    )
    expect(invertSpoolerProfiles({ spools: manyIds }, 'spools')).toMatchObject({
      kind: 'refused',
      code: 'limit-exceeded',
    })
    const atIdLimit = Object.fromEntries(
      Array.from({ length: 10_000 }, (_, i) => [String(i), {}]),
    )
    expect(invertSpoolerProfiles({ spools: atIdLimit }, 'spools').kind).toBe(
      'ok',
    )
    const printers = Object.fromEntries(
      Array.from({ length: 50_001 }, (_, i) => [`p${i}`, 'x']),
    )
    expect(
      invertSpoolerProfiles({ filaments: { '1': printers } }, 'filaments'),
    ).toMatchObject({
      kind: 'refused',
      code: 'limit-exceeded',
      message:
        'O arquivo de perfis do Spooler tem entradas demais para ser lido.',
    })
  })
})

describe('readSpoolerSnapshot', () => {
  it('is not detected when no Spooler file exists', () => {
    expect(readSpoolerSnapshot(snapshot({}))).toEqual({ kind: 'not-detected' })
  })

  it('detects Spooler from the log alone with empty maps', () => {
    expect(readSpoolerSnapshot(snapshot({ 'spooler.log': logFile }))).toEqual({
      kind: 'detected',
      spoolmanUrl: { kind: 'unset' },
      presetToFilament: new Map(),
      presetToSpool: new Map(),
      profilesFile: 'absent',
      settingsFile: 'absent',
    })
  })

  it('detects an unreadable presence file', () => {
    const result = readSpoolerSnapshot(
      snapshot({ 'presence.json': { kind: 'unreadable' } }),
    )
    expect(result.kind).toBe('detected')
  })

  it('reads profiles and the Spoolman URL candidate', () => {
    const result = readSpoolerSnapshot(
      snapshot({
        'presence.json': json({}),
        'spooler_settings.json': json({
          spoolman_url: ' localhost:7912/api/v1 ',
        }),
        'profiles.json': json(profiles),
      }),
    )
    expect(result).toEqual({
      kind: 'detected',
      spoolmanUrl: {
        kind: 'needs-normalization',
        input: ' localhost:7912/api/v1 ',
      },
      presetToFilament: new Map([
        ['Spooler/PLA Basic', 3],
        ['PLA Basic', 3],
        ['Generic PLA', 3],
        ['PETG', 5],
      ]),
      presetToSpool: new Map([
        ['Spooler/PLA Basic #12', 12],
        ['PLA Basic #12', 12],
      ]),
      profilesFile: 'object',
      settingsFile: 'object',
    })
  })

  it('ignores oversize, malformed, non-object and unreadable JSON', () => {
    const cases: ReadonlyArray<[SpoolerFileRecord, string]> = [
      [json(profiles, 5 * 1024 * 1024 + 1), 'oversize'],
      [
        { kind: 'file', sizeBytes: 3, json: { kind: 'malformed' } },
        'malformed',
      ],
      [json([1, 2]), 'not-object'],
      [{ kind: 'unreadable' }, 'unreadable'],
    ]
    for (const [record, outcome] of cases) {
      const result = readSpoolerSnapshot(
        snapshot({ 'profiles.json': record, 'spooler_settings.json': record }),
      )
      expect(result).toMatchObject({
        kind: 'detected',
        profilesFile: outcome,
        settingsFile: outcome,
      })
      if (result.kind === 'detected') {
        expect(result.presetToFilament.size).toBe(0)
        expect(result.spoolmanUrl).toEqual({ kind: 'unset' })
      }
    }
    const atCap = readSpoolerSnapshot(
      snapshot({ 'profiles.json': json(profiles, 5 * 1024 * 1024) }),
    )
    expect(atCap).toMatchObject({ kind: 'detected', profilesFile: 'object' })
  })

  it('treats a non-string spoolman_url as unset', () => {
    const result = readSpoolerSnapshot(
      snapshot({ 'spooler_settings.json': json({ spoolman_url: 7912 }) }),
    )
    expect(result).toMatchObject({
      kind: 'detected',
      spoolmanUrl: { kind: 'unset' },
    })
  })

  it('refuses malformed snapshots with a pt-BR message', () => {
    const missingRecord = { files: { 'presence.json': absent } }
    for (const input of [
      null,
      {},
      missingRecord,
      snapshot({ 'spooler.log': json({}, -1) }),
    ]) {
      expect(readSpoolerSnapshot(input)).toEqual({
        kind: 'refused',
        code: 'invalid-snapshot',
        message:
          'Os dados dos arquivos do Spooler estão incompletos ou inválidos.',
      })
    }
  })

  it('propagates profile refusals', () => {
    const result = readSpoolerSnapshot(
      snapshot({ 'profiles.json': json({ spools: { '٣': { p: 'x' } } }) }),
    )
    expect(result).toMatchObject({
      kind: 'refused',
      code: 'unsupported-profile-key',
    })
  })
})
