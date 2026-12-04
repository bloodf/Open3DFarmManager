import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GCODE_LINE_MAX_BYTES } from '../../packages/farm-protocol/src/control-actions.ts'
import { guardIdleConsole } from '../../packages/connector/src/moonraker/console-idle.ts'
import {
  buildConsoleScript,
  consoleAllowedWhenStopped,
  consoleAllowedWhilePrinting,
  ConsoleRefusal,
  idleConsoleClass,
  refuseConsole,
  type ConsoleRefusalCode,
  type ConsoleState,
} from '../../packages/connector/src/moonraker/control-console.ts'
import { klipperCommandName } from '../../packages/connector/src/moonraker/klipper-command.ts'

// Pure functions only: no socket is opened and no command is ever sent.

const refusedAs = (code: ConsoleRefusalCode) => (error: unknown) =>
  error instanceof ConsoleRefusal && error.code === code

const states: ConsoleState[] = (
  ['standby', 'complete', 'cancelled', 'printing', 'paused'] as const
).map((printState) => ({ ready: true, printState }))

const live = {
  status: {
    webhooks: { state: 'ready' },
    print_stats: { state: 'standby' },
    toolhead: {
      homed_axes: 'xyz',
      position: [100, 100, 100, 0],
      extruder: 'extruder',
    },
    gcode_move: {
      absolute_coordinates: true,
      absolute_extrude: true,
      gcode_position: [100, 100, 100, 0],
      speed: 50,
      speed_factor: 1,
      extrude_factor: 1,
    },
    extruder: { temperature: 200, can_extrude: true },
  },
}
const config = {
  status: {
    configfile: {
      settings: {
        stepper_x: { position_min: 0, position_max: 200 },
        stepper_y: { position_min: 0, position_max: 200 },
        stepper_z: { position_min: 0, position_max: 200 },
        extruder: { max_temp: 250 },
        heater_bed: { max_temp: 120 },
      },
    },
  },
}

test('the command name ignores comments, line numbers and empty input', () => {
  for (const [line, command] of [
    ['', ''],
    ['   ', ''],
    ['; M112', ''],
    ['M105 ; M112', 'M105'],
    ['M105;RESTART', 'M105'],
    ['N1 RESTART', 'RESTART'],
    ['n1restart', 'RESTART'],
    ['N 12 firmware_restart', 'FIRMWARE_RESTART'],
    ['N', ''],
    ['N12', ''],
    ['  save_config  ', 'SAVE_CONFIG'],
    ['SAVE_CONFIG*42', 'SAVE_CONFIG'],
  ] as const) {
    assert.equal(klipperCommandName(line), command, JSON.stringify(line))
  }
})

test('control and non-ASCII characters are refused before a script exists', () => {
  const characters = [
    ...Array.from({ length: 0x20 }, (_, code) => String.fromCharCode(code)),
    ...Array.from({ length: 0x21 }, (_, code) =>
      String.fromCharCode(0x7f + code),
    ),
    ' ',
    ' ',
    '﻿',
    // Upper-cases to "S", so it could otherwise disguise a command name.
    'ſ',
  ]
  for (const character of characters) {
    for (const line of [
      `M105${character}M112`,
      `${character}M105`,
      `M105${character}`,
    ]) {
      const label = JSON.stringify(line)
      assert.throws(
        () => buildConsoleScript({ line }),
        refusedAs('invalid'),
        label,
      )
      for (const state of states)
        assert.throws(
          () => refuseConsole({ line }, state),
          refusedAs('invalid'),
          label,
        )
    }
  }
})

test('comment, checksum and quote smuggling is refused in every state', () => {
  for (const line of [
    'M105;RESTART',
    'M105 ; M112',
    'M105*42',
    'M117 ok;M112',
    'M118 ok;M112',
    'M118 "ok"',
    "M118 'ok'",
    'SET_PIN PIN=a;M112 VALUE=1',
    'SET_PIN PIN=a VALUE=1*7',
    'G1 X101 ;M112',
  ]) {
    assert.throws(
      () => buildConsoleScript({ line }),
      refusedAs('invalid'),
      line,
    )
    for (const state of states)
      assert.throws(
        () => refuseConsole({ line }, state),
        refusedAs('not-allowed'),
        line,
      )
  }
})

test('restart and save commands stay refused across spellings', () => {
  for (const name of [
    'RESTART',
    'FIRMWARE_RESTART',
    'SAVE_CONFIG',
    'SDCARD_PRINT_FILE',
  ]) {
    for (const line of [
      name,
      name.toLowerCase(),
      `  ${name}  `,
      `N1 ${name}`,
      `N1${name}`,
      `${name} X=1`,
    ]) {
      // Even a caller-side classifier cannot admit an always-refused name.
      assert.equal(
        consoleAllowedWhenStopped(line, undefined, () => true),
        false,
        line,
      )
      for (const state of states)
        assert.throws(
          () => refuseConsole({ line }, state),
          refusedAs('not-allowed'),
          line,
        )
    }
  }
})

test('only one string argument named line can become a script', () => {
  for (const args of [
    {},
    { line: undefined },
    { line: null },
    { line: 105 },
    { line: ['M105'] },
    { line: { toString: () => 'M105' } },
    { line: 'M105', script: 'M112' },
    { line: `M117 ${'a'.repeat(GCODE_LINE_MAX_BYTES - 4)}` },
  ]) {
    assert.throws(() => buildConsoleScript(args), refusedAs('invalid'))
    for (const state of states)
      assert.throws(() => refuseConsole(args, state), refusedAs('invalid'))
  }
  const longest = `M117 ${'a'.repeat(GCODE_LINE_MAX_BYTES - 5)}`
  assert.equal(buildConsoleScript({ line: longest }), longest)
  assert.equal(buildConsoleScript({ line: '  M105  ' }), 'M105')
})

test('line numbers and joined arguments never pass the bounded checks', () => {
  for (const line of [
    'N1 G1 X101',
    'N1 M104 S200',
    'N1 G28',
    'G1X101',
    'M104S200',
    'M140S60',
    'G28X',
  ]) {
    assert.equal(consoleAllowedWhilePrinting(line), false, line)
    assert.throws(
      () => guardIdleConsole(line, live, config),
      refusedAs('invalid'),
      line,
    )
  }
})

const MALFORMED_NUMBERS = [
  '',
  'NaN',
  'nan',
  'Infinity',
  '-Infinity',
  'inf',
  '1e3',
  '0x10',
  '+5',
  '--5',
  '.5',
  '5.',
  '1.2.3',
  '1,5',
  '5mm',
  '=5',
]

test('malformed numbers are refused for moves and heater targets', () => {
  const lines = MALFORMED_NUMBERS.flatMap((value) => [
    `G1 X${value}`,
    `G1 E${value}`,
    `G1 X101 F${value}`,
    `M104 S${value}`,
    `M140 S${value}`,
  ])
  // A digit string that overflows to Infinity, and repeated parameters.
  lines.push(
    `G1 X${'9'.repeat(400)}`,
    `M104 S${'9'.repeat(400)}`,
    'G1 X101 X999',
    'M104 S200 S999',
    'M104 S-1',
  )
  for (const line of lines)
    assert.throws(
      () => guardIdleConsole(line, live, config),
      refusedAs('invalid'),
      line,
    )
})

test('malformed tuning numbers are refused while printing', () => {
  const lines = [
    ...[...MALFORMED_NUMBERS, '-1', '1000', '1.5'].flatMap((value) => [
      `M220 S${value}`,
      `M221 S${value}`,
    ]),
    ...MALFORMED_NUMBERS.map((value) => `SET_GCODE_OFFSET Z_ADJUST=${value}`),
    'SET_GCODE_OFFSET Z_ADJUST=1000000000',
  ]
  for (const line of lines) {
    assert.equal(consoleAllowedWhilePrinting(line), false, line)
    assert.equal(idleConsoleClass(line), 'refused', line)
  }
})

test('well-formed lines still pass, so the refusals are specific', () => {
  for (const line of ['M220 S100', 'SET_GCODE_OFFSET Z_ADJUST=-0.05'])
    assert.equal(consoleAllowedWhilePrinting(line), true, line)
  for (const line of ['G1 X101 F3000', 'M104 S200', 'M140 S60'])
    assert.doesNotThrow(() => guardIdleConsole(line, live, config), line)
})
