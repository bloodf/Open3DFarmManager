// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
// Fixtures follow tests/fake_bundle.py and tests/test_preset_link.py; expected values were
// produced by running the source target_printers/_root_printer/user_filament_compat on them.
import { describe, expect, it } from 'vitest'
import {
  type FilamentPresetSnapshot,
  type PrinterPresetSnapshot,
  PROFILE_COMPATIBILITY_LIMITS,
  rootPrinter,
  targetPrinters,
  userFilamentCompat,
} from '../../../packages/shared/src/orca-spooler/spooler-printer-profile-compatibility'

const U1 = 'Snapmaker U1 (0.4 nozzle)'
const SV06 = 'Sovol SV06 0.4 nozzle'

type Config = PrinterPresetSnapshot['config']
const system = (name: string, config: Config = {}): PrinterPresetSnapshot => ({
  name,
  isSystem: true,
  isUser: false,
  isVisible: true,
  config,
})
const user = (
  name: string,
  config: Config,
  isVisible = true,
): PrinterPresetSnapshot => ({
  name,
  isSystem: false,
  isUser: true,
  isVisible,
  config,
})

// tests/fake_bundle.py Bundle.printers
const BUNDLE: PrinterPresetSnapshot[] = [
  system(U1, {
    printer_model: 'Snapmaker U1',
    nozzle_diameter: '0.4,0.4,0.4,0.4',
  }),
  system(SV06, { printer_model: 'Sovol SV06', nozzle_diameter: '0.4' }),
  user('Snapmaker U1 (0.4 nozzle) Balanced', {
    inherits: U1,
    print_host: 'http://192.0.2.83',
  }),
  user('Snapmaker U1 (0.4 nozzle) - Copy', {
    inherits: U1,
    print_host: '192.0.2.83',
  }),
  user('Sovol SV06 0.4 nozzle - Klipper', {
    inherits: SV06,
    print_host: 'http://192.0.2.234',
  }),
  system('Bambu Lab X1 Carbon 0.4 nozzle', {
    printer_model: 'Bambu Lab X1 Carbon',
  }),
]

const U1_TARGET = {
  target: U1,
  hosts: ['http://192.0.2.83'],
  names: { 'http://192.0.2.83': 'Snapmaker U1 (0.4 nozzle) Balanced' },
  model: 'Snapmaker U1',
  nozzle: '0.4',
  label: 'Snapmaker U1',
}
const SV06_TARGET = {
  target: SV06,
  hosts: ['http://192.0.2.234'],
  names: { 'http://192.0.2.234': 'Sovol SV06 0.4 nozzle - Klipper' },
  model: 'Sovol SV06',
  nozzle: '0.4',
  label: 'Sovol SV06',
}

describe('rootPrinter', () => {
  it('follows inherits to the supplied system preset', () => {
    expect(
      rootPrinter({
        printers: BUNDLE,
        presetName: 'Sovol SV06 0.4 nozzle - Klipper',
      }),
    ).toEqual({
      kind: 'ok',
      value: SV06,
    })
    expect(rootPrinter({ printers: BUNDLE, presetName: U1 })).toEqual({
      kind: 'ok',
      value: U1,
    })
  })

  it('trims inherits and walks multi-level chains', () => {
    const printers = [
      system('Root'),
      user('Mid', { inherits: ' Root ' }),
      user('Leaf', { inherits: 'Mid' }),
    ]
    expect(rootPrinter({ printers, presetName: 'Leaf' })).toEqual({
      kind: 'ok',
      value: 'Root',
    })
  })

  it('refuses unknown presets, missing parents and parentless user presets', () => {
    expect(rootPrinter({ printers: BUNDLE, presetName: 'Nope' })).toEqual({
      kind: 'refused',
      reason: 'unknown-preset',
      preset: 'Nope',
    })
    const printers = [
      user('Orphan', { inherits: 'Gone' }),
      user('Loose', { inherits: '  ' }),
    ]
    expect(rootPrinter({ printers, presetName: 'Orphan' })).toEqual({
      kind: 'refused',
      reason: 'missing-root',
      preset: 'Gone',
    })
    expect(rootPrinter({ printers, presetName: 'Loose' })).toEqual({
      kind: 'refused',
      reason: 'missing-root',
      preset: 'Loose',
    })
  })

  it('refuses inheritance cycles instead of inventing a root', () => {
    const printers = [
      user('A', { inherits: 'B' }),
      user('B', { inherits: 'A' }),
      user('Self', { inherits: 'Self' }),
    ]
    expect(rootPrinter({ printers, presetName: 'A' })).toEqual({
      kind: 'refused',
      reason: 'inheritance-cycle',
      preset: 'A',
    })
    expect(rootPrinter({ printers, presetName: 'Self' })).toEqual({
      kind: 'refused',
      reason: 'inheritance-cycle',
      preset: 'Self',
    })
  })

  it('bounds inheritance depth', () => {
    const depth = PROFILE_COMPATIBILITY_LIMITS.inheritanceDepth
    const chain = (n: number) => [
      system('P0'),
      ...Array.from({ length: n }, (_, i) =>
        user(`P${i + 1}`, { inherits: `P${i}` }),
      ),
    ]
    expect(
      rootPrinter({ printers: chain(depth - 1), presetName: `P${depth - 1}` }),
    ).toEqual({
      kind: 'ok',
      value: 'P0',
    })
    expect(
      rootPrinter({ printers: chain(depth), presetName: `P${depth}` }),
    ).toEqual({
      kind: 'refused',
      reason: 'inheritance-too-deep',
      preset: `P${depth}`,
    })
  })
})

describe('targetPrinters', () => {
  it('groups the source bundle by root system preset', () => {
    expect(targetPrinters({ printers: BUNDLE, selectedPreset: U1 })).toEqual({
      kind: 'ok',
      value: [U1_TARGET, SV06_TARGET],
    })
    expect(
      targetPrinters({
        printers: BUNDLE,
        selectedPreset: 'Snapmaker U1 (0.4 nozzle) - Copy',
      }),
    ).toEqual({
      kind: 'ok',
      value: [U1_TARGET, SV06_TARGET],
    })
  })

  it('appends a hostless selected root last', () => {
    expect(
      targetPrinters({
        printers: BUNDLE,
        selectedPreset: 'Bambu Lab X1 Carbon 0.4 nozzle',
      }),
    ).toEqual({
      kind: 'ok',
      value: [
        U1_TARGET,
        SV06_TARGET,
        {
          target: 'Bambu Lab X1 Carbon 0.4 nozzle',
          hosts: [],
          names: {},
          model: 'Bambu Lab X1 Carbon',
          nozzle: '',
          label: 'Bambu Lab X1 Carbon',
        },
      ],
    })
  })

  it('applies moon_base host syntax, visibility and first-name-per-host rules', () => {
    const hosts = [
      '192.0.2.83',
      'u1.lan:7125/',
      'https://p.example/path',
      '',
      'ftp://x',
      'bad host',
      'user:pw@host',
      'HTTP://U1.LAN:7125?x',
      '  192.0.2.9  ',
      'host:123456',
      '[::1]:7125',
      'h\t1:80',
    ]
    const printers = [
      system('Root', { printer_model: 'M', nozzle_diameter: '0.6;0.4' }),
      ...hosts.map((host, i) =>
        user(`H${i}`, { inherits: 'Root', print_host: host }),
      ),
      user(
        'Hidden',
        { inherits: 'Root', print_host: 'http://192.0.2.50' },
        false,
      ),
      system('SysHost', {
        printer_model: 'Sys',
        print_host: 'http://192.0.2.60',
      }),
      user(' Mine\x01U1 ', {
        inherits: ' Root ',
        print_host: 'http://192.0.2.70',
      }),
      user('Second for 70', { inherits: 'Root', print_host: '192.0.2.70/x' }),
    ]
    expect(targetPrinters({ printers, selectedPreset: 'SysHost' })).toEqual({
      kind: 'ok',
      value: [
        {
          target: 'Root',
          hosts: [
            'http://192.0.2.83',
            'http://u1.lan:7125',
            'https://p.example',
            'http://U1.LAN:7125',
            'http://192.0.2.9',
            'http://h1:80',
            'http://192.0.2.70',
          ],
          names: {
            'http://192.0.2.83': 'H0',
            'http://u1.lan:7125': 'H1',
            'https://p.example': 'H2',
            'http://U1.LAN:7125': 'H7',
            'http://192.0.2.9': 'H8',
            'http://h1:80': 'H11',
            'http://192.0.2.70': 'Mine U1',
          },
          model: 'M',
          nozzle: '0.6',
          label: 'M',
        },
        {
          target: 'SysHost',
          hosts: ['http://192.0.2.60'],
          names: {},
          model: 'Sys',
          nozzle: '',
          label: 'Sys',
        },
      ],
    })
  })

  it('keeps root identity on model collisions and disambiguates labels by nozzle', () => {
    const roots = [
      system('SV06 0.4', {
        printer_model: 'Sovol SV06',
        nozzle_diameter: '0.4',
      }),
      system('SV06 0.6', {
        printer_model: 'Sovol SV06',
        nozzle_diameter: ' 0.6 , 0.6',
      }),
      system('NoModel A'),
      system('NoModel B', { nozzle_diameter: '0.8' }),
      system('Reserved', { printer_model: 'con.txt' }),
      system('Denied', { printer_model: 'Silk Confetti / Secret: Cert*' }),
      system('Blank', { printer_model: ' .. ' }),
    ]
    const printers = [
      ...roots,
      ...roots.map((root, i) =>
        user(`u${root.name}`, {
          inherits: root.name,
          print_host: `http://10.0.0.${i}`,
        }),
      ),
      user('Sel', { inherits: 'SV06 0.4' }),
    ]
    const result = targetPrinters({ printers, selectedPreset: 'Sel' })
    const row = (
      target: string,
      i: number,
      model: string,
      nozzle: string,
      label: string,
    ) => ({
      target,
      hosts: [`http://10.0.0.${i}`],
      names: { [`http://10.0.0.${i}`]: `u${target}` },
      model,
      nozzle,
      label,
    })
    expect(result).toEqual({
      kind: 'ok',
      value: [
        row('SV06 0.4', 0, 'Sovol SV06', '0.4', 'Sovol SV06 0.4'),
        row('SV06 0.6', 1, 'Sovol SV06', '0.6', 'Sovol SV06 0.6'),
        row('NoModel A', 2, '', '', 'NoModel A'),
        row('NoModel B', 3, '', '0.8', 'NoModel B 0.8'),
        row('Reserved', 4, 'con.txt', '', '_con.txt'),
        row(
          'Denied',
          5,
          'Silk Confetti / Secret: Cert*',
          '',
          'Silk C​onfetti S​ecret C​ert',
        ),
        row('Blank', 6, '..', '', 'Printer'),
      ],
    })
  })

  it('returns an empty list for no hosts and no selection', () => {
    expect(targetPrinters({ printers: [], selectedPreset: null })).toEqual({
      kind: 'ok',
      value: [],
    })
    expect(
      targetPrinters({ printers: [system(U1)], selectedPreset: null }),
    ).toEqual({ kind: 'ok', value: [] })
  })

  it('refuses unresolvable hosted or selected presets rather than skipping them', () => {
    const printers = [
      ...BUNDLE,
      user('Broken', { inherits: 'Missing', print_host: '192.0.2.99' }),
    ]
    expect(targetPrinters({ printers, selectedPreset: U1 })).toEqual({
      kind: 'refused',
      reason: 'missing-root',
      preset: 'Missing',
    })
    expect(
      targetPrinters({ printers: BUNDLE, selectedPreset: 'Unknown' }),
    ).toEqual({
      kind: 'refused',
      reason: 'unknown-preset',
      preset: 'Unknown',
    })
  })

  it('does not resolve hidden hostless ancestry it never visits', () => {
    const printers = [
      ...BUNDLE,
      user(
        'Hidden cycle',
        { inherits: 'Hidden cycle', print_host: '192.0.2.5' },
        false,
      ),
    ]
    expect(targetPrinters({ printers, selectedPreset: U1 })).toEqual({
      kind: 'ok',
      value: [U1_TARGET, SV06_TARGET],
    })
  })

  it('refuses duplicate names, malformed snapshots and oversized input', () => {
    expect(
      targetPrinters({ printers: [...BUNDLE, system(U1)], selectedPreset: U1 }),
    ).toEqual({
      kind: 'refused',
      reason: 'duplicate-name',
      preset: U1,
    })
    const bad = (input: unknown) =>
      targetPrinters(input as Parameters<typeof targetPrinters>[0])
    expect(bad(null)).toEqual({
      kind: 'refused',
      reason: 'invalid-snapshot',
      preset: null,
    })
    expect(bad({ printers: {}, selectedPreset: null })).toEqual({
      kind: 'refused',
      reason: 'invalid-snapshot',
      preset: null,
    })
    expect(
      bad({
        printers: [{ ...system('X'), isUser: 'no' }],
        selectedPreset: null,
      }),
    ).toEqual({
      kind: 'refused',
      reason: 'invalid-snapshot',
      preset: 'X',
    })
    expect(
      bad({
        printers: [system('X', { print_host: 7 as unknown as string })],
        selectedPreset: null,
      }),
    ).toEqual({
      kind: 'refused',
      reason: 'invalid-snapshot',
      preset: 'X',
    })
    expect(bad({ printers: [system('')], selectedPreset: null })).toEqual({
      kind: 'refused',
      reason: 'invalid-snapshot',
      preset: null,
    })
    expect(bad({ printers: BUNDLE, selectedPreset: '' })).toEqual({
      kind: 'refused',
      reason: 'invalid-snapshot',
      preset: null,
    })
    const { presets, nameLength, configLength } = PROFILE_COMPATIBILITY_LIMITS
    expect(
      targetPrinters({
        printers: Array.from({ length: presets + 1 }, (_, i) =>
          system(`S${i}`),
        ),
        selectedPreset: null,
      }),
    ).toEqual({ kind: 'refused', reason: 'input-too-large', preset: null })
    expect(
      targetPrinters({
        printers: [system('n'.repeat(nameLength + 1))],
        selectedPreset: null,
      }),
    ).toEqual({
      kind: 'refused',
      reason: 'input-too-large',
      preset: null,
    })
    expect(
      targetPrinters({
        printers: [
          system('X', { printer_model: 'm'.repeat(configLength + 1) }),
        ],
        selectedPreset: null,
      }),
    ).toEqual({ kind: 'refused', reason: 'input-too-large', preset: 'X' })
    expect(
      targetPrinters({
        printers: [system('n'.repeat(nameLength))],
        selectedPreset: null,
      }),
    ).toEqual({
      kind: 'ok',
      value: [],
    })
  })

  it('does not mutate the supplied snapshot', () => {
    const snapshot = structuredClone(BUNDLE)
    targetPrinters({ printers: snapshot, selectedPreset: U1 })
    expect(snapshot).toEqual(BUNDLE)
  })
})

describe('userFilamentCompat', () => {
  const filament = (
    name: string,
    isUser: boolean,
    config: FilamentPresetSnapshot['config'],
    isCompatible?: boolean,
  ): FilamentPresetSnapshot => ({
    name,
    isUser,
    config,
    ...(isCompatible === undefined ? {} : { isCompatible }),
  })

  it('lists user presets with supplied compatibility, printer lists and conditions', () => {
    const filaments = [
      filament('Generic PLA @System', false, {
        compatible_printers: `"${U1}"`,
        compatible_printers_condition: '',
      }),
      filament('For U1', true, {
        compatible_printers: `"${U1}"`,
        compatible_printers_condition: '',
      }),
      filament('_local/spooler/X @Snapmaker U1', true, {
        compatible_printers: `"${U1}"`,
      }),
      filament(
        'Not now',
        true,
        {
          compatible_printers: '"A";"B";"A";""',
          compatible_printers_condition: '  printer_notes=~/.*U1.*/  ',
        },
        false,
      ),
      filament('Plain', true, { compatible_printers: ' a ; b;;c ;' }),
      filament('Mixed', true, { compatible_printers: '"x;y"; z ;"";w' }),
      filament('Absent', true, {}),
    ]
    expect(userFilamentCompat({ filaments })).toEqual({
      kind: 'ok',
      value: {
        'For U1': { now: true, printers: [U1], cond: '' },
        'Not now': {
          now: false,
          printers: ['A', 'B', 'A'],
          cond: 'printer_notes=~/.*U1.*/',
        },
        Plain: { now: true, printers: ['a', 'b', 'c'], cond: '' },
        Mixed: { now: true, printers: ['x;y', 'z', 'w'], cond: '' },
        Absent: { now: true, printers: [], cond: '' },
      },
    })
  })

  it('keeps stable input order and handles empty input', () => {
    const result = userFilamentCompat({
      filaments: [
        filament('b', true, {}),
        filament('a', true, {}),
        filament('C', true, {}),
      ],
    })
    expect(result.kind === 'ok' && Object.keys(result.value)).toEqual([
      'b',
      'a',
      'C',
    ])
    expect(userFilamentCompat({ filaments: [] })).toEqual({
      kind: 'ok',
      value: {},
    })
  })

  it('refuses duplicates, malformed and oversized snapshots instead of an empty map', () => {
    expect(
      userFilamentCompat({
        filaments: [filament('X', false, {}), filament('X', true, {})],
      }),
    ).toEqual({
      kind: 'refused',
      reason: 'duplicate-name',
      preset: 'X',
    })
    const bad = (input: unknown) =>
      userFilamentCompat(input as Parameters<typeof userFilamentCompat>[0])
    expect(bad({})).toEqual({
      kind: 'refused',
      reason: 'invalid-snapshot',
      preset: null,
    })
    expect(
      bad({
        filaments: [{ name: 'X', isUser: true, isCompatible: 1, config: {} }],
      }),
    ).toEqual({
      kind: 'refused',
      reason: 'invalid-snapshot',
      preset: 'X',
    })
    expect(bad({ filaments: [{ name: 'X', isUser: true }] })).toEqual({
      kind: 'refused',
      reason: 'invalid-snapshot',
      preset: 'X',
    })
    expect(
      userFilamentCompat({
        filaments: [
          filament('X', true, {
            compatible_printers_condition: 'c'.repeat(4097),
          }),
        ],
      }),
    ).toEqual({ kind: 'refused', reason: 'input-too-large', preset: 'X' })
  })
})
