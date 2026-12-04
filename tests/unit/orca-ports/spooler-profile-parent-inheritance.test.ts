// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/filament_profiles.py.
// Expected values were produced by running upstream flat_preset, parent_configs and spooler_filament_id
// (Python, at that commit) on these same literal fixtures.
import { describe, expect, it } from 'vitest'
import {
  flatPreset,
  parentConfigs,
  PARENT_INHERITANCE_LIMITS,
  spoolerFilamentId,
  type NamedConfig,
  type ParentConfigsInput,
} from '../../../packages/shared/src/orca-spooler/spooler-profile-parent-inheritance'

const preset = {
  type: 'filament',
  name: 'PLA Basic @U1',
  inherits: 'Generic PLA @U1',
  from: 'User',
  instantiation: 'true',
  filament_vendor: ['Acme'],
  nozzle_temperature: ['215'],
  filament_flow_ratio: ['0.98', '0.97'],
  default_filament_colour: ['#FF0000'],
  filament_density: ['1.24'],
}
const parent = {
  name: 'Generic PLA @U1',
  inherits: 'fdm_filament_pla',
  filament_id: 'GFL99',
  compatible_printers: 'U1',
  description: 'x',
  nozzle_temperature: '220,220,225',
  filament_flow_ratio: '1,1',
  filament_vendor: 'Generic',
  default_filament_colour: '"",""',
  filament_type: 'PLA',
  hot_plate_temp: '60',
  weird: 5,
}

describe('spoolerFilamentId', () => {
  it('matches upstream ids for filament and spool keys', async () => {
    expect(await spoolerFilamentId([7, 'Snapmaker U1 (0.4 nozzle)'])).toBe(
      'SPLA53C9A837B',
    )
    expect(await spoolerFilamentId([7, 'Snapmaker U1 (0.4 nozzle)', 12])).toBe(
      'SPLB95560F8CD',
    )
    expect(await spoolerFilamentId(['a', 'b'])).toBe('SPL0EAB8A0A33')
  })
})

describe('flatPreset', () => {
  it('copies the parent under the preset with upstream order, skips and nozzle repeat', async () => {
    const before = JSON.stringify([preset, parent])
    const result = await flatPreset(preset, parent, [
      7,
      'Snapmaker U1 (0.4 nozzle)',
    ])
    expect(result).toEqual({
      ok: true,
      preset: {
        nozzle_temperature: ['215', '215', '215'],
        filament_flow_ratio: ['0.98', '0.97'],
        filament_vendor: ['Acme'],
        default_filament_colour: ['#FF0000'],
        filament_type: 'PLA',
        hot_plate_temp: '60',
        type: 'filament',
        name: 'PLA Basic @U1',
        inherits: '',
        from: 'User',
        instantiation: 'true',
        filament_density: ['1.24'],
        filament_id: 'SPLA53C9A837B',
        description:
          'Spooler: standalone copy of Generic PLA @U1, refreshed on Sync Presets',
      },
    })
    if (!result.ok) throw new Error('expected ok')
    expect(Object.keys(result.preset)).toEqual([
      'nozzle_temperature',
      'filament_flow_ratio',
      'filament_vendor',
      'default_filament_colour',
      'filament_type',
      'hot_plate_temp',
      'type',
      'name',
      'inherits',
      'from',
      'instantiation',
      'filament_density',
      'filament_id',
      'description',
    ])
    expect(JSON.stringify([preset, parent])).toBe(before)
  })

  it('refuses a preset that inherits nothing and malformed or oversized inputs', async () => {
    const key = [1, 'U1'] as const
    expect(
      await flatPreset({ ...preset, inherits: '' }, parent, key),
    ).toMatchObject({
      ok: false,
      reason: 'not-inheriting',
    })
    const { inherits: _drop, ...noInherits } = preset
    expect(await flatPreset(noInherits, parent, key)).toMatchObject({
      reason: 'not-inheriting',
    })
    expect(
      await flatPreset({ ...preset, 'bad key': ['1'] }, parent, key),
    ).toMatchObject({
      reason: 'invalid-key',
    })
    expect(
      await flatPreset(
        { ...preset, nozzle_temperature: [5 as unknown as string] },
        parent,
        key,
      ),
    ).toMatchObject({ reason: 'invalid-value' })
    expect(
      await flatPreset(preset, null as unknown as Record<string, unknown>, key),
    ).toMatchObject({
      reason: 'invalid-input',
    })
    expect(await flatPreset(preset, parent, ['only-one'])).toMatchObject({
      reason: 'invalid-input',
    })
    expect(await flatPreset(preset, parent, [1.5, 'U1'])).toMatchObject({
      reason: 'invalid-input',
    })
    const wide = Object.fromEntries(
      Array.from({ length: PARENT_INHERITANCE_LIMITS.fields + 1 }, (_, i) => [
        `k${i}`,
        '1',
      ]),
    )
    expect(await flatPreset(preset, wide, key)).toMatchObject({
      reason: 'too-many-fields',
    })
  })

  it('keeps a __proto__ setting as data', async () => {
    const parentWithProto = JSON.parse('{"__proto__":"1"}') as Record<
      string,
      unknown
    >
    const result = await flatPreset(preset, parentWithProto, [1, 'U1'])
    if (!result.ok) throw new Error('expected ok')
    expect(
      Object.getOwnPropertyDescriptor(result.preset, '__proto__')?.value,
    ).toBe('1')
  })
})

const savedPetg: NamedConfig = {
  name: 'Generic PETG @U1',
  values: {
    nozzle_temperature: '240',
    fan_max_speed: null,
    hot_plate_temp: '70',
  },
}
const base: ParentConfigsInput = {
  candidates: [
    { name: 'Generic PLA @U1', printers: ['U1'] },
    { name: 'Generic PETG @U1', printers: ['U1'] },
    { name: 'Generic ABS @X1', printers: ['X1'] },
    { name: 'Generic TPU', printers: [] },
    { name: 'Gone', printers: [] },
    { name: 'Cached', printers: ['U1'] },
  ],
  targets: ['U1'],
  cache: { Cached: { a: '1' } },
  selected: savedPetg,
  presets: [
    {
      name: 'Generic PLA @U1',
      values: { nozzle_temperature: '220', filament_type: 'PLA' },
    },
    { name: 'Generic PETG @U1', values: { nozzle_temperature: '999' } },
    { name: 'Generic ABS @X1', values: { x: '1' } },
    { name: 'Generic TPU', values: { filament_type: 'TPU' } },
  ],
}

describe('parentConfigs', () => {
  it('matches upstream: cache first, printer filter, saved selected copy, nulls and absent skipped', () => {
    const before = JSON.stringify(base)
    const result = parentConfigs(base)
    expect(result).toEqual({
      ok: true,
      configs: {
        Cached: { a: '1' },
        'Generic PLA @U1': { nozzle_temperature: '220', filament_type: 'PLA' },
        'Generic PETG @U1': { nozzle_temperature: '240', hot_plate_temp: '70' },
        'Generic TPU': { filament_type: 'TPU' },
      },
      skipped: [],
    })
    if (!result.ok) throw new Error('expected ok')
    expect(Object.keys(result.configs)).toEqual([
      'Cached',
      'Generic PLA @U1',
      'Generic PETG @U1',
      'Generic TPU',
    ])
    expect(JSON.stringify(base)).toBe(before)
  })

  it('resolves a supplied inherits chain with descendant values winning', () => {
    const result = parentConfigs({
      candidates: [{ name: 'Child', printers: [] }],
      targets: [],
      cache: {},
      selected: null,
      presets: [
        { name: 'Child', inherits: 'Mid', values: { a: '3', b: null } },
        { name: 'Mid', inherits: 'Root', values: { b: '2', c: '2' } },
        { name: 'Root', values: { a: '1', b: '1', c: '1', d: '1' } },
      ],
    })
    expect(result).toEqual({
      ok: true,
      configs: { Child: { a: '3', b: '2', c: '2', d: '1' } },
      skipped: [],
    })
  })

  it('skips candidates whose chain is missing, cyclic or too deep with typed refusals', () => {
    const deep: NamedConfig[] = Array.from(
      { length: PARENT_INHERITANCE_LIMITS.depth + 1 },
      (_, i) => ({
        name: `D${i}`,
        ...(i < PARENT_INHERITANCE_LIMITS.depth
          ? { inherits: `D${i + 1}` }
          : {}),
        values: {},
      }),
    )
    const result = parentConfigs({
      candidates: [
        { name: 'Orphan', printers: [] },
        { name: 'Self', printers: [] },
        { name: 'A', printers: [] },
        { name: 'D0', printers: [] },
        { name: 'A', printers: [] },
      ],
      targets: [],
      cache: {},
      selected: null,
      presets: [
        { name: 'Orphan', inherits: 'Nowhere', values: {} },
        { name: 'Self', inherits: 'Self', values: {} },
        { name: 'A', inherits: 'B', values: {} },
        { name: 'B', inherits: 'A', values: {} },
        ...deep,
      ],
    })
    expect(result).toMatchObject({
      ok: true,
      configs: {},
      skipped: [
        { name: 'Orphan', reason: 'missing-parent', at: 'Nowhere' },
        { name: 'Self', reason: 'cycle', at: 'Self' },
        { name: 'A', reason: 'cycle', at: 'A' },
        {
          name: 'D0',
          reason: 'depth',
          at: `D${PARENT_INHERITANCE_LIMITS.depth}`,
        },
      ],
    })
    if (result.ok)
      expect(result.skipped[0]?.message).toBe(
        'O perfil herda de um perfil que não foi fornecido.',
      )
  })

  it('refuses identity collisions and malformed or oversized input', () => {
    expect(
      parentConfigs({
        ...base,
        presets: [...base.presets, { name: 'Generic TPU', values: {} }],
      }),
    ).toEqual({
      ok: false,
      reason: 'duplicate-name',
      name: 'Generic TPU',
      message: 'Há dois perfis com o mesmo nome.',
    })
    expect(parentConfigs(null as unknown as ParentConfigsInput)).toMatchObject({
      reason: 'invalid-input',
    })
    expect(parentConfigs({ ...base, targets: [''] })).toMatchObject({
      reason: 'invalid-name',
    })
    expect(
      parentConfigs({
        ...base,
        presets: [{ name: 'X', values: { 'a-b': '1' } }],
      }),
    ).toMatchObject({ reason: 'invalid-key', name: 'X' })
    expect(
      parentConfigs({
        ...base,
        presets: [{ name: 'X', values: { a: 1 as unknown as string } }],
      }),
    ).toMatchObject({ reason: 'invalid-value', name: 'X' })
    expect(
      parentConfigs({
        ...base,
        cache: { C: { a: null as unknown as string } },
      }),
    ).toMatchObject({
      reason: 'invalid-value',
    })
    const many = Array.from(
      { length: PARENT_INHERITANCE_LIMITS.configs + 1 },
      (_, i) => ({
        name: `P${i}`,
        values: {},
      }),
    )
    expect(parentConfigs({ ...base, presets: many })).toMatchObject({
      reason: 'too-many-configs',
    })
    const wide = Object.fromEntries(
      Array.from({ length: PARENT_INHERITANCE_LIMITS.fields + 1 }, (_, i) => [
        `k${i}`,
        '1',
      ]),
    )
    expect(
      parentConfigs({ ...base, presets: [{ name: 'W', values: wide }] }),
    ).toMatchObject({
      reason: 'too-many-fields',
      name: 'W',
    })
  })

  it('returns an empty result for absent data', () => {
    expect(
      parentConfigs({
        candidates: [],
        targets: [],
        cache: {},
        selected: null,
        presets: [],
      }),
    ).toEqual({ ok: true, configs: {}, skipped: [] })
  })
})
