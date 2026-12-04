// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
//
// Expected values come from running upstream plugin/spooler/filmatch.py at that commit.
import { describe, expect, it } from 'vitest'
import {
  OFD_LICENSE,
  ownFilamentId,
  prepareOfdBundle,
  safePresetName,
  type OfdBundleEntry,
} from '../../../packages/shared/src/orca-spooler/spooler-ofd-bundle-values.ts'

const UPSTREAM = 'bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030'

const preset = {
  name: 'SUNLU PLA Basic (OFD)',
  inherits: 'Generic PLA @System',
  version: '2.0.1',
  from: 'system',
  filament_id: 'OGFL99',
  nozzle_temperature: ['210'],
  filament_flow_ratio: ['0.98', '0.97'],
  filament_vendor: ['SUNLU'],
  filament_type: ['PLA'],
  pressure_advance: ['nil'],
  bogus_key: ['1'],
  default_filament_colour: ['#FFFFFF'],
}
const parentConfig = {
  name: 'Generic PLA @System',
  inherits: 'fdm_filament_pla',
  filament_id: 'GFL99',
  type: 'filament',
  nozzle_temperature: '220,220',
  filament_flow_ratio: '0.95,0.95',
  filament_type: '"PLA"',
  pressure_advance: '0.02,0.02,0.02',
  filament_start_gcode: '"; start\\nM104"',
  compatible_printers: '',
  description: 'x',
  slow_down_layer_time: 8,
  filament_vendor: '"Generic"',
}
// Upstream flatten_ofd(preset, parentConfig, own_filament_id("SPL", "sunlu-pla")).
const flattened = {
  nozzle_temperature: ['210', '210'],
  filament_flow_ratio: ['0.98', '0.97'],
  filament_type: ['PLA'],
  pressure_advance: ['nil', 'nil', 'nil'],
  filament_start_gcode: '"; start\\nM104"',
  filament_vendor: ['SUNLU'],
  default_filament_colour: ['#FFFFFF'],
  type: 'filament',
  name: 'SUNLU PLA Basic (OFD)',
  from: 'User',
  instantiation: 'true',
  inherits: '',
  version: '2.0.1',
  filament_id: 'SPLBCBA90F455',
  filament_settings_id: ['SUNLU PLA Basic (OFD)'],
  compatible_printers: [],
  compatible_printers_condition: '',
  description:
    "Open Filament Database preset (untuned), a standalone copy of Generic PLA @System with OFD's values",
}

function entry(overrides: Partial<OfdBundleEntry> = {}): OfdBundleEntry {
  return { key: 'sunlu-pla', preset, parentConfig, ...overrides }
}

describe('Spooler safe preset names', () => {
  it.each([
    ['Generic PLA (OFD)', 'Generic PLA (OFD)'],
    ['  ..My/Spool: "A"*?<>|;@ PETG..  ', 'My Spool A PETG'],
    ['con', '_con'],
    ['Com1.json', '_Com1.json'],
    ['COM¹', 'COM¹'],
    ['COM٣', '_COM٣'],
    ['lpt9 ', '_lpt9'],
    ['AUX.', '_AUX'],
    ['Confetti Secret Cert', 'C​onfetti S​ecret C​ert'],
    ['ſecret', 'ſ​ecret'],
    ['Ab​c\tx y﻿z\u0085w', 'Ab c x y﻿z w'],
    ['é', 'é'],
    ['\u001c\u001fa', 'a'],
    ['. .', ''],
    ['', ''],
    ['x'.repeat(150), 'x'.repeat(100)],
  ])('maps %j as upstream does', (text, expected) => {
    expect(safePresetName(text)).toBe(expected)
  })
})

describe('Spooler own filament ids', () => {
  it('hashes the key like upstream', async () => {
    expect(await ownFilamentId('SPL', 'ofd:sunlu/pla/basic')).toBe(
      'SPL0DE2813778',
    )
    expect(await ownFilamentId('OFD', 'ação')).toBe('OFD0664077F33')
    expect(await ownFilamentId('OFD', '')).toBe('OFDE3B0C44298')
  })
})

describe('Spooler OFD bundle records', () => {
  it('flattens the preset over its parent with provenance', async () => {
    const result = await prepareOfdBundle({
      prefix: 'SPL',
      entries: [entry()],
    })
    expect(result).toEqual({
      ok: true,
      records: [
        {
          fileName: 'SUNLU PLA Basic (OFD).json',
          name: 'SUNLU PLA Basic (OFD)',
          filamentId: 'SPLBCBA90F455',
          preset: flattened,
          provenance: {
            upstream: UPSTREAM,
            license: OFD_LICENSE,
            key: 'sunlu-pla',
            ofdName: 'SUNLU PLA Basic (OFD)',
            inherits: 'Generic PLA @System',
            ignoredKeys: ['bogus_key'],
          },
        },
      ],
    })
    if (!result.ok) throw new Error('expected records')
    expect(Object.keys(result.records[0]!.preset)).toEqual(
      Object.keys(flattened),
    )
  })

  it('uses a requested name and the default version without a parent value', async () => {
    const result = await prepareOfdBundle({
      prefix: 'OFD',
      entries: [
        {
          key: 'x',
          name: 'Custom',
          preset: {
            name: 'X (OFD)',
            inherits: 'Generic PETG',
            nozzle_temperature: ['240'],
            version: '',
          },
          parentConfig: {},
        },
      ],
    })
    if (!result.ok) throw new Error(result.message)
    const { filament_id: _id, ...rest } = result.records[0]!.preset
    expect(rest).toEqual({
      nozzle_temperature: ['240'],
      type: 'filament',
      name: 'Custom',
      from: 'User',
      instantiation: 'true',
      inherits: '',
      version: '1.0.0',
      filament_settings_id: ['Custom'],
      compatible_printers: [],
      compatible_printers_condition: '',
      description:
        "Open Filament Database preset (untuned), a standalone copy of Generic PETG with OFD's values",
    })
  })

  it('sanitizes requested names and keeps input order', async () => {
    const result = await prepareOfdBundle({
      prefix: 'SPL',
      entries: [
        entry({ key: 'b', name: 'z/../Secret' }),
        entry({ key: 'a', name: 'con' }),
      ],
    })
    if (!result.ok) throw new Error(result.message)
    expect(result.records.map((record) => record.fileName)).toEqual([
      'z .. S​ecret.json',
      '_con.json',
    ])
  })

  it('refuses names that sanitize to nothing', async () => {
    expect(
      await prepareOfdBundle({
        prefix: 'SPL',
        entries: [entry({ name: '../..' })],
      }),
    ).toMatchObject({ ok: false, code: 'unsafe-name', index: 0 })
  })

  it('refuses identity collisions', async () => {
    expect(
      await prepareOfdBundle({
        prefix: 'SPL',
        entries: [
          entry({ key: 'a', name: 'Same' }),
          entry({ key: 'b', name: 'SAME' }),
        ],
      }),
    ).toMatchObject({ ok: false, code: 'duplicate-name', index: 1 })
    expect(
      await prepareOfdBundle({
        prefix: 'SPL',
        entries: [entry({ name: 'One' }), entry({ name: 'Two' })],
      }),
    ).toMatchObject({ ok: false, code: 'duplicate-id', index: 1 })
  })

  it('refuses malformed and absent data in pt-BR', async () => {
    const cases: [unknown, string][] = [
      [null, 'invalid-input'],
      [{ prefix: 'SPL' }, 'invalid-input'],
      [{ prefix: 'spl', entries: [entry()] }, 'invalid-prefix'],
      [{ prefix: 'SPLX', entries: [entry()] }, 'invalid-prefix'],
      [{ prefix: 'SPL', entries: [] }, 'too-many-entries'],
      [{ prefix: 'SPL', entries: [entry({ key: '' })] }, 'invalid-key'],
      [{ prefix: 'SPL', entries: [entry({ key: 'a\ud800' })] }, 'invalid-key'],
      [{ prefix: 'SPL', entries: [entry({ preset: [] })] }, 'invalid-preset'],
      [
        {
          prefix: 'SPL',
          entries: [entry({ preset: { ...preset, inherits: undefined } })],
        },
        'invalid-preset',
      ],
      [
        {
          prefix: 'SPL',
          entries: [entry({ preset: { ...preset, version: 2 } })],
        },
        'invalid-preset',
      ],
      [
        { prefix: 'SPL', entries: [entry({ parentConfig: 'x' })] },
        'invalid-parent',
      ],
      [
        {
          prefix: 'SPL',
          entries: [
            entry({ preset: { ...preset, nozzle_temperature: '210' } }),
          ],
        },
        'invalid-value',
      ],
      [
        {
          prefix: 'SPL',
          entries: [entry({ preset: { ...preset, filament_type: [] } })],
        },
        'invalid-value',
      ],
      [
        {
          prefix: 'SPL',
          entries: [entry({ preset: { ...preset, 'bad key': ['1'] } })],
        },
        'invalid-field',
      ],
    ]
    for (const [input, code] of cases) {
      const result = await prepareOfdBundle(
        input as Parameters<typeof prepareOfdBundle>[0],
      )
      expect(result).toMatchObject({ ok: false, code })
    }
    expect(
      await prepareOfdBundle({ prefix: 'spl', entries: [entry()] }),
    ).toEqual({
      ok: false,
      code: 'invalid-prefix',
      message:
        'O prefixo do filament_id deve ter exatamente três letras maiúsculas.',
    })
    expect(
      await prepareOfdBundle({
        prefix: 'SPL',
        entries: [entry({ preset: { ...preset, filament_type: [] } })],
      }),
    ).toEqual({
      ok: false,
      code: 'invalid-value',
      message:
        'O valor de filament_type na entrada 1 não é uma lista de textos válida.',
      index: 0,
      field: 'filament_type',
    })
  })

  it('enforces bounds', async () => {
    const many = Array.from({ length: 257 }, (_, i) =>
      entry({ key: `k${i}`, name: `N${i}` }),
    )
    expect(
      await prepareOfdBundle({ prefix: 'SPL', entries: many }),
    ).toMatchObject({ ok: false, code: 'too-many-entries' })
    const wide = Object.fromEntries(
      Array.from({ length: 129 }, (_, i) => [`k${i}`, ['1']]),
    )
    expect(
      await prepareOfdBundle({
        prefix: 'SPL',
        entries: [entry({ preset: { ...preset, ...wide } })],
      }),
    ).toMatchObject({ ok: false, code: 'too-many-fields' })
    expect(
      await prepareOfdBundle({
        prefix: 'SPL',
        entries: [
          entry({
            parentConfig: {
              nozzle_temperature: Array(130).fill('1').join(','),
            },
          }),
        ],
      }),
    ).toMatchObject({
      ok: false,
      code: 'too-many-values',
      field: 'nozzle_temperature',
    })
    expect(
      await prepareOfdBundle({
        prefix: 'SPL',
        entries: [
          entry({ preset: { ...preset, filament_notes: ['x'.repeat(4097)] } }),
        ],
      }),
    ).toMatchObject({
      ok: false,
      code: 'invalid-value',
      field: 'filament_notes',
    })
  })
})
